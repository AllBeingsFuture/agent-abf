# agent-abf · abf

![abf — One request, two agents working in parallel](media/abf-cover.jpg)

abf is an Electron coding workbench for Apple Silicon Macs and Windows x64. It runs Codex and Claude Code through the Agent Client Protocol (ACP). The main process owns the local SQLite database, tasks, schedules and GitHub polling. Closing the main window quits the app.

## Getting started

> **Codex runs with Full Access by default on new project tasks.** It can use the network, run commands without individual approval, and read or write files outside the workspace wherever your user account has access. Use this mode only for trusted tasks. Task details and code may be sent to the services you select.

1. Open abf. Start a standalone conversation in **新聊天**, or choose **打开项目** (**+** next to **项目** on Windows) for a trusted repository or folder.
2. Open **设置 → Agent 管理** to sign in or check a connection. Expand the agent to see the local CLI path and adapter capabilities. Other detected CLIs are listed for reference.
3. Select **新建任务** from the project's **…** menu in the sidebar. Check the project, branch, agent, permissions and optional commands. Press **Return** in the description field to start or **Shift + Return** for a new line. With no text or images, abf opens the workspace and waits for your first message before running setup or contacting the agent.
4. Use the sidebar to open a session. The workspace menu provides files, artifacts, local web preview and any linked GitHub item.

Codex also supports Auto Review, Workspace Access and Read Only. The app declines requests for additional tool permissions. The chosen mode still governs what an agent can do without asking. A structured question is a separate form. Never enter credentials or verification codes into it.

If an adapter cancels a turn after a tool fails or a permission request is denied, abf asks the agent to continue once in the same live session. It keeps the current permissions and sends only a continuation message. Stopping the task or quitting the app prevents automatic continuation.

### Workspaces and parallel tasks

A request can produce up to six subtasks. Independent tasks can run in parallel, including within a team. There’s no global concurrency limit. Tasks with dependencies run in the specified order. The lead assistant may use two providers at once.

- **Git projects.** Each new task gets an `abf/` branch in a worktree based on a local commit of the selected branch. Existing tasks keep their branch names. Uncommitted changes stay in the original directory. A dependent worker needs its prerequisite changes committed first.
- **Local merges.** In a writable Git task, asking to merge the task into the local target branch also authorizes the agent to commit that task’s pending changes first. To exclude pending changes, ask to merge only existing commits. The target checkout must be clean. Pushing requires an explicit request.
- **Ordinary folders.** Parallel sessions share the same directory. Avoid editing the same file in two sessions at once.
- **Project groups.** Use the group control beside the sidebar project heading to group two to six Git repositories. Select a group to see its projects and sessions together. Each task belongs to one project.

Type `@` in the task composer to find files and project skills. Selecting a result inserts only its relative path. To include code, choose **Quote Selection** or **Quote Entire File** in **Files** or **Artifacts**. Check the draft before sending.

### Completion notifications

Use **设置 → 通用 → 测试通知** to check notification delivery and the current sound setting. If banners are missing, open **打开系统通知设置** and check the alert style for **abf** (**Electron** when using `npm start`). Focus may also hide banners. The app plays the chime even when macOS hides the banner. Turn off **通知提示音** for silent alerts or **任务完成通知** to disable both.

On macOS, `npm start` applies an ad hoc signature to the local Electron development bundle if it only has a linker signature. Run `npm run build && node --test tests/notifications.test.mjs && node scripts/notifications-smoke.mjs` to check the completion and settings paths with simulated system alerts.

### Dictation and read-aloud

Open **设置 → 通用 → 语音**, choose a service independently for each direction, enter the corresponding API key and click **保存语音设置**. DeepSeek uses one key for both features. The OpenAI-compatible option has a separate key and base URL, including the version path. Changing that address clears its saved key. Use a trusted HTTPS endpoint or a loopback server. The service may charge for submitted audio or text.

- **语音输入** in a new chat, new task or conversation records up to two minutes. Confirm to transcribe, or press Escape to discard the recording. At the time limit the recording is submitted automatically. The app inserts the transcript into the draft for review. Sending the message is a separate action.
- **朗读回复** on a completed reply sends prose in segments for AI-generated playback. Code blocks, images and tables are skipped. Click again or press Escape to stop. Stopping cannot undo requests already submitted.

