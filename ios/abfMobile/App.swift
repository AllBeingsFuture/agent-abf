import SwiftUI

@main struct MobileApp: App {
    @StateObject private var client = Client()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            Home().environmentObject(client)
                .onAppear { updatePhase(phase) }
                .onChange(of: phase, perform: updatePhase)
        }
    }

    private func updatePhase(_ state: ScenePhase) {
        if state != .inactive { client.foreground(state == .active) }
    }
}

@ViewBuilder
private func navigationContainer<Content: View>(@ViewBuilder content: () -> Content) -> some View {
    if #available(iOS 16, *) {
        NavigationStack(root: content)
    } else {
        NavigationView(content: content).navigationViewStyle(.stack)
    }
}

struct Home: View {
    @EnvironmentObject var client: Client
    @State private var scanning = false
    @State private var invitation: Invitation?
    @State private var name = "我的 iPhone"
    @State private var remove = false

    var body: some View {
        navigationContainer {
            VStack(spacing: 0) {
                HStack {
                    Circle().fill(client.online ? .green : .secondary).frame(width: 8, height: 8)
                    Text(client.status)
                    Spacer()
                    if client.paired {
                        Menu {
                            Button("重新连接") { client.reconnect() }
                            Button("解除配对", role: .destructive) { remove = true }
                        } label: { Image(systemName: "ellipsis.circle").font(.title3) }
                    }
                }.font(.subheadline).padding(.horizontal).padding(.vertical, 10)
                if !client.notice.isEmpty {
                    Button { client.notice = "" } label: {
                        Label(client.notice, systemImage: "exclamationmark.circle").font(.callout)
                    }.padding().foregroundStyle(.orange)
                }
                if client.uncertain {
                    VStack {
                        Text("结果待确认。请核对电脑上的任务记录，未确认的操作不会自动重发。")
                        Button("已核对，继续操作") { client.uncertain = false }.disabled(!client.online)
                    }.padding().font(.callout).background(.orange.opacity(0.13))
                }
                if !client.paired { pairing }
                else if !client.online {
                    offline
                } else if client.taskID != nil {
                    if let detail = client.detail { Conversation(detail: detail).id(detail.task.id) }
                    else { ProgressView().frame(maxHeight: .infinity) }
                } else if let project = client.projects.first(where: { $0.id == client.projectID }) {
                    TaskList(project: project)
                } else {
                    List {
                        Section("已授权项目") {
                            if client.projects.isEmpty { Text("请在 Mac 上选择允许访问的项目。").foregroundStyle(.secondary) }
                            ForEach(client.projects) { p in
                                Button { client.selectProject(p.id) } label: {
                                    HStack {
                                        Label(p.name, systemImage: "folder")
                                        Spacer()
                                        Text(p.access == "control" ? "可控制" : "仅查看").font(.caption).foregroundStyle(.secondary)
                                        Image(systemName: "chevron.right").font(.caption)
                                    }
                                }
                            }
                        }
                    }.refreshable { client.request("projects.list") }
                }
            }
            .navigationTitle(client.detail?.task.title ?? client.projects.first(where: { $0.id == client.projectID })?.name ?? "abf")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    if client.projectID != nil {
                        Button {
                            if client.taskID != nil { client.selectTask(nil) } else { client.selectProject(nil) }
                        } label: { Label("返回", systemImage: "chevron.left") }
                    }
                }
            }
            .confirmationDialog("解除配对会清除本机凭据。请同时在 Mac 撤销此设备。", isPresented: $remove, titleVisibility: .visible) {
                Button("解除配对", role: .destructive) { client.unpair() }
            }
            .sheet(isPresented: $scanning) {
                navigationContainer {
                    Scanner { text in
                        scanning = false
                        guard let text else { client.notice = "相机不可用。请在系统设置中允许 abf 使用相机。"; return }
                        do { invitation = try Invitation.scan(text); client.notice = "" }
                        catch { client.notice = "二维码无效或已过期，请在电脑上刷新。" }
                    }.navigationTitle("扫描 Mac 上的二维码").navigationBarTitleDisplayMode(.inline)
                        .toolbar { Button("取消") { scanning = false } }
                }
            }
        }
    }

    @ViewBuilder private var offline: some View {
        let hint = Text("请确认 Mac 已唤醒并运行 abf。如果电脑已撤销授权，请解除配对后重新扫码。")
        if #available(iOS 17, *) {
            ContentUnavailableView("电脑离线", systemImage: "desktopcomputer.trianglebadge.exclamationmark", description: hint)
        } else {
            VStack(spacing: 12) {
                Image(systemName: "desktopcomputer").font(.largeTitle).foregroundStyle(.secondary)
                Text("电脑离线").font(.title2.bold())
                hint.multilineTextAlignment(.center).foregroundStyle(.secondary)
            }.padding(32).frame(maxHeight: .infinity)
        }
    }

    var pairing: some View {
        VStack(spacing: 20) {
            Image(systemName: "iphone").font(.system(size: 48)).foregroundStyle(.blue)
            if client.provisional {
                ProgressView("Mac 已允许配对，正在验证设备…")
                Text("请保持此页面打开，连接中断时会自动重试。")
                    .foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("取消配对") { client.unpair() }
            } else if !client.code.isEmpty {
                Text("核对配对码").font(.title2.bold())
                Text(client.code).monospacedDigit().font(.largeTitle.bold()).tracking(5)
                Text("请在 Mac 上确认数字和授权范围一致。").foregroundStyle(.secondary)
                Button("取消配对") { client.unpair() }
            } else if let value = invitation {
                Text("确认中转服务").font(.title2.bold())
                Text((try? value.auth.endpoint().host) ?? "").bold().textSelection(.enabled)
                TextField("设备名称", text: $name).textFieldStyle(.roundedBorder)
                Button("确认并连接") { invitation = nil; client.pair(value, name: name) }.buttonStyle(.borderedProminent)
                Button("取消") { invitation = nil }
            } else {
                Text("连接你的 Mac").font(.title.bold())
                Text("在 abf 设置中打开「移动端控制」，选择项目，然后点击「添加设备」。")
                    .multilineTextAlignment(.center).foregroundStyle(.secondary)
                Button { scanning = true } label: { Label("扫码配对", systemImage: "qrcode.viewfinder") }
                    .buttonStyle(.borderedProminent).controlSize(.large)
            }
        }.padding(32).frame(maxHeight: .infinity)
    }
}

