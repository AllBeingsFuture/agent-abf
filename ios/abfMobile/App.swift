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
                    Text(client.online && client.taskID != nil ? "已连接电脑" : client.status)
                    Spacer()
                    if client.paired {
                        Menu {
                            Button("重新连接") { client.reconnect() }
                            Button("解除配对", role: .destructive) { remove = true }
                        } label: { Image(systemName: "ellipsis.circle").font(.title3) }
                    }
                }.font(.caption).foregroundStyle(.secondary).padding(.horizontal).padding(.vertical, 6)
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
    @State private var picking = false
    @State private var preparing = false
    @State private var selectedPhoto: SelectedPhoto?
    private var key: String { (creating ? "project:" : "task:") + scope }
    private var photos: [DraftPhoto] { client.draftPhotos[key] ?? [] }
    private var busy: Bool { client.writing || client.uploading || preparing }
    var body: some View {
        let draft = Binding(get: { client.drafts[key] ?? "" }, set: { client.drafts[key] = $0 })
        let text = draft.wrappedValue
        let placeholder = creating ? "新建任务…" : "发送消息…"
        VStack(alignment: .leading, spacing: 8) {
            if !photos.isEmpty {
                ScrollView(.horizontal, showsIndicators:false) {
                    HStack(spacing:10) {
                        ForEach(photos) { photo in
                            Button { selectedPhoto = SelectedPhoto(id:photo.id, data:photo.data) } label: {
                                if let data = photoPreview(photo.preview), let image = UIImage(data:data) {
                                    Image(uiImage:image).resizable().scaledToFill().frame(width:64, height:64)
                                        .clipped().clipShape(RoundedRectangle(cornerRadius:10))
                                }
                            }.buttonStyle(.plain).accessibilityLabel("预览待发送图片")
                            .overlay(alignment:.topTrailing) {
                                Button { client.draftPhotos[key]?.removeAll { $0.id == photo.id } } label: {
                                    Image(systemName:"xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.65)).font(.title3)
                                }.buttonStyle(.plain).disabled(busy).accessibilityLabel("移除图片")
                            }
                        }
                    }
                }
            }
            if preparing || client.uploading {
                HStack(spacing:8) {
                    ProgressView().controlSize(.small)
                    Text(preparing ? "正在处理图片…" : client.uploadProgress).font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack(alignment: .bottom, spacing: 10) {
                Button { picking = true } label: {
                    Image(systemName:"photo.badge.plus").font(.system(size:21)).frame(width:32, height:40)
                }.buttonStyle(.plain).accessibilityLabel("添加图片")
                    .disabled(busy || photos.count >= 4 || client.uncertain)
                Group {
                    if #available(iOS 16, *) {
                        TextField(placeholder, text: draft, axis: .vertical)
                            .lineLimit(1...5).padding(.horizontal, 14).padding(.vertical, 10)
                    } else {
                        ZStack(alignment: .topLeading) {
                            Text(text.isEmpty ? " " : text).lineLimit(5).foregroundColor(.clear)
                                .padding(.horizontal, 5).padding(.vertical, 8)
                                .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                                .overlay(TextEditor(text: draft))
                            if text.isEmpty {
                                Text(placeholder).foregroundColor(Color(uiColor: .placeholderText))
                                    .padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false)
                            }
                        }.padding(.horizontal, 9)
                    }
                }
                .font(.body)
                .background(Color(uiColor: .secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 22))
                .accessibilityLabel(placeholder)
                .disabled(busy)
                Button {
                    client.sendDraft(scope:scope, creating:creating)
                } label: {
                    Image(systemName: busy ? "ellipsis" : "arrow.up")
                        .font(.system(size: 19, weight: .semibold)).frame(width: 40, height: 40)
                }
                .buttonStyle(.plain).foregroundStyle(.white)
                .background(canSend(text) ? Color.accentColor : Color(uiColor: .systemGray3))
                .clipShape(Circle()).accessibilityLabel(creating ? "创建任务" : "发送")
                .disabled(!canSend(text))
            }
        }.padding(.horizontal, 16).padding(.vertical, 10).background(.bar)
        .sheet(isPresented:$picking) {
            PhotoPicker(limit:max(1, 4 - photos.count), started:{ preparing = true }) { result in
                picking = false; preparing = false
                switch result {
                case .success(let added): client.draftPhotos[key] = Array((photos + added).prefix(4))
                case .failure(let error): client.notice = error.localizedDescription
                }
            }
        }
        .sheet(item:$selectedPhoto) { PhotoViewer(photo:$0) }
    }

    private func canSend(_ text: String) -> Bool {
        client.online && !busy && !client.uncertain &&
        (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !photos.isEmpty) && text.unicodeScalars.count <= 12000
    }
}

private struct ConversationBottom: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