| Service | Dictation | Read-aloud |
| --- | --- | --- |
| DeepSeek | `/v1/tools/asr` with a 16 kHz mono PCM16 WAV file | `/v1/tools/tts` with Stella or Tide |
| OpenAI-compatible | `/audio/transcriptions` with multipart `file` and `model`, returning JSON with `text` | `/audio/speech` with `model`, `voice`, `input` and `response_format` set to `pcm`. Requires 24 kHz mono signed 16-bit little-endian PCM. |

Keys are masked during entry and never returned to the UI. **The app stores them in plain text in `speech.json` in its user data directory.** Protect this file and its backups. Use **删除密钥** and save to remove a key. The app keeps recordings and playback audio in memory. Transcripts follow normal draft storage rules.

Adapted from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/experimental) under the [MIT license](public/deepseek-harness-LICENSE.txt). Run `npm run build && node --test tests/speech.test.mjs && node scripts/speech-smoke.mjs` for focused checks with synthetic audio and mock services.

### Closing the app

Click the square stop button in the composer to interrupt a running task. Stopping a team lead also stops its active assignments. Edits already made remain in the workspace. Press **Return** during execution to send a follow-up. Closing the window or pressing **⌘Q** ends active work and local preview servers. Transcripts and saved drafts remain on disk. The app does not replay interrupted instructions on startup. Send a new message to start another turn. Restoring the provider context depends on adapter support.

## Development and testing

The development environment uses Node.js 24, npm 11, and Git on an Apple Silicon Mac or Windows x64. Run these commands from the repository root.

```sh
npm ci
npm start
```

| Command | What it does |
| --- | --- |
| `npm test` | Builds the app and runs local tests with temporary repositories and mock ACP processes. |
| `RELAY_SOAK_ROUNDS=100 npm test` | Runs six simulated tasks for 100 rounds to check concurrency, session recovery, and child process shutdown. RSS measures the test process at the end of each round and excludes adapter processes and the Electron UI. |
| `npm run test:ui` | Opens isolated test windows and exercises the desktop workflows listed below. |
| `npm run build` | Compiles the desktop process, checks the renderer types and builds the UI. |
| `npm run package` | Builds the app and creates `release/abf.pkg` for Apple Silicon without opening Installer. |
| `npm run install:mac` | Builds the package and installs it in place with macOS administrator approval. |

The UI suite uses temporary profiles, mock adapter packages, a local web server and a simulated GitHub CLI. It exercises the Electron window, IPC, agent settings, editor, teams, schedules, preview, archives, and shutdown. The packaging script includes compiled modules for the current desktop sources and excludes local test profiles.

### Windows x64

The Windows build uses the .NET Framework 4.x compiler included with Windows to build a small process launcher. It keeps each adapter, preview and workspace command in its own Windows job. Cross-packaging the Windows installer on macOS requires Mono (`mcs`); normal Mac builds do not.

The offline CLI tests use Git for Windows and Windows PowerShell to launch mock commands. Some file tests require permission to create symbolic links. Run `node scripts/bundle-mempalace.mjs` before `npm test` to include the local semantic search test.

Run `npm run test:windows` to check the window, workspaces, teams, usage and memory with isolated profiles. Set `ABF_WINDOWS_SCALE` to `1`, `1.25` or `1.5` to test a specific display scale.

Run `npm run package:win` to create the unsigned `release/abf-Setup.exe` installer. Set `ABF_PACKAGE_OUT` to a different directory to keep a previous build. Quit abf before upgrading.

Use **+** beside a project to start a task. The same three modes are available on both platforms: **自动编排**, **单 Agent 执行** and **自定义团队**.

### Installing and upgrading on macOS

Finish active tasks, quit abf and run `npm run install:mac` in Terminal. Authorize the system installer if prompted. Only the installer runs with administrator privileges. It upgrades `/Applications/abf.app` in place, even for the same version. The command checks the installed entry files and never force-quits abf. You can also double-click the latest `release/abf.pkg` to use the macOS Installer UI.

Each build replaces the single current installer after packaging succeeds. Temporary app bundles are removed on completion, errors and normal cancellation. No versioned copies or archives are created. The installer does not search other directories for old copies or modify chat history, settings or either data directory below.

Set `ABF_PACKAGE_OUT` to change the output directory, not the installation destination. The app is ad hoc signed; the local installer is unsigned and not notarized.

## Local data

New installations use `~/Library/Application Support/abf/` on macOS or `%APPDATA%\abf` on Windows. If abf finds an existing database in the sibling `Relay` directory, it continues to use that directory. Treat the SQLite database, workspace files and browser profiles as private. Conversations, drafts and command output may contain sensitive information in plain text.

