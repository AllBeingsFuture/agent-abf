// Derived from OpenAI Codex rust-v0.180.0 (Apache-2.0), core/src/tools/handlers/multi_agents_v2/spawn.rs
// Modified for abf: standalone WebAssembly, with ACP providing session I/O.
use serde::Deserialize;
use std::num::NonZeroUsize;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SpawnAgentForkMode {
    FullHistory,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpawnAgentArgs {
    pub message: String,
    pub task_name: String,
    pub agent_type: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    // abf can run a role through a separately selected ACP provider.
    pub worker_provider: Option<String>,
    pub fork_turns: Option<String>,
    pub fork_context: Option<bool>,
}
impl SpawnAgentArgs {
    pub fn fork_mode(&self) -> Result<Option<SpawnAgentForkMode>, String> {
        if self.fork_context.is_some() {
            return Err(
                "fork_context is not supported in MultiAgentV2; use fork_turns instead".to_string(),
            );
        }

        let fork_turns = self
            .fork_turns
            .as_deref()
            .map(str::trim)
            .filter(|fork_turns| !fork_turns.is_empty())
            .unwrap_or("all");

        if fork_turns.eq_ignore_ascii_case("none") {
            return Ok(None);
        }
        // Accept legacy turn counts without limiting the inherited history.
        if fork_turns.eq_ignore_ascii_case("all") || fork_turns.parse::<NonZeroUsize>().is_ok() {
            return Ok(Some(SpawnAgentForkMode::FullHistory));
        }

        Err("fork_turns must be `none` or `all`".to_string())
    }
}
