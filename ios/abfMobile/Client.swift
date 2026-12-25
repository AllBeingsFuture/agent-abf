import Foundation
import Combine

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor final class Client: ObservableObject {
    @Published var online = false
    @Published var status = "尚未配对"
    @Published var notice = ""
    @Published var code = ""
    @Published var paired = false
    @Published var projects = [Project]()
    @Published var tasks = [Summary]()
    @Published var next: Int?
    @Published var detail: Detail?
    @Published var drafts = [String:String]()
    @Published var draftPhotos = [String:[DraftPhoto]]()
    @Published var uploading = false
    @Published var uploadProgress = ""
    @Published var writing = false
    @Published var uncertain = false
    @Published var projectID: String?
    @Published var taskID: String?
    private var credential: Credential?
    private var invitation: Invitation?
    private var deviceName = ""
    @Published private(set) var provisional = false
    private var active = true
    private var attempt = 0
    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var crypto: Channel?
    private var retry, timeout, expiry, ping: Task<Void, Never>?
    private var revision = 0
    private struct Pending {
        let op: String
        let scope: String?
        let page: Int?
        let draft: String?
        let write: Bool
        let completion: ((Result<[String:Any], Error>) -> Void)?
    }
    private var pending = [String:Pending]()
    private var refreshAfterRead = false
    private var nextImageRequest: UInt64 = 0

    #if DEBUG && targetEnvironment(simulator)
    private var demo: Demo?
    #endif

    init() {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-abfDemo") {
            do {
                let source = try Demo()
                demo = source
                online = true; paired = true; status = "模拟数据 · 未连接电脑"
                projects = source.projects
            } catch { notice = "无法读取演示数据。" }
            return
        }
        #endif
        do {
            if DeviceStore.pending { try DeviceStore.clear() }
            credential = try DeviceStore.read()
            paired = credential != nil
            if paired { status = "电脑离线" }
        } catch { notice = "无法读取设备凭据，请解锁手机后重试。" }
    }

    func pair(_ invitation: Invitation, name: String) {
        do { try invitation.check() } catch { notice = "二维码已过期，请重新扫码。"; return }
        guard !paired else { return }
        shutdown()
        self.invitation = invitation
        deviceName = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(48))
        if deviceName.isEmpty { deviceName = "iPhone" }
        code = String(format: "%06d", Int.random(in: 0...999999))
        expiry = later(max(0, invitation.expiry.timeIntervalSinceNow)) { self.abortPair("配对超时，请重新扫码。") }
        connect()
    }

    func unpair() {
        #if DEBUG && targetEnvironment(simulator)
        if demo != nil { notice = "演示模式不使用真实设备凭据。"; return }
        #endif
        shutdown()
        expiry?.cancel()
        invitation = nil
        provisional = false
        code = ""
        credential = nil
        paired = false
        clearViews()
        drafts.removeAll()
        draftPhotos.removeAll()
        uncertain = false
        notice = ""
        status = "尚未配对"
        do { try DeviceStore.clear(); DeviceStore.pending = false }
        catch { notice = "无法清除钥匙串，请解锁后重试解绑。" }
    }
    private func abortPair(_ message: String) { unpair(); notice = message }

    func foreground(_ value: Bool) {
        #if DEBUG && targetEnvironment(simulator)
        if demo != nil { return }
        #endif
        active = value
        if !active {
            if invitation != nil || provisional { abortPair("配对中断，请重新扫码。") }
            else { shutdown() }
        } else if paired && socket == nil { connect() }
    }
    func reconnect() {
        #if DEBUG && targetEnvironment(simulator)
        if demo != nil { refresh(); return }
        #endif
        shutdown(); attempt = 0; connect()
    }

    private func later(_ seconds: Double, _ action: @escaping @MainActor () -> Void) -> Task<Void, Never> {
        Task {
            do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
            action()
        }
    }
    private func clearViews() {
        projects = []; tasks = []; detail = nil; next = nil
        taskID = nil; projectID = nil
    }
    private func shutdown() {
        retry?.cancel(); timeout?.cancel(); ping?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        session?.invalidateAndCancel()
        session = nil; socket = nil; crypto = nil; online = false
        if writing { uncertain = true }
        let cancelled = pending.values.compactMap(\.completion)
        pending.removeAll(); writing = false; refreshAfterRead = false
        for completion in cancelled { completion(.failure(WireError.offline)) }
    }

    private func lost(_ ws: URLSessionWebSocketTask, retryJoin: Bool = false) {
        guard socket === ws else { return }
        shutdown()
        if let invitation {
            guard retryJoin else { abortPair("配对已取消或认证失败，请重新扫码。"); return }
            guard invitation.expiry > Date() else { abortPair("配对超时，请重新扫码。"); return }
            status = "中转连接失败，正在重试…"
        } else {
            guard active, credential != nil else { return }
            status = provisional ? "等待 Mac 重新连接…" : "电脑离线 · 等待重连"
        }
        let delay = min(paired ? 30.0 : 5.0, pow(2.0, Double(min(attempt, 6))) * Double.random(in: 0.6...1.2))
        attempt += 1
        retry = later(delay) { self.connect() }
    }

    private func connect() {
        guard active, socket == nil, let auth = invitation?.auth ?? credential else { return }
        guard let url = try? auth.endpoint() else { unpair(); notice = "无效的中转配置。"; return }
        status = "正在连接中转…"
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        self.session = session
        let ws = session.webSocketTask(with: url)
        socket = ws
        ws.maximumMessageSize = 262144
        timeout = later(20) { self.lost(ws, retryJoin: true) }
        ws.resume()
        Task {
            var joining = true
            do {
                try await send(["v":1, "type":"join", "room":auth.room], ws)
                let ready = try await receive(ws)
                joining = false
                guard ready.type == "ready" else { throw WireError.offline }
                timeout?.cancel()
                timeout = later(15) { self.lost(ws) }
                status = "中转已连接 · 正在认证"
                let peer = try await receive(ws)
                guard peer.type == "peer", peer.online == true else { throw WireError.offline }
                let hello = try await receive(ws)
                guard hello.type == "data", let h = hello.payload else { throw WireError.invalid }
                let p = Data.random32()
                crypto = try Channel(auth, h: Data(encoded: h, count: 32), p: p)
                try await send(["v":1, "type":"data", "payload":p.encoded], ws)
                try await send(try seal(["type":"confirm"]), ws)
                let confirmation = try await read(ws)
                guard let confirm = try JSONSerialization.jsonObject(with: confirmation) as? [String:String],
                      confirm == ["type":"confirm"] else { throw WireError.invalid }
                timeout?.cancel()
                if let invitation {
                    try invitation.check()
                    status = "请在 Mac 上核对并允许配对"
                    try await send(try seal(["type":"pair.request","code":code,"deviceName":deviceName]), ws)
                    let raw = try await read(ws)
                    guard let grant = try JSONSerialization.jsonObject(with: raw) as? [String:String],
                          grant.count == 3, grant["type"] == "pair.grant",
                          let room = grant["room"], let secret = grant["secret"] else { throw WireError.invalid }
                    try invitation.check()
                    let device = Credential(url: auth.url, room: room, secret: secret)
                    _ = try device.endpoint()
                    DeviceStore.pending = true
                    try DeviceStore.save(device)
                    try await send(try seal(["type":"pair.saved"]), ws)
                    guard socket === ws else { return }
                    provisional = true; credential = device; self.invitation = nil
                    status = "正在验证设备…"
                    // Let the Mac close the invitation room after processing pair.saved.
                    timeout = later(5) { self.lost(ws) }
                    _ = try? await ws.receive()
                    guard socket === ws else { return }
                    shutdown()
                    retry = later(0.4) { self.connect() }
                    return
                }
                expiry?.cancel()
                DeviceStore.pending = false
                provisional = false; code = ""; paired = true
                status = "手机已认证"; online = true; attempt = 0; revision = 0
                projects = []; tasks = []; detail = nil; next = nil
                heartbeat(ws)
                request("projects.list")
                while socket === ws { try handle(try await read(ws)) }
            } catch {
                let domain = (error as NSError).domain
                lost(ws, retryJoin: joining && (domain == NSURLErrorDomain || domain == NSPOSIXErrorDomain))
            }
        }
    }

    private func heartbeat(_ ws: URLSessionWebSocketTask) {
        ping = later(20) {
            guard self.socket === ws else { return }
            self.timeout = self.later(15) { self.lost(ws) }
            ws.sendPing { error in
                Task { @MainActor in
                    guard self.socket === ws else { return }
                    self.timeout?.cancel()
                    if error != nil { self.lost(ws) } else { self.heartbeat(ws) }
                }
            }
        }
    }
    private func receive(_ ws: URLSessionWebSocketTask) async throws -> Envelope {
        let message = try await ws.receive()
        guard socket === ws, case .string(let text) = message else { throw WireError.invalid }
        let frame = try JSONDecoder().decode(Envelope.self, from: Data(text.utf8))
        guard frame.v == 1 else { throw WireError.invalid }
        return frame
    }
    private func read(_ ws: URLSessionWebSocketTask) async throws -> Data {
        let frame = try await receive(ws)
        guard frame.type == "data", let payload = frame.payload, let plain = try crypto?.open(payload)
        else { throw WireError.invalid }
        return plain
    }
    private func seal(_ obj: [String:Any]) throws -> [String:Any] {
        guard let payload = try crypto?.seal(JSONSerialization.data(withJSONObject: obj, options: .sortedKeys))
        else { throw WireError.invalid }
        return ["v":1, "type":"data", "payload":payload]
    }
    private func packet(_ obj: [String:Any]) throws -> URLSessionWebSocketTask.Message {
        .string(String(decoding: try JSONSerialization.data(withJSONObject: obj), as: UTF8.self))
    }
    private func send(_ obj: [String:Any], _ ws: URLSessionWebSocketTask) async throws {
        guard socket === ws else { throw WireError.offline }
        try await ws.send(packet(obj))
    }

    func selectProject(_ id: String?) {
        projectID = id; tasks = []; next = nil
        selectTask(nil)
        if let id { request("tasks.list", ["projectId":id]) }
    }
    func selectTask(_ id: String?) {
        taskID = id; detail = nil
        if let id { request("task.get", ["taskId":id]) }
        else if let projectID { request("tasks.list", ["projectId":projectID]) }
    }
    func refresh() {
        if let id = taskID { request("task.get", ["taskId":id]) }
        else if let id = projectID { request("tasks.list", ["projectId":id]) }
    }

    func sendDraft(scope: String, creating: Bool) {
        guard online, !writing, !uploading, !uncertain else { return }
        let key = (creating ? "project:" : "task:") + scope
        let photos = draftPhotos[key] ?? []
        let text = drafts[key] ?? ""
        guard !photos.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if photos.isEmpty {
            request(creating ? "task.create" : "task.send",
                    [creating ? "projectId" : "taskId":scope, "text":text], draft:key)
            return
        }
        uploading = true
        Task {
            defer { uploading = false; uploadProgress = "" }
            do {
                for (index, photo) in photos.enumerated() {
                    var offset = 0
                    while offset < photo.data.count {
                        try Task.checkCancellation()
                        let end = min(offset + 64 * 1024, photo.data.count)
                        uploadProgress = "正在上传图片 \(index + 1)/\(photos.count) · \(offset * 100 / photo.data.count)%"
                        let result = try await call("image.upload", [creating ? "projectId" : "taskId":scope,
                            "uploadId":photo.id, "total":photo.data.count, "offset":offset,
                            "data":photo.data.subdata(in: offset..<end).base64EncodedString(), "preview":photo.preview])
                        guard let next = result["nextOffset"] as? Int, next >= end, next <= photo.data.count else { throw WireError.invalid }
                        offset = next
                    }
                }
                uploadProgress = "正在发送…"
                _ = try await call(creating ? "task.create" : "task.send",
                    [creating ? "projectId" : "taskId":scope, "text":text, "imageIds":photos.map(\.id)], draft:key)
            } catch {
                notice = online ? "图片发送未完成，草稿已保留。\(error.localizedDescription)" : "连接已断开，图片和草稿已保留。"
            }
        }
    }

    func loadImage(taskID: String, imageID: String) async throws -> Data {
        var result = Data()
        while true {
            try Task.checkCancellation()
            let value = try await call("image.get", ["taskId":taskID, "imageId":imageID, "offset":result.count])
            guard value["offset"] as? Int == result.count, let total = value["total"] as? Int,
                  total > 0, total <= 9_000_000, let encoded = value["data"] as? String,
                  let chunk = Data(base64Encoded: encoded), !chunk.isEmpty, result.count + chunk.count <= total else {
                throw WireError.invalid
            }
            result.append(chunk)
            if result.count == total { return result }
            guard value["nextOffset"] as? Int == result.count else { throw WireError.invalid }
        }
    }

    private func call(_ op: String, _ args: [String:Any], draft: String? = nil) async throws -> [String:Any] {
        // The relay counts both directions in its 100 frames/s room budget.
        // Share one pace across uploads and downloads, leaving room for events.
        if op == "image.upload" || op == "image.get" {
            guard let ws = socket else { throw WireError.offline }
            while true {
                try Task.checkCancellation()
                guard ws === socket else { throw WireError.offline }
                let now = DispatchTime.now().uptimeNanoseconds
                if now >= nextImageRequest {
                    nextImageRequest = now + 34_000_000
                    break
                }
                try await Task.sleep(nanoseconds: nextImageRequest - now)
            }
        }
        return try await withCheckedThrowingContinuation { continuation in
            request(op, args, draft:draft) { continuation.resume(with: $0) }
        }
    }

    func request(_ op: String, _ args: [String:Any] = [:], draft: String? = nil,
                 completion: ((Result<[String:Any], Error>) -> Void)? = nil) {
        #if DEBUG && targetEnvironment(simulator)
        if let demo {
            if completion != nil { completion?(.failure(WireError.offline)) }
            else { demo.request(self, op, args, draft: draft) }
            return
        }
        #endif
        guard online, let ws = socket else { completion?(.failure(WireError.offline)); return }
        let write = !["projects.list", "tasks.list", "task.get", "image.upload", "image.get"].contains(op)
        if write && (writing || uncertain) { completion?(.failure(WireError.invalid)); return }
        let scope = (args["taskId"] ?? args["projectId"]) as? String
        if completion == nil && !write && pending.values.contains(where: { $0.op == op && $0.scope == scope }) {
            refreshAfterRead = true
            return
        }
        let page = (args["cursor"] ?? args["before"]) as? Int
        let id = UUID().uuidString.lowercased()
        do {
            let frame = try packet(seal(["type":"request", "id":id, "op":op, "args":args]))
            pending[id] = Pending(op: op, scope: scope, page: page, draft: draft, write: write, completion: completion)
            if write { writing = true; notice = "" }
            ws.send(frame) { error in
                if error != nil { Task { @MainActor in self.lost(ws) } }
            }
            _ = later(30) { if self.pending[id] != nil { self.lost(ws) } }
        } catch { notice = "内容过长或格式错误，请检查输入。"; completion?(.failure(error)) }
    }

    private func handle(_ raw: Data) throws {
        let decoder = JSONDecoder()
        let response = try decoder.decode(Response.self, from: raw)
        if response.type == "event", let rev = response.revision {
            if response.name == "projects.changed" || rev != revision + 1 {
                if writing { uncertain = true; writing = false }
                let cancelled = pending.values.compactMap(\.completion)
                pending.removeAll()
                for completion in cancelled { completion(.failure(WireError.offline)) }
                clearViews()
                request("projects.list")
            } else if let value = response.detail, value.task.id == taskID {
                let phaseChanged = detail?.task.phase != value.task.phase
                detail = value.merging(detail, live: true)
                // Refresh file changes once at a phase transition, not on every chunk.
                if phaseChanged { request("task.get", ["taskId":value.task.id]) }
            } else if (taskID.map { response.taskIds?.contains($0) != false } ?? true) || response.taskIds?.isEmpty == true {
                refresh()
            }
            revision = rev
            return
        }
        guard response.type == "result", let id = response.id, let sent = pending.removeValue(forKey: id) else { return }
        if sent.write { writing = false }
        defer {
            if refreshAfterRead && !pending.values.contains(where: { !$0.write }) {
                refreshAfterRead = false; refresh()
            }
        }
        guard response.ok == true, let obj = try JSONSerialization.jsonObject(with: raw) as? [String:Any],
              let data = obj["data"] as? [String:Any] else {
            notice = response.error?.message ?? "操作未完成。"
            sent.completion?(.failure(NSError(domain: "abf.mobile", code: 1, userInfo: [NSLocalizedDescriptionKey:notice])))
            if response.error?.code == "not_found" { clearViews(); request("projects.list") }
            else if sent.write { refresh() }
            return
        }
        defer { sent.completion?(.success(data)) }
        let bytes = try JSONSerialization.data(withJSONObject: data)
        switch sent.op {
        case "image.upload", "image.get": break
        case "projects.list":
            projects = try decoder.decode(Projects.self, from: bytes).projects
            if let projectID, !projects.contains(where: { $0.id == projectID }) { selectProject(nil) }
            refresh()
        case "tasks.list":
            guard projectID == sent.scope else { return }
            let value = try decoder.decode(Tasks.self, from: bytes)
            let previous = sent.page == nil ? [] : tasks
            let existing = Set(previous.map(\.id))
            tasks = previous + value.tasks.filter { !existing.contains($0.id) }
            next = value.nextCursor
        case "task.get":
            guard taskID == sent.scope else { return }
            let value = try decoder.decode(Detail.self, from: bytes)
            detail = value.merging(detail, olderPage: sent.page != nil)
        default:
            if let draft = sent.draft { drafts.removeValue(forKey: draft); draftPhotos.removeValue(forKey: draft) }
            if sent.op == "task.create", projectID == sent.scope, let created = data["taskId"] as? String { selectTask(created) }
            refresh()
        }
    }
}