When upgrading, quit the older version first. The database permits a single writer. Conversations from unavailable agents remain readable. Schedules assigned to those agents are disabled until edited. On startup, abf removes the discontinued daily usage report table and discards saved output from successful setup and test commands. Failed commands retain their diagnostic output.

## GitHub

Open **GitHub** in the sidebar. abf uses your local GitHub CLI session. Run `gh auth login` if needed and restart abf after installing `gh` for the first time.

Select a local project whose `origin` points to `github.com`, or click **Clone Repository**. Choose one of your repositories, search GitHub, or enter an HTTPS URL. Choose a destination and abf opens the clone automatically. It won’t overwrite an existing directory with the same name.

If you opened a folder before initializing Git, abf detects the repository after the first commit when you launch the app or open **GitHub**. The project and session history stay intact. If tasks are running, wait for them to finish and click **Detect Again**.

### Pull requests, Actions, and issues

- **Create a PR from chat.** In a writable Git task, explicitly ask the agent to open a PR. It can push the task branch as needed and return the link to a new or existing PR. Ask for a commit as well to include uncommitted changes. Merging and pushing the target branch each require a separate instruction.
- **Pull requests.** Filter by state or search by title or `#number`. A direct number lookup ignores the state filter. If no PRs are open, click **View All PRs** to browse closed and merged requests. Results appear 20 per page. Open a PR to see commits, checks, reviews, comments, and file statistics. Details include up to 100 checks, 100 files, the latest 12 comments, and unresolved items from the latest 40 review threads. Choose **Open on GitHub** for the complete record.
- **CI / Actions.** Filter runs by status and inspect jobs and failed steps. **View Logs** shows up to the last 12,000 characters of a failed job. Basic redaction may miss sensitive data. Select the checkbox to include up to the last 4,000 characters in a manual draft. Automatic fixes have a separate log setting, limited to 3,000 characters from one failed job in the same repository at the same commit.
- **Issues.** Search issues, read comments, and create task drafts. Optional **Automatic Issue Intake** matches labels or assignees. Every five minutes it checks the latest 30 open issues, adds up to five tasks, and skips duplicates by repository and issue number. Tasks start paused. Open the issue in the project sidebar and click **只读分析** to start Codex in read-only mode. Removing the project or changing `origin` stops intake.

### Tracking a pull request

The repository view refreshes about every two minutes while visible. For tasks in progress or awaiting review, abf looks for a single open PR matching the repository, source branch, target branch, and commit. Automatic matching skips forks. Each task can track one PR. Open **Workspace** and select the linked **PR** or **Issue** to add feedback to the original conversation draft.

### Starting tasks and making changes

Review external content and permissions before starting a task from GitHub. PR and Actions tasks recheck the commit, fetch any required Git objects, and create an isolated workspace at that commit. Issue tasks start from the project’s local branch.

PR reviews default to read-only Codex. Other GitHub drafts default to workspace access. GitHub tasks don’t inherit the project’s automatic tests or fixes. A separate workspace does not provide a security sandbox.

Under **More Actions**, you can comment, close, or reopen an issue or PR. For PRs, you can also switch between draft and ready, request reviews, resolve threads, choose a merge method, or join and leave the merge queue. Use **Post to Issue** to publish a text artifact as a comment. Remote changes require confirmation in a system dialog and are subject to account permissions and repository rules. GitHub may merge a queued PR automatically once it meets the requirements.

## Roles and collaboration

Choose a task mode in **新建任务**.

- **Auto** is the default. The primary assistant uses the planning model with execution permissions and follows both planning and execution rules. It can answer directly, edit files, continue working in parallel with workers, and request corrections after checking their reports and test status. Set a preferred worker or let the assistant choose. Each new delegation waits for approval if you select **Confirm plan before dispatch**.
- **Single Agent** keeps execution with one assistant.
- **Custom Team** lets you specify roles and assignments in a template or have a read-only planner split the request before execution.

In Git projects, Auto workers start from the primary assistant’s original commit in separate worktrees. The primary assistant receives branch names without automatic Git diffs. Review and deliver each branch separately. abf does not merge them automatically.

Expand **Project Rules and Defaults** to set model IDs and instructions for planning and execution. Each role also receives the shared rules. Project rules start empty.

