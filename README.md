# agent-abf · abf

abf is a local coding workbench for Apple Silicon Macs. You can run one agent, split a request across a team, or compare several implementations in separate Git worktrees.

The desktop app uses Electron, React, and TypeScript. A separate Node.js process manages tasks and sessions, stores local state in SQLite, and communicates with agents over standard input and output using the Agent Client Protocol (ACP) v1. The renderer can use only the IPC operations exposed by the preload bridge.

## Getting started

> **Codex runs with Full Access by default on new project tasks.** It can use the network, run commands without individual approval, and read or write files outside the workspace wherever your macOS account has access. Use this mode only for trusted tasks. Task details and code may be sent to the services you select.

1. Open `abf.app`. The built-in adapters work without a terminal. The board is empty on first launch.
2. Go to **Settings → Manage Agents**. Click **Sign In** if needed. Expand an agent to check its executable path and test the connection. If you’re already signed in, you can start a task immediately. Model availability depends on your account, network, quota, and provider permissions.
3. Click **Open Project** and select the root of a trusted Git repository. Press **⌘N** to start in **Auto**. The primary assistant can work directly and delegate independent tasks when useful. **Confirm plan before dispatch** lets you review assignments before workers start. The primary assistant can already make changes before this confirmation.
4. Check the starting branch and permissions. For Codex, you can choose **Auto Review**, **Workspace Access**, or **Read Only** in place of **Full Access**. You can save a project default and change supported permissions in task details. Reconnecting preserves the session’s selection. Custom team coordinators and reviewers use read-only access. Standalone chats and scheduled tasks start with workspace access.
5. Review the diff before confirming a commit. The commit includes all changes that Git doesn’t ignore. abf checks the target branch and looks for conflicts before merging.

### Workspaces and parallel tasks

A request can produce up to six subtasks. Independent tasks can run in parallel, including within a team. There’s no global concurrency limit. Tasks with dependencies run in the specified order. The lead assistant may use two providers at once.

- **Git projects.** Each regular task gets a worktree based on a local commit of the **Starting Branch**. The default is the branch that was checked out when you added the project. You can refresh the list, select another branch, or save a new default when creating a task. Uncommitted changes stay in the original directory. If a prerequisite task has uncommitted changes, commit them before retrying the dependent task.
- **Ordinary folders.** Parallel sessions share the same directory. Avoid editing the same file in two sessions at once.
- **Multiple repositories.** Under **Task Board → Project Groups**, group two to six open Git repositories, such as separate frontend and backend projects. Choose **Dispatch Across Repositories**, enter the shared request, and assign an agent and any additional instructions to each repository. Tasks run independently. Open task details to jump between sessions in the same batch. See the [orchestration guide](docs/orchestrator.md).

Type `@` in the task composer to find files and project skills. Selecting a result inserts only its relative path. To include code, choose **Quote Selection** or **Quote Entire File** in **Files** or **Artifacts**. Check the draft before sending. You can also link an open pull request under **Review and Delivery** in the task sidebar.

### Pausing and reconnecting