struct TaskList: View {
    @EnvironmentObject var client: Client
    let project: Project
    var body: some View {
        List {
            Section("最近更新") {
                if client.tasks.isEmpty { Text("暂无可见任务").foregroundStyle(.secondary) }
                ForEach(client.tasks) { task in
                    Button { client.selectTask(task.id) } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(task.title).lineLimit(2).foregroundStyle(.primary)
                            HStack {
                                Text("AG-" + String(task.seq) + " · " + task.agent)
                                if let branch = task.branch { Text(branch).lineLimit(1) }
                                Spacer()
                                Text(task.status).foregroundStyle(.blue)
                            }.font(.caption).foregroundStyle(.secondary)
                        }
                    }.buttonStyle(.plain)
                }
                if let next = client.next { Button("加载更多") { client.request("tasks.list", ["projectId":project.id,"cursor":next]) } }
            }
        }.refreshable { client.refresh() }
        .safeAreaInset(edge: .bottom) {
            if project.canCreate { Composer(scope: project.id, creating: true) }
            else { Text("此项目仅可查看任务或需在电脑上新建。").font(.footnote).padding() }
        }
    }
}

struct Composer: View {
    @EnvironmentObject var client: Client
    let scope: String
    let creating: Bool
    var body: some View {
        let key = (creating ? "project:" : "task:") + scope
        let draft = Binding(get: { client.drafts[key] ?? "" }, set: { client.drafts[key] = $0 })
        let text = draft.wrappedValue
        let placeholder = creating ? "新建任务…" : "补充消息…"
        HStack(alignment: .bottom) {
            Group {
                if #available(iOS 16, *) {
                    TextField(placeholder, text: draft, axis: .vertical)
                        .lineLimit(1...6).textFieldStyle(.roundedBorder)
                } else {
                    TextEditor(text: draft)
                        .frame(height: 72)
                        .overlay(alignment: .topLeading) {
                            if text.isEmpty {
                                Text(placeholder).foregroundColor(Color(uiColor: .placeholderText))
                                    .padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false)
                            }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(uiColor: .separator)))
                        .accessibilityLabel(placeholder)
                }
            }.disabled(client.writing)
            Button(creating ? "创建" : "发送") {
                client.request(creating ? "task.create" : "task.send",
                               [creating ? "projectId" : "taskId": scope, "text":text], draft: key)
            }.buttonStyle(.borderedProminent)
                .disabled(client.writing || client.uncertain || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.unicodeScalars.count > 12000)
        }.padding().background(.bar)
    }
}