The four team presets cover full-stack work, UI improvements, fixes and refactoring. You can save custom teams per project. Open the team panel to see progress and the message log or to add a member. Members exchange structured messages and may share task details across providers. If an assignment fails, the app skips tasks that depend on it.

### Workspace setup

For Git projects, you can specify one setup command, such as `npm ci`. It runs in each executor’s workspace before the first turn and times out after five minutes. If it fails, edit the command or clear it to skip setup, then send a new instruction.

The command runs under your user account and can modify files even when the agent has read-only access. Use it only with trusted repositories and branches.

## Everyday use

### Sessions and messages

Select a session from the sidebar. Press **Return** to send, or **Shift+Return** for a new line. You can send additional text and images while the agent works. If the adapter cannot take a message mid-turn, abf queues it for the next turn. Stopping, archiving or closing the app keeps queued messages in local history. They are not sent automatically on restart. With the input box empty, choose **恢复到输入框** on an unsent message to restore its text, images and quotes for review.

Each turn shows elapsed time as it runs. When the answer is ready, click the elapsed time to review intermediate messages, commands and plans. The copy button below the final answer copies just that answer. Older turns without timing data use **执行过程** for expandable details.

Long conversations open at the latest messages. Click **Show Earlier Messages** at the top to load older pages or use the down arrow to return to the latest message.

- **Manage sessions.** The session menu lets you pin, rename and archive. Archiving hides the session’s branch from **新建任务** until you restore the session. If that branch was the saved default, the picker temporarily selects the project’s initial branch. Restore a session from its project menu, the standalone chat archive or **设置 → 已归档的会话**. You can clean selected worktrees separately. Finish archiving a session before manually deleting its record and attachments.
- **Archive retention.** Archives are kept indefinitely by default. In **设置 → 已归档的会话**, choose automatic deletion after 1, 7, 15 or 30 days. Existing archives get the full period when you enable it. New archives count from the time of archiving. Restoring a session cancels its countdown. The app checks on startup and every minute while open, deferring sessions still in use or required by other tasks. Deletion removes local records and attachments while preserving working files and Git branches.
- **Answer questions.** Agents can ask for text, choices, numbers, or yes/no answers. Only **Submit Answers** sends your response. Never enter passwords, keys, or verification codes. Adapters can update plans, summarize compressed context, and suggest next steps. Clicking a suggestion adds it to your draft.
- **Quote a reply.** Select text in an assistant reply and choose **添加到对话** or **在侧边聊天中提问**. Use **引用回复** in the reply menu for the entire answer. Review the excerpts above your draft and remove any you don't want to share. Sending includes the full excerpts with your question, even when side chat task context is off. Expand the annotation count above a sent message to read them again.
- **Rewind or fork.** If the adapter provides a checkpoint, select **Rewind Before This Turn** on a user message while the executor is idle. The original messages remain in the local record. Rewinding leaves workspace files, Git state, and external actions unchanged. If rewind is unavailable, you can still fork from a reply.
- **Model settings.** Use the selector by the send button to choose a model and reasoning level when supported by the adapter. In older Codex sessions, opening the selector loads missing settings.

Standalone chats do not create a workspace, a Git branch or a copy of your files. When you request a change, the agent works on the original paths you specify, subject to its permissions. New Codex chats default to Auto Review. Choose Read Only or Full Access before sending if needed. Older chat directories are left on disk, not reopened as workspaces.

### Images and files

Drag folders or non-image files from Finder or File Explorer into the message box, or choose **＋ → 文件和文件夹**. abf adds their local paths to the draft without copying the contents. The agent's existing permissions determine what it can read.

Paste, drop, or select up to four images per message, each up to 20 MB. abf limits the longest edge to 2,048 pixels, uses PNG for transparency and JPEG otherwise, and takes the first frame of animations. Click a draft thumbnail to draw, add arrows or text, erase, remove connected areas of similar background color, or resize proportionally. Saving replaces the draft image and leaves the original file intact.

Click a sent thumbnail to view the image. Use the arrow keys to move between images in the same message and **Esc** to close. abf keeps the sent copy locally until you delete the session. Older messages may have only a thumbnail.

Web links in assistant replies open in your default browser. In the current workspace, documents, web pages, audio, archives, disk images, installers and folders open with their default app. On macOS, links to `.command` scripts and `.app` bundles show the actual filename and can run the item with one click. Only run items you trust.