Closing the window leaves tasks running. By default, **⌘Q** pauses them. Resume them from **Pending**, or enable [background execution](#background-execution). Reconnecting to a running backend preserves the current turn. Manually retrying a paused task may resend an unfinished instruction.

abf releases idle connections after five minutes if the adapter supports `session/load` or `session/resume`. It reloads the session when you continue the conversation. There’s no limit on the number of idle connections. For adapters without resume support, mark the task complete to release the process.

## Development and testing

The development environment uses Node.js 24, npm 11, and Git on an Apple Silicon Mac. Run these commands from the repository root.

```sh
npm ci
npm start
```

| Command | What it does |
| --- | --- |
| `npm test` | Builds the app and runs local tests with temporary repositories and mock ACP processes. |
| `RELAY_SOAK_ROUNDS=100 npm test` | Runs six simulated tasks for 100 rounds to check concurrency, session recovery, and child process shutdown. RSS measures the test process at the end of each round and excludes adapter processes and the Electron UI. |
| `npm run test:ui` | Opens isolated test windows and exercises the desktop workflows listed below. |
| `npm run package` | Creates a locally signed app at `release/abf-darwin-arm64/abf.app`. Apple has not notarized it. Set `ABF_PACKAGE_OUT` to a separate output directory to avoid overwriting a running copy. |

The UI tests cover the board, built-in adapter handshakes, custom ACP adapters, permissions, browser previews, GitHub, manual PR linking, workspace references, cross-repository tasks, schedules, history imports, mobile inboxes and forms, archive cleanup, device annotations, model switching, backend reconnection, structured questions, and session rewind. Preview and mobile tests use temporary local services. Integration tests use isolated temporary directories and mock external commands.

The React board and session views live in `src/`. Electron, ACP, scheduling, Git, and storage code live in `desktop/`. Packaging copies only the compiled files in `build/` that correspond to the current source and excludes local data and caches.

## Agents and local data

### Finding installed agents

At startup and when you click **Refresh Detection**, abf searches `PATH`, Homebrew, NVM, Volta, fnm, and other installation directories for these tools.

- Codex, Claude Code, Gemini CLI, OpenCode, GitHub Copilot, Cursor Agent, and Goose
- Qwen Code, Kimi CLI, Auggie, Kiro CLI, Kilo Code, Mistral Vibe, and Factory Droid
- Grok Build, Kimchi, OMP, MiniMax Code, MiMo Code, Devin, and Open Interpreter
- Stakpak, Prime Agent, OpenHands, DeepSeek Harness, and Vercel fx

Detection usually queries the version and also checks sign-in status for Codex and Claude Code. The names `dsh`, `fx`, and the Kilo Code alias `kilo` can refer to unrelated programs. abf only checks their paths, so verify the executable before using it.

Sign-in status and ACP handshake results appear separately. New connections prefer locally installed copies of Codex and Claude Code. Refreshing leaves existing connections intact. For other programs, click **Add Agent** to check the executable and ACP arguments before saving. Finding a program by name doesn’t guarantee compatibility or authentication.

### Adding an ACP adapter

Go to **Settings → Manage Agents → Add Agent**. Enter the absolute path to a local executable that supports ACP v1 over stdio, with one argument per line. Expand the details and click **Test Connection** to see which capabilities the adapter advertises, including session recovery, image input, mid-turn instructions, history import, and system prompts.

Session recovery and model switching depend on the adapter. The Stakpak preset keeps the connection open because reloading with `session/load` after the process exits can lose context.

Adapters run as your macOS user and execute tool operations themselves. abf displays permission requests sent by the adapter. Workspace isolation does not restrict operating system permissions. Add only trusted programs and keep secrets out of arguments.

### Storage and verification

New installations use `~/Library/Application Support/abf/`. Existing installations continue to use `~/Library/Application Support/Relay/`. SQLite stores conversations and permission prompts locally in plain text. Task branches and workspaces remain available for review.

Local verification covered packaged app startup, ACP handshakes with Codex and Claude Code, session creation, and model lists. Tests used local adapters for model replies, task assignment, and approvals without calling paid models. GitHub reads were checked against a real repository, writes against a local mock service, and device screenshots with mock commands. External services still require compatible devices, accounts, permissions, and network access.

## GitHub

Open **GitHub** in the sidebar. abf uses your local GitHub CLI session. Run `gh auth login` if needed and restart abf after installing `gh` for the first time.

Select a local project whose `origin` points to `github.com`, or click **Clone Repository**. Choose one of your repositories, search GitHub, or enter an HTTPS URL. Choose a destination and abf opens the clone automatically. It won’t overwrite an existing directory with the same name.

If you opened a folder before initializing Git, abf detects the repository after the first commit when you launch the app or open **GitHub**. The project and session history stay intact. If tasks are running, wait for them to finish and click **Detect Again**.

### Pull requests, Actions, and issues

- **Pull requests.** Filter by state or search by title or `#number`. A direct number lookup ignores the state filter. If no PRs are open, click **View All PRs** to browse closed and merged requests. Results appear 20 per page. Open a PR to see commits, checks, reviews, comments, and file statistics. Details include up to 100 checks, 100 files, the latest 12 comments, and unresolved items from the latest 40 review threads. Choose **Open on GitHub** for the complete record.
- **CI / Actions.** Filter runs by status and inspect jobs and failed steps. **View Logs** shows up to the last 12,000 characters of a failed job. Basic redaction may miss sensitive data. Select the checkbox to include up to the last 4,000 characters in a manual draft. Automatic fixes have a separate log setting, limited to 3,000 characters from one failed job in the same repository at the same commit.
- **Issues.** Search issues, read comments, and create task drafts. Optional **Automatic Issue Intake** matches labels or assignees. Every five minutes it checks the latest 30 open issues, adds up to five tasks, and skips duplicates by repository and issue number. Tasks start paused. Click **Resume Task** to start Codex in read-only mode. Removing the project or changing `origin` stops intake.

### Tracking a pull request

The repository view refreshes about every two minutes while visible. For tasks in progress or awaiting review, abf looks for a single open PR matching the repository, source branch, target branch, and commit. Automatic matching skips forks. Each task can track one PR. Open the task’s **PR** or **Issue** tab to add feedback to the original conversation draft.

To link a PR manually, click **Link Existing PR** and enter a number or URL from the same repository. PRs from forks and those with a different branch, target, or commit support status tracking only. **Unlink PR** prevents that task from automatically linking the same PR again and leaves the PR unchanged on GitHub. See [linking a PR manually](docs/orchestrator.md#%E6%89%8B%E5%8A%A8%E5%85%B3%E8%81%94-pr).

### Starting tasks and making changes

Before starting a single-agent task from GitHub, review the external content and permissions. PR and Actions tasks recheck the commit, fetch any required Git objects, and create an isolated workspace at that commit. You can commit locally in this snapshot, but you can’t push directly to the source branch. Issue tasks start from the project’s local branch.

PR reviews default to read-only Codex. Other GitHub drafts default to workspace access. GitHub tasks don’t inherit the project’s automatic tests or fixes. A separate workspace does not provide a security sandbox.

Under **More Actions**, you can comment, close, or reopen an issue or PR. For PRs, you can also switch between draft and ready, request reviews, resolve threads, choose a merge method, or join and leave the merge queue. Use **Post to Issue** to publish a text artifact as a comment. Remote changes require confirmation in a system dialog and are subject to account permissions and repository rules. GitHub may merge a queued PR automatically once it meets the requirements.

## Background execution

Under **Settings → General → Local Execution**, choose **Keep Sessions and Restart abf** to reconnect the new window to the same backend. Enable **Continue accepted ACP tasks after quitting** to keep local work running for up to 24 hours after you quit. Reopen abf to continue the same turn, answer questions, or handle approvals. Sleep, shutdown, and adapter exits may interrupt work.

With menu bar mode enabled in the same settings, **⌘Q** hides the app and leaves tasks and sharing active. Click **abf** in the menu bar to reopen the window. Menu bar mode takes precedence over background execution after quitting. To stop local tasks, choose **Pause Tasks and Quit abf**. The packaged app can also start when you log in to your Mac.

## Roles and collaboration

Press **⌘N** in a folder or Git project to choose how the task runs.

- **Auto** is the default. The primary assistant uses the planning model with execution permissions and follows both planning and execution rules. It can answer directly, edit files, continue working in parallel with workers, and request corrections after checking their reports, test status and available diffs. Set a preferred worker or let the assistant choose. Each new delegation waits for approval if you select **Confirm plan before dispatch**.
- **Single Agent** keeps execution with one assistant. The optional review setting still applies.
- **Custom Team** lets you specify roles and assignments in a template or have a read-only planner split the request before execution.

In Git projects, Auto workers start from the primary assistant’s original commit in separate worktrees. The primary assistant receives up to 14,000 characters of each worker’s diff. Review and deliver each branch separately. abf does not merge them automatically.

Expand **Project Rules and Defaults** to set model IDs and instructions for planning, execution, and review. Each role also receives the shared rules. Project rules start empty.

### Workspace setup

For Git projects, you can specify one setup command, such as `npm ci`. It runs in each executor’s workspace before the first turn and times out after five minutes. If it fails, edit the command or clear it to skip setup, then click **Resume Task**.

The command runs under your macOS account and can modify files even when the agent has read-only access. Use it only with trusted repositories and branches.

### Code review

Automatic review is off by default. When enabled, the reviewer receives the request and the diff. Choose zero to three automatic fix rounds. Zero runs the review alone.

Open **Review** in the task sidebar to change settings for the session, request an immediate review, inspect manual and automatic results, or add feedback to the draft. abf asks the executor to rerun tests and report the result. Verify the actual test output before confirming a commit or merge. Empty or oversized diffs and feedback that abf can’t parse require manual inspection.

## Everyday use

### Sessions and messages

| Shortcut | Action |
| --- | --- |
| **⌘K** | Find a session. You can pin, rename, archive, or restore it. |
| **⌘F** | Search the whole conversation, including collapsed tool details. |
| **Return** | Queue a follow-up for the next turn while the executor is working. Standalone chats also support queued messages. |
| **⌘Return** | Send plain text to the current turn if the adapter supports it. The draft stays in place if delivery is unconfirmed. |

Long conversations open at the latest messages. Click **Show Earlier Messages** at the top to load older pages or use the down arrow to return to the latest message.

- **Import history.** Under **All Sessions → Import History**, preview ACP conversations from the same project. An imported session waits for a new message. By default, the model does not receive the imported history.
- **Clean up.** Archive a session before deleting it. Deletion leaves the working directory on disk. Under **Archived → Preview Cleanup**, inspect batches of workspaces and remove selected clean ones while keeping branches and session records.
- **Answer questions.** Agents can ask for text, choices, numbers, or yes/no answers. Only **Submit Answers** sends your response. Never enter passwords, keys, or verification codes. Adapters can update plans, summarize compressed context, and suggest next steps. Clicking a suggestion adds it to your draft.
- **Rewind or fork.** If the adapter provides a checkpoint, select **Rewind Before This Turn** on a user message while the executor is idle. The original messages remain in the local record. Rewinding leaves workspace files, Git state, and external actions unchanged. If rewind is unavailable, you can still fork from a reply.
- **Switch agents or models.** A handoff includes the latest six messages as text, up to 10,000 characters, on the next turn. Model selection, reasoning effort, and session modes depend on the adapter. abf prefers ACP `configOptions` and also supports older adapters that expose only `models.availableModels` and `session/set_model`.

Standalone chats use dedicated local directories. The agent still has the permissions granted to it on your Mac.

### Images, files, and devices

Paste, drop, or select up to four images per message, each up to 20 MB. abf limits the longest edge to 2,048 pixels, uses PNG for transparency and JPEG otherwise, and takes the first frame of animations. Click a draft thumbnail to draw, add arrows or text, erase, remove connected areas of similar background color, or resize proportionally. Saving replaces the draft image and leaves the original file intact.

Inside a task, you can browse files, edit small text files, inspect artifacts, and open a local terminal. Terminals use the system Ruby on macOS and keep running when you switch tabs. [Browser preview](#browser-preview) runs in a separate native browser view. A red rectangle annotation adds a screenshot of the entire visible area to your draft. Check it before sending.

Under **Devices**, select a running iOS Simulator or Android Emulator to capture a screenshot, watch a live preview, or mark a region. Screenshots go into the current draft and wait for you to send them.

### Settings, schedules, and mobile access

- **Settings** lets you enable system notifications and manage project skills and MCP configuration. Git worktrees inherit only committed configuration. To import a GitHub issue, sign in with `gh` and select an issue to append it to the task draft.
- **Automation** supports daily, weekday, weekly, or custom schedules with multiple days of the week. Use local time or a fixed time zone. Run once while paused, continue the previous session, or use report mode. Templates cover PRs awaiting review, issue triage, and release notes. The Mac must be awake and abf running. Missed runs are skipped.
- **[Mobile access](MOBILE.md)** is off by default. Use a trusted HTTPS tunnel you host to generate a single-use pairing QR code. Grant separate permissions for replies, tool approvals, answers to agent questions, diffs, review summaries, and task submissions that require confirmation. [Headless mode](docs/headless.md) uses a separate data directory and does not automatically sync desktop data.

## Browser preview

### Open a local site

1. Open **Preview** in a task. Enter an HTTP or HTTPS URL on `localhost`, `127.0.0.1`, or `[::1]`, or pick a URL detected in the task terminal. Only top-level navigation is restricted. Pages can still access the network, so use trusted local sites.
2. If dependencies are installed and `package.json` contains a supported Vite or Next.js dev script, confirm startup to run the local development server on an automatically assigned loopback port. abf skips dependency installation. Stop the server from the preview or the board.
3. Switch sessions without losing open pages. To compare two tasks in the same project, open both previews, click **Side by Side**, and select the other task. Close a detached window to dock it again.

### Profiles and diagnostics

The default temporary profile belongs to the current task. Click **Temporary** to create or choose a named profile that shares sign-in state and site storage across tasks. Switching profiles closes the current page and revokes AI access. You can delete a profile only when no page is using it. Use separate test accounts and avoid sensitive personal information.

The preview supports back, forward, reload, detached windows, developer tools, and red rectangle annotations. The console keeps the latest 80 short messages. Network recording is off by default. Each recording runs for 60 seconds and retains up to 80 entries with the method, status, and URL. It omits headers and bodies and strips query strings and fragments. Paths, logs, and screenshots can still contain sensitive data.

### Let an agent use the preview

Click **Allow AI** in an executor’s preview, then send a message in the conversation, for example, “Enter sample data, click Save, and check the result and console.”

The model can request page snapshots, same-origin navigation, clicks, text entry, scrolling, screenshots, and diagnostics through structured ACP replies. It must follow the action format, and the adapter must support images to receive screenshots. Each new desktop instruction allows up to eight actions and may trigger extra model calls. Controls that require a real user gesture may need manual input.

Access applies only to the current task and authorized origin. Click **Revoke Access**, switch executors, close the preview, or change origins to revoke it. Mobile replies, forwarded team messages, automatic fixes, and resumed instructions don’t inherit access. Page content, visible screenshots, and diagnostics may reach the model. Review sensitive content yourself because revoking access can’t recall data already sent.

## Task management

### Board status and conflicts

The board uses execution status, local tests, and PR information to flag tasks that need attention. After five minutes without agent activity, a running task shows **Possibly Stuck** and continues running. **Ready to Merge** requires recent PR approval, passing CI, a mergeable PR, and a clean workspace at the same commit as the PR. Check the changes before delivery.

While the project board is visible, abf checks up to 24 workspaces about every 12 seconds, prioritizing running Git tasks. It compares up to 1,000 paths per workspace. Line counts cover tracked files only. Overlapping paths indicate potential conflicts. Expand a warning to jump to a task or confirm that you want to notify the executor.

The background process list lets you stop ordinary terminals and development servers started by abf. It does not control arbitrary processes started inside adapters.

### Side chat and project memory

**Side Chat** in the task sidebar keeps recent questions and answers separate from the main conversation. Choose another agent or model and optionally attach task context and up to 32,000 characters of the current diff. You can add a reply to the main draft. Side chat runs in a separate temporary directory, denies permission requests, and selects read-only mode when available. Custom adapters still run with your account’s privileges. Share code only with trusted services.

Edit **Project Memory** in task details or settings. Each project can hold up to 4,000 characters, including conversation excerpts. Memory stays local by default. If enabled for agent use, it becomes part of the context for execution, planning, review, handoffs, and scheduled tasks in that project. Keep secrets out of project memory.

### Tests and automatic fixes

Under **Tests and Automatic Fixes**, you can specify one trusted test command when creating a task. The command runs after each execution turn in the task directory under your macOS account, with a five-minute timeout. If it fails, the executor may receive up to the last 8,000 characters of output.

You can enable responses to CI failures, PR review feedback, and merge conflicts independently. abf checks open PRs about every two minutes. Automatic follow-up requires a clean workspace and matching branch and commit. Duplicate feedback is skipped. Conflict handling is limited to editing ordinary files or suggesting changes.

Tests, reviews, and remote feedback share a limit of zero to three fix attempts. abf won’t automatically commit, push, or merge changes.

### Team templates and competing solutions

Multi-agent templates cover full-stack development, UI improvements, bug fixes, and refactoring. You can also save custom teams per project.

In Git projects, choose **Multi-Model Competition** to compare two to six solutions. Each starts from the same commit in a separate worktree. A judge compares each execution report and up to 14,000 characters of each diff. Run the evaluation again or choose a solution manually. To adopt it, inspect, commit, and merge the changes in the corresponding task.

## Team communication

Open **Collaboration Team** in the main conversation to see members, visit individual sessions, pause or resume work, or add members. Each team supports up to six workers. Standalone chats can opt into **Auto** and always ask before dispatching workers to separate directories. In ordinary folder projects, Auto assistants and workers share the project directory. Avoid overlapping edits. Editors and terminals remain free to modify files.

The lead assistant can take new requests while waiting for subtasks. Members communicate asynchronously through structured messages at the end of their replies, with up to two messages per turn and 24 per team. Busy recipients handle messages on the next turn. Paused recipients must resume first.

The queue and message history stay with the task on the host running it. Messages and task details may pass between AI providers. Check that you trust each selected service before starting.