struct Conversation: View {
    let detail: Detail
    @EnvironmentObject var client: Client
    @State private var stopping = false
    private var task: Summary { detail.task }
    var body: some View {
        List {
            HStack {
                Text(task.status).bold()
                if detail.pendingCount > 0 { Text("排队 " + String(detail.pendingCount)) }
                Spacer()
                if task.allowedOps.contains("task.stop") {
                    Button("停止", role: .destructive) { stopping = true }.disabled(client.writing || client.uncertain)
                }
            }
            if let reason = task.readOnlyReason { Text(reason).foregroundStyle(.secondary).font(.callout) }
            if let changes = detail.changes {
                DisclosureGroup(changes.branch ?? "文件变更") {
                    if changes.files.isEmpty { Text("没有变更") }
                    ForEach(changes.files, id: \.path) { file in
                        Text(file.status + "  " + file.path).font(.caption.monospaced())
                    }
                    if changes.truncated { Text("仅显示部分文件") }
                }
            }
            if let before = detail.nextBefore {
                Button("加载更早的消息") { client.request("task.get", ["taskId":task.id, "before":before]) }
            }
            ForEach(Array(detail.messages.enumerated()), id: \.offset) { _, message in
                VStack(alignment: .leading, spacing: 6) {
                    Text(message.role == "user" ? "我" : task.agent).font(.caption.bold()).foregroundStyle(.secondary)
                    Text(message.text).textSelection(.enabled)
                    if message.truncated { Text("内容已截断，请在电脑上查看全文。").font(.footnote) }
                }.padding(.vertical, 4)
            }
            ForEach(detail.questions) { question in
                QuestionForm(question: question, task: task).id(question.id)
            }
        }.refreshable { client.refresh() }
        .safeAreaInset(edge: .bottom) {
            if task.allowedOps.contains("task.send") { Composer(scope: task.id, creating: false) }
        }
        .confirmationDialog("确认停止当前任务？", isPresented: $stopping, titleVisibility: .visible) {
            Button("停止任务", role: .destructive) { client.request("task.stop", ["taskId":task.id]) }
        }
    }
}

struct QuestionForm: View {
    let question: Question
    let task: Summary
    @EnvironmentObject var client: Client
    @State private var values = [String:String]()
    @State private var multi = [String:Set<String>]()
    var body: some View {
        Section(question.title) {
            Text(question.detail)
            ForEach(question.fields) { field in
                let key = field.key
                let title = field.title + (field.required ? " *" : "")
                if field.kind == "array" {
                    Text(title)
                    ForEach(field.choices ?? []) { choice in
                        Toggle(choice.title, isOn: Binding(get: { multi[key, default: []].contains(choice.value) }, set: {
                            if $0 { multi[key, default: []].insert(choice.value) } else { multi[key]?.remove(choice.value) }
                        }))
                    }
                } else if field.kind == "boolean" || field.choices != nil {
                    Picker(title, selection: Binding(get: { values[key] ?? "" }, set: { values[key] = $0 })) {
                        Text("请选择").tag("")
                        if field.kind == "boolean" { Text("是").tag("true"); Text("否").tag("false") }
                        ForEach(field.choices ?? []) { item in Text(item.title).tag(item.value) }
                    }
                } else {
                    Text(title).font(.caption)
                    TextField(field.format ?? field.kind, text: Binding(get: { values[key] ?? "" }, set: { values[key] = $0 }))
                }
                if let hint = field.hint { Text(hint).font(.caption) }
            }
            if task.allowedOps.contains("task.answer") {
                HStack {
                    Button("提交") { answer("accept") }
                    Spacer()
                    Button("拒绝") { answer("decline") }
                    Button("取消") { answer("cancel") }
                }.buttonStyle(.bordered)
            }
        }.disabled(!task.allowedOps.contains("task.answer") || client.writing || client.uncertain)
    }
    func answer(_ action: String) {
        var args: [String:Any] = ["taskId":task.id, "questionId":question.id, "action":action]
        if action == "accept" {
            var content = [String:Any]()
            for f in question.fields {
                let raw = values[f.key, default:""]
                if f.kind == "array" { content[f.key] = Array(multi[f.key,default:[]]); continue }
                if raw.isEmpty && !f.required { continue }
                switch f.kind {
                case "integer": content[f.key] = Int(raw)
                case "number": if let n = Double(raw), n.isFinite { content[f.key] = n }
                case "boolean": content[f.key] = Bool(raw)
                default: if !raw.isEmpty { content[f.key] = raw }
                }
                if content[f.key] == nil { client.notice = "请检查「" + f.title + "」"; return }
            }
            args["content"] = content
        }
        client.request("task.answer", args)
    }
}