Local images and videos open in a compact viewer with a button to reveal the file in Finder or File Explorer. Source code, configuration files and unrecognized files open a details dialog with a button to reveal the file in its folder. On macOS you can also choose Quick Look. For unsupported media on Windows, choose **用默认应用打开**. Remote images load only when you click their links.

Browse workspace files, edit small text files and inspect artifacts. Use **⌘S** on macOS or **Ctrl+S** on Windows to save an edit. Quoting a selection inserts it in the draft, including any unsaved edits.

### Settings and schedules

- **Settings** includes appearance and **技能与 MCP**. Choose **全局配置** to share skills and MCP servers across projects and standalone chats, or **项目配置** to edit one project's files. New Git worktrees inherit only committed project files.
- **Global configuration** uses the same files as the local CLIs. By default, Codex reads MCP servers from `~/.codex/config.toml` and Claude Code from `~/.claude.json`. The editor shows only the MCP section of each user file. Select the skill directory for your agent. Start a new session after saving. Loading and trust decisions belong to each agent.
- **Automation** supports daily, weekday, weekly, or custom schedules with multiple days of the week. Use local time or a fixed time zone. Run once while paused, continue the previous session, or use report mode. Templates cover PRs awaiting review, issue triage, and release notes. The Mac must be awake and abf running. Missed runs are skipped.

## Browser preview

### Open a local site

1. Open **Workspace → Preview** in a task. Enter an HTTP or HTTPS URL on `localhost`, `127.0.0.1`, or `[::1]`. Only top-level navigation is restricted. Pages can still access the network, so use trusted local sites.
2. If dependencies are installed and `package.json` contains a supported Vite or Next.js dev script, confirm startup to run the local development server on an automatically assigned loopback port. abf skips dependency installation. Stop the server from the preview.
3. Switch sessions without losing open pages. To compare two tasks in the same project, open both previews, click **Side by Side**, and select the other task. Close a detached window to dock it again.

### Profiles and diagnostics

The default temporary profile belongs to the current task. Click **Temporary** to create or choose a named profile that shares sign-in state and site storage across tasks. Switching profiles closes the current page and revokes AI access. You can delete a profile only when no page is using it. Use separate test accounts and avoid sensitive personal information.

The preview supports back, forward, reload, detached windows, developer tools, and red rectangle annotations. The console keeps the latest 80 short messages. Network recording is off by default. Each recording runs for 60 seconds and retains up to 80 entries with the method, status, and URL. It omits headers and bodies and strips query strings and fragments. Paths, logs, and screenshots can still contain sensitive data.

### Let an agent use the preview

Click **Allow AI** in an executor’s preview, then send a message in the conversation, for example, “Enter sample data, click Save, and check the result and console.”

The model can request page snapshots, same-origin navigation, clicks, text entry, scrolling, screenshots, and diagnostics through structured ACP replies. It must follow the action format, and the adapter must support images to receive screenshots. Each new desktop instruction allows up to eight actions and may trigger extra model calls. Controls that require a real user gesture may need manual input.

Access applies only to the current task and authorized origin. Revoke access, close the page or change origins to end it. Forwarded team messages and automatic repairs do not inherit access. Page content, visible screenshots and diagnostics may reach the model. Review sensitive content before sharing it.

### Side chat

Open **Side Chat** from the title bar to keep questions and answers separate from the main conversation. Closing the panel keeps the draft while you stay in the task. Choose an agent and model, then decide whether to include the task context. You can add a reply to the main draft. Side chat runs in a separate temporary directory, denies permission requests, and selects read-only mode when available. Share code only with trusted services.

### Tests and automatic fixes

You can specify one trusted test command when creating a task. It runs after each execution turn in the task directory under your user account, with a five-minute timeout. A local failure is reported in the conversation. Expand **查看测试输出** in the conversation to inspect the output. The app does not send it back for automatic repair.

You can enable responses to CI failures, PR review feedback, and merge conflicts independently. abf checks open PRs about every two minutes. Archiving a session stops PR polling and new automatic repairs. Workspace cleanup checks the linked PR again and skips the workspace if the PR is open or its status cannot be verified. Automatic follow-up requires a clean workspace and matching branch and commit. Duplicate feedback is skipped. Conflict handling is limited to editing ordinary files or suggesting changes.

The selected PR feedback sources share a limit of zero to three repair attempts. Zero means report only. Automatic repairs do not commit, push or merge changes.

See the [Chinese workflow guide](docs/orchestrator.md) for the desktop controls.
