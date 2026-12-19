# 在常开主机上运行 abf

独立后台通过标准输入输出接收和返回 JSON 消息。

请在你控制的常开主机上准备 Node.js 24、Git、可信项目副本和所选 Agent 的本机登录状态。在 abf 源码目录执行以下命令。

```sh
npm ci
npm run build
node scripts/headless.mjs
```

进程通过标准输入接收每行一个 JSON 对象。默认不监听网络。它在 `~/.local/share/abf-headless` 中保存 SQLite 数据和工作区，使用 `--home DIR` 可改为 `DIR/abf-headless`。该进程与桌面版独立，不会同步桌面的任务或凭据。使用本机磁盘，每个目录只运行一个进程。

## 创建任务

先添加主机上的项目，记下返回的项目 ID。可用 `list` 查询项目、Agent、会话和定时任务。

```json
{"op":"add","path":"/path/to/repo"}
{"op":"list"}
```

将下面的 PROJECT 替换为项目 ID。用 `auto` 开启自动编排，主助手可直接处理需求，按需分派独立任务并检查结果。这里选择 Codex 作为主助手、Claude 执行子任务。开启 `manual` 只在启动子任务前等待确认，主助手可以先修改文件。Git 项目使用独立工作区，普通文件夹共享目录。保留 `team: true` 且省略 `auto` 可使用只读规划助手固定拆分任务。

```json
{"op":"create","project":"PROJECT","auto":true,"manual":true,"workflow":{"planner":"codex","executor":"claude","reviewer":"codex","autoReview":true,"maxFixes":1},"text":"检查最近改动并修复回归问题"}
```

用返回的任务 ID 替换 TASK。先查看任务的计划、执行状态、回复和待审批选项，确认无误后再发送对应操作。只有计划处于待确认状态时才需要 `launch`。

```json
{"op":"task","id":"TASK"}
{"op":"launch","id":"TASK"}
```

审批时使用当前 `approvals` 中的请求 ID 和选项 ID。服务不会自动批准请求。

```json
{"op":"permission","id":"TASK","key":"REQUEST","choice":"OPTION"}
```

当 `approvals` 中的请求带有 `fields` 时，使用 `answer` 回答结构化问题。将字段名和取值替换为该请求声明的内容。只发送一次，响应不明确时先重新读取任务。拒绝或取消时将 `action` 设为 `decline` 或 `cancel`，并省略 `content`。回答不会授予工具权限，请勿填写密钥。

```json
{"op":"answer","id":"TASK","key":"REQUEST","action":"accept","content":{"target":"ios","includeTests":true}}
```

## 定时执行

下例在主机当地时间每个工作日 09:00 运行。day 值 -1 表示每天，-2 表示工作日，0 到 6 依次为周日到周六。用返回的 ID 替换 SCHEDULE，第二行可暂停或恢复。

```json
{"op":"schedule","action":"save","project":"PROJECT","agent":"claude","title":"每日报告","day":-2,"time":"09:00","text":"汇总最近一天的提交"}
{"op":"schedule","action":"toggle","id":"SCHEDULE"}
```

使用 `{"op":"quit"}`、Ctrl+C 或 SIGTERM 退出。中断的任务会暂停，可先检查结果再用 `{"op":"resume","id":"TASK"}` 恢复。恢复可能重发上轮指令。需要在标准输入关闭后仍处理定时任务时，可在自己的进程管理器中运行 `node scripts/headless.mjs --stay`。主机关机、休眠或进程退出期间无法执行，错过一分钟的定时任务会跳过。

## 可选的手机连接

仅在交互式终端中为单个会话启动，默认只读。按需添加 `"reply":true` 允许追加指令、`"approve":true` 允许工具审批或 `"answer":true` 允许回答 Agent 提问。每项权限独立。第二条指令关闭连接。

```json
{"op":"mobile","action":"start","id":"TASK"}
{"op":"mobile","action":"stop"}
```

服务仅绑定主机的 127.0.0.1，手机需自备可信的本地端口转发。连接码一小时后失效。勿公开端口、记录连接码或向他人分享终端输出。任务内容会写入本机数据库，执行时可能由所选模型服务处理。此工具不创建云资源，也不安装自启动服务。