struct Conversation: View {
    let detail: Detail
    @EnvironmentObject var client: Client
    @State private var stopping = false
    @State private var showingChanges = false
    @State private var following = true
    @State private var nearBottom = true
    private var task: Summary { detail.task }
    private var running: Bool { task.phase == "running" || task.phase == "queued" }
    private var rows: [(id: Int, message: Message)] {
        detail.messages.enumerated().map { (id: $0.element.index ?? $0.offset, message: $0.element) }
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if running { ProgressView().controlSize(.small) }
                Text(task.status).font(.caption.weight(.medium))
                if detail.pendingCount > 0 { Text("排队 \(detail.pendingCount)").font(.caption) }
                Spacer()
                if detail.changes != nil {
                    Button {
                        showingChanges = true
                        client.request("task.get", ["taskId":task.id])
                    } label: {
                        Label("变更", systemImage: "doc.text.magnifyingglass").font(.caption)
                    }
                }
                if task.allowedOps.contains("task.stop") {
                    Button("停止", role: .destructive) { stopping = true }
                        .font(.caption).disabled(client.writing || client.uploading || client.uncertain)
                }
            }.foregroundStyle(.secondary).padding(.horizontal, 18).padding(.vertical, 8)
            if let reason = task.readOnlyReason {
                Text(reason).foregroundStyle(.secondary).font(.footnote).padding(.horizontal).padding(.bottom, 8)
            }
            GeometryReader { viewport in
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 22) {
                            if let before = detail.nextBefore {
                                Button("加载更早的消息") {
                                    following = false
                                    client.request("task.get", ["taskId":task.id, "before":before])
                                }.font(.footnote).frame(maxWidth: .infinity)
                            }
                            ForEach(rows, id: \.id) { row in
                                if row.message.role == "tool" {
                                    ToolMessage(message: row.message).id(row.id)
                                } else {
                                    ChatMessage(message: row.message, agent: task.agent, taskID:task.id,
                                                live: task.phase == "running" && row.id == rows.last?.id).id(row.id)
                                }
                            }
                            ForEach(detail.questions) { question in
                                QuestionForm(question: question, task: task).id(question.id)
                                    .padding().background(Color(uiColor: .secondarySystemBackground))
                                    .clipShape(RoundedRectangle(cornerRadius: 16))
                            }
                            if running && detail.messages.last?.role != "agent" {
                                HStack(spacing: 8) {
                                    ProgressView().controlSize(.small)
                                    Text(detail.messages.last?.role == "tool" ? "正在执行…" : "正在回复…")
                                        .font(.caption).foregroundStyle(.secondary)
                                }.accessibilityElement(children: .combine)
                            }
                            Color.clear.frame(height: 1).id("conversation-bottom")
                                .background(GeometryReader { marker in
                                    Color.clear.preference(key: ConversationBottom.self,
                                        value: marker.frame(in: .named("conversation-scroll")).maxY)
                                })
                        }.padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 12)
                    }
                    .coordinateSpace(name: "conversation-scroll")
                    .simultaneousGesture(DragGesture().onChanged { _ in following = false }
                        .onEnded { _ in following = nearBottom })
                    .onPreferenceChange(ConversationBottom.self) { bottom in
                        nearBottom = bottom <= viewport.size.height + 40
                        if following { proxy.scrollTo("conversation-bottom", anchor: .bottom) }
                        else if nearBottom { following = true }
                    }
                    .onAppear { proxy.scrollTo("conversation-bottom", anchor: .bottom) }
                    .onChange(of: detail.messages) { _ in
                        if following { proxy.scrollTo("conversation-bottom", anchor: .bottom) }
                    }
                    .onChange(of: viewport.size.height) { _ in
                        if following { proxy.scrollTo("conversation-bottom", anchor: .bottom) }
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if !following && !nearBottom {
                            Button {
                                following = true
                                withAnimation { proxy.scrollTo("conversation-bottom", anchor: .bottom) }
                            } label: {
                                Label("最新消息", systemImage: "arrow.down").font(.caption.weight(.medium))
                                    .padding(10).background(.regularMaterial, in: Capsule())
                            }.padding(12)
                        }
                    }
                }
            }
        }
        .background(Color(uiColor: .systemBackground))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if task.allowedOps.contains("task.send") { Composer(scope: task.id, creating: false) }
        }
        .sheet(isPresented: $showingChanges) {
            navigationContainer {
                List {
                    if let changes = detail.changes {
                        if let branch = changes.branch { Section("分支") { Text(branch).font(.callout.monospaced()) } }
                        Section("文件变更") {
                            if changes.files.isEmpty { Text("没有变更").foregroundStyle(.secondary) }
                            ForEach(changes.files, id: \.path) { file in
                                Text(file.status + "  " + file.path).font(.caption.monospaced())
                            }
                            if changes.truncated { Text("仅显示部分文件").font(.footnote) }
                        }
                    }
                }.navigationTitle("文件变更").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("完成") { showingChanges = false } }
            }
        }
        .confirmationDialog("确认停止当前任务？", isPresented: $stopping, titleVisibility: .visible) {
            Button("停止任务", role: .destructive) { client.request("task.stop", ["taskId":task.id]) }
        }
    }
}

private struct ChatMessage: View {
    let message: Message
    let agent: String
    let taskID: String
    let live: Bool
    private var isUser: Bool { message.role == "user" }
    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            if isUser { Spacer(minLength: 42) }
            VStack(alignment: .leading, spacing: 6) {
                if !isUser { Text(agent).font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
                if let images = message.images, !images.isEmpty { MessagePhotos(images:images, taskID:taskID) }
                if isUser {
                    Text(message.text).font(.body).lineSpacing(4).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    StreamingReply(text: message.text, live: live)
                }
                if message.truncated {
                    Text("内容已截断，请在电脑上查看全文。").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(isUser ? 12 : 0)
            .background(isUser ? Color(uiColor: .secondarySystemBackground) : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: 18))
            if !isUser { Spacer(minLength: 0) }
        }.frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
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
        }.disabled(!task.allowedOps.contains("task.answer") || client.writing || client.uploading || client.uncertain)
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
