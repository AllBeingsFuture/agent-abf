// Adapted from OpenAI Codex rust-v0.180.0 (Apache-2.0), core/src/agent/control,
// core/src/tools/handlers/multi_agents_v2 and core/src/context/inter_agent_message.rs.
// abf supplies durable ACP thread snapshots, runs the selected provider and wakes
// async waits. This synchronous boundary never calls a CLI or has access to keys.
mod agent_path;
mod completion;
mod registry;
mod spawn;
mod wait;

use agent_path::AgentPath;
use completion::{AgentStatus, format_inter_agent_completion_message};
use registry::{AgentMetadata, AgentRegistry, agent_matches_prefix};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use wait::{WaitAgentResult, WaitArgs, WaitOutcome};

#[derive(Deserialize)]
struct Agent {
    path: AgentPath,
    status: AgentStatus,
    busy: bool,
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum Request {
    Tool(Invocation),
    Completion {
        caller: AgentPath,
        status: AgentStatus,
        next_action: String,
    },
}

#[derive(Deserialize)]
struct Invocation {
    caller: AgentPath,
    agents: Vec<Agent>,
    limit: usize,
    name: String,
    args: Value,
    outcome: Option<WaitOutcome>,
    timeouts: Option<WaitTimeouts>,
}

#[derive(Deserialize)]
struct WaitTimeouts {
    min: i64,
    max: i64,
    default: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageArgs {
    target: String,
    message: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InterruptAgentArgs {
    target: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListAgentsArgs {
    path_prefix: Option<String>,
}

fn message_content(message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Empty message can't be sent to an agent".to_string());
    }
    Ok(message)
}

fn parse<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| e.to_string())
}

fn dispatch(request: Request) -> Result<Value, String> {
    match request {
        Request::Tool(call) => handle_tool(call),
        Request::Completion {
            caller,
            status,
            next_action,
        } => {
            // V2 always sends terminal results to the immediate parent.
            let parent = caller
                .as_str()
                .rsplit_once('/')
                .and_then(|(p, _)| AgentPath::try_from(p).ok())
                .ok_or("agent has no parent")?;
            let content = format_inter_agent_completion_message(
                parent.clone(),
                caller,
                &status,
                &next_action,
            );
            Ok(json!({"path":parent, "content":content}))
        }
    }
}

fn handle_tool(request: Invocation) -> Result<Value, String> {
    let Invocation {
        caller,
        agents,
        limit,
        name,
        args,
        outcome,
        timeouts,
    } = request;
    if name == "wait_agent" {
        let args: WaitArgs = parse(args)?;
        let requested_timeout_ms = args.timeout_ms;
        let bounds = timeouts.unwrap_or(WaitTimeouts {
            min: 10_000,
            max: 3_600_000,
            default: 30_000,
        });
        let timeout_ms = match requested_timeout_ms {
            Some(ms) if ms > bounds.max => {
                return Err(format!("timeout_ms must be at most {}", bounds.max));
            }
            Some(ms) => ms.max(bounds.min),
            None => bounds.default,
        };
        return Ok(match outcome {
            Some(end) => {
                json!({"result": WaitAgentResult::from_outcome(end, requested_timeout_ms, timeout_ms)})
            }
            None => json!({"timeout": timeout_ms}),
        });
    }

    // Restore the current tree before each atomic call. Idle ACP sessions are
    // resumable, so they keep their path without occupying a concurrency slot.
    let registry = Arc::new(AgentRegistry::default());
    let mut idle = 0;
    for (id, agent) in agents.iter().enumerate() {
        if agent.path.is_root() {
            registry.register_root_thread(id);
        } else {
            let mut slot = registry.reserve_spawn_slot(None)?;
            slot.reserve_agent_path(&agent.path)?;
            slot.commit(AgentMetadata {
                agent_id: Some(id),
                agent_path: Some(agent.path.clone()),
            });
            if !agent.busy {
                idle += 1;
            }
        }
    }
    let resolve = |reference: &str| -> Result<&Agent, String> {
        let agent_path = caller.resolve(reference)?;
        registry
            .agent_id_for_path(&agent_path)
            .map(|id| &agents[id])
            .ok_or_else(|| format!("live agent path `{}` not found", agent_path.as_str()))
    };
    resolve(caller.as_str())?;
    let capacity = Some(limit.saturating_add(idle));
    match name.as_str() {
        "spawn_agent" => {
            let args: spawn::SpawnAgentArgs = parse(args)?;
            let full = args.fork_mode()?.is_some();
            let message = message_content(args.message)?;
            let task_name = caller.join(&args.task_name)?;
            let mut slot = registry.reserve_spawn_slot(capacity)?;
            slot.reserve_agent_path(&task_name)?;
            slot.commit(AgentMetadata {
                agent_id: Some(agents.len()),
                agent_path: Some(task_name.clone()),
            });
            Ok(json!({
                "path": task_name, "full": full, "provider": args.agent_type,
                "worker_provider": args.worker_provider, "message": message,
                "model": args.model, "reasoning_effort": args.reasoning_effort,
                "result": { "task_name": task_name }
            }))
        }
        "list_agents" => {
            let args: ListAgentsArgs = parse(args)?;
            let prefix = args
                .path_prefix
                .map(|s| caller.resolve(&s))
                .transpose()?
                .unwrap_or_else(AgentPath::root);
            let mut paths = registry
                .live_agents()
                .into_iter()
                .filter_map(|m| m.agent_path)
                .collect::<Vec<_>>();
            paths.sort();
            paths.insert(0, AgentPath::root());
            let mut listed = Vec::new();
            for path in paths {
                if agent_matches_prefix(Some(&path), &prefix) {
                    listed.push(json!({"agent_name":path, "agent_status":resolve(&path)?.status}));
                }
            }
            Ok(json!({"result":{"agents": listed}}))
        }
        "followup_task" | "send_message" => {
            let args: MessageArgs = parse(args)?;
            let target = resolve(&args.target)?;
            let message = message_content(args.message)?;
            let trigger = name == "followup_task";
            if trigger && !target.busy && !target.path.is_root() {
                registry.reserve_spawn_slot(capacity)?;
            }
            let kind = if trigger { "NEW_TASK" } else { "MESSAGE" };
            let recipient = &target.path;
            let content = format!(
                "Message Type: {kind}\nTask name: {recipient}\nSender: {caller}\nPayload:\n{message}"
            );
            Ok(
                json!({"path":recipient, "trigger":trigger, "message":message, "content":content, "result":""}),
            )
        }
        "interrupt_agent" => {
            let args: InterruptAgentArgs = parse(args)?;
            let target = resolve(&args.target)?;
            if target.path.is_root() {
                return Err("root is not a spawned agent".into());
            }
            if target.path == caller {
                return Err("an agent cannot interrupt itself; return your result and let the parent interrupt you if needed".into());
            }
            Ok(json!({"path":target.path, "result":{"previous_status":target.status}}))
        }
        _ => Err("Unknown collaboration tool".into()),
    }
}

// One synchronous call at a time. Both buffers are owned by this instance and
// remain valid up to the next call. No pointers supplied by the model are used.
thread_local! {
    static INPUT: std::cell::RefCell<Vec<u8>> = const {std::cell::RefCell::new(Vec::new())};
    static OUTPUT: std::cell::RefCell<Vec<u8>> = const {std::cell::RefCell::new(Vec::new())};
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.resize(len, 0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn invoke() -> *const u8 {
    let result = INPUT.with_borrow(|input| {
        serde_json::from_slice(input)
            .map_err(|e| e.to_string())
            .and_then(dispatch)
    });
    OUTPUT.with_borrow_mut(|output| {
        output.clear();
        serde_json::to_writer(
            &mut *output,
            &result.unwrap_or_else(|error| json!({"error":error})),
        )
        .unwrap();
        output.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn size() -> usize {
    OUTPUT.with_borrow(Vec::len)
}
