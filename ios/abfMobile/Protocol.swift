import Foundation
import CryptoKit

enum WireError: Error { case invalid, expired, offline, unauthorized, timeout, storage }
extension Data {
    var encoded: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    init(encoded text: String, count: Int? = nil) throws {
        var base = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base += String(repeating: "=", count: (4 - base.utf8.count % 4) % 4)
        guard !text.isEmpty, let value = Data(base64Encoded: base), value.encoded == text,
              count == nil || count == value.count else { throw WireError.invalid }
        self = value
    }
    static func random32() -> Data {
        SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    }
}

struct Credential: Codable {
    let url: String
    let room: String
    let secret: String

    func endpoint() throws -> URL {
        _ = try Data(encoded: room, count: 16)
        _ = try Data(encoded: secret, count: 32)
        guard let parts = URLComponents(string: url), let host = parts.host, !host.isEmpty,
              host.lowercased() != "relay.example.com", parts.user == nil, parts.password == nil,
              parts.percentEncodedPath == "/v1/relay", parts.query == nil, parts.fragment == nil,
              !url.contains("\\"), let endpoint = parts.url, endpoint.absoluteString == url else { throw WireError.invalid }
        #if DEBUG
        if parts.scheme == "ws", ["localhost", "127.0.0.1", "[::1]"].contains(host) { return endpoint }
        #endif
        guard parts.scheme == "wss" else { throw WireError.invalid }
        return endpoint
    }
}

struct Invitation: Decodable {
    let v: Int
    let room: String
    let secret: String
    let url: String
    let expiresAt: Int64
    var auth: Credential { Credential(url: url, room: room, secret: secret) }
    var expiry: Date { Date(timeIntervalSince1970: Double(expiresAt) / 1000) }
    func check() throws {
        guard v == 1 else { throw WireError.invalid }
        _ = try auth.endpoint()
        guard expiry.timeIntervalSinceNow > 0, expiry.timeIntervalSinceNow <= 125 else { throw WireError.expired }
    }
    static func scan(_ text: String) throws -> Self {
        let data = Data(text.utf8)
        guard data.count <= 4096, let json = try JSONSerialization.jsonObject(with: data) as? [String:Any],
              json.count == 5 else { throw WireError.invalid }
        let code = try JSONDecoder().decode(Self.self, from: data)
        try code.check()
        return code
    }
}

private func sequence(_ n: UInt64) -> Data {
    withUnsafeBytes(of: n.bigEndian) { Data($0) }
}
struct Channel {
    private let inbound: SymmetricKey
    private let outbound: SymmetricKey
    private let room: Data
    private var sent: UInt64 = 0
    private var received: UInt64 = 0
    private static let maximum = 180 * 1024

    init(_ auth: Credential, h: Data, p: Data, mac: Bool = false) throws {
        guard h.count == 32, p.count == 32 else { throw WireError.invalid }
        room = try Data(encoded: auth.room, count: 16)
        let master = SymmetricKey(data: try Data(encoded: auth.secret, count: 32))
        func key(_ direction: String) -> SymmetricKey {
            HKDF<SHA256>.deriveKey(inputKeyMaterial: master, salt: h + p,
                info: Data(("abf/mobile/v1/" + direction).utf8), outputByteCount: 32)
        }
        inbound = key(mac ? "ios-to-mac" : "mac-to-ios")
        outbound = key(mac ? "mac-to-ios" : "ios-to-mac")
    }
    mutating func seal(_ plaintext: Data) throws -> String {
        guard sent < UInt64.max, plaintext.count <= Self.maximum else { throw WireError.invalid }
        let seq = sequence(sent + 1)
        let nonce = try AES.GCM.Nonce(data: Data(count: 4) + seq)
        let box = try AES.GCM.seal(plaintext, using: outbound, nonce: nonce, authenticating: room + seq)
        sent += 1
        return (seq + box.ciphertext + box.tag).encoded
    }
    mutating func open(_ payload: String) throws -> Data {
        let frame = try Data(encoded: payload)
        guard frame.count > 24, frame.count <= Self.maximum + 24, received < UInt64.max,
              frame.prefix(8) == sequence(received + 1) else { throw WireError.invalid }
        let seq = frame.prefix(8)
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: Data(count: 4) + seq),
            ciphertext: frame.dropFirst(8).dropLast(16), tag: frame.suffix(16))
        let plain = try AES.GCM.open(box, using: inbound, authenticating: room + seq)
        received += 1
        return plain
    }
}

struct Envelope: Decodable {
    let v: Int
    let type: String
    let online: Bool?
    let code: String?
    let payload: String?
}
struct Project: Decodable, Identifiable {
    let id, name, access: String
    let canCreate: Bool
}
struct Summary: Decodable, Identifiable {
    let id, projectId, title, phase, agent: String
    let seq, updated: Int
    let allowedOps: [String]
    let readOnlyReason, branch: String?
    var status: String {
        ["running":"执行中", "waiting":"等待回答", "queued":"排队中", "review":"待查看", "ready":"就绪",
         "paused":"已停止", "failed":"失败", "plan":"规划中", "team":"协作中", "done":"已完成"][phase] ?? phase
    }
}
struct DraftPhoto: Identifiable {
    var id = UUID().uuidString.lowercased()
    let data: Data
    let preview: String
}
struct MessageImage: Decodable, Identifiable, Equatable {
    let id: String
    let preview: String?
}
struct Message: Decodable, Equatable {
    struct ToolEdit: Decodable, Equatable {
        struct Stats: Decodable, Equatable { let added, removed: Int }
        let path: String
        let stats: Stats?
    }
    let role, text: String
    let truncated: Bool
    var index: Int? = nil
    var images: [MessageImage]? = nil
    var toolKind: String? = nil
    var output: String? = nil
    var outputTruncated: Bool? = nil
    var toolEdits: [ToolEdit]? = nil
    var toolEditsTruncated: Bool? = nil

    var toolStatus: String? {
        ["完成", "失败", "准备中", "执行中"].first { text.hasSuffix(" · " + $0) }
    }
    var toolTitle: String {
        guard let status = toolStatus else { return text }
        return String(text.dropLast(status.count + 3))
    }
    var isCommand: Bool {
        if let toolKind { return toolKind == "execute" }
        return toolTitle.range(of: #"^(rg|git|ls|sed|cat|curl|npm|node|python3?|find|head|tail|pwd|cd|echo|printf|bash|zsh|sh|grep|mkdir|diff)\b"#,
                               options: .regularExpression) != nil
    }
}
struct Field: Decodable, Identifiable {
    struct Choice: Decodable, Identifiable {
        let value, title: String
        let hint: String?
        var id: String { value }
    }
    let key, title, kind: String
    let hint, format: String?
    let required: Bool
    let min, max: Double?
    let choices: [Choice]?
    var id: String { key }
}
struct Question: Decodable, Identifiable { let id, title, detail: String; let fields: [Field] }
struct Changes: Decodable {
    struct File: Decodable { let path, status: String }
    let branch: String?
    let files: [File]
    let truncated: Bool
}
struct Detail: Decodable {
    let task: Summary
    var messages: [Message]
    let questions: [Question]
    var changes: Changes?
    let pendingCount: Int
    var nextBefore: Int?
    var messageStart: Int? = nil
    var messageCount: Int? = nil

    func merging(_ previous: Detail?, olderPage: Bool = false, live: Bool = false) -> Detail {
        guard let previous, previous.task.id == task.id else { return self }
        if olderPage {
            var result = previous
            let existing = Set(previous.messages.compactMap(\.index))
            let additions = messages.filter { $0.index.map { !existing.contains($0) } ?? true }
            result.messages = additions + previous.messages
            // A missed live window can leave a hole *between* two loaded pages.
            if let first = previous.messages.first?.index, let last = additions.last?.index, last > first {
                result.messages.sort { ($0.index ?? -1) < ($1.index ?? -1) }
            }
            result.nextBefore = nextBefore
            return result
        }
        var result = self
        if live { result.changes = previous.changes }
        if let start = messageStart, let count = messageCount {
            let prefix = previous.messages.filter { message in
                guard let index = message.index else { return false }
                return index < start && index < count
            }
            result.messages = prefix + messages
            // Reuse the older cursor only if the incoming window touches the
            // previous one. Indices can skip system messages, so use the count.
            if !prefix.isEmpty, let oldCount = previous.messageCount, start <= oldCount {
                result.nextBefore = previous.nextBefore
            }
        }
        return result
    }
}
struct Projects: Decodable { let projects: [Project] }
struct Tasks: Decodable { let tasks: [Summary]; let nextCursor: Int? }
struct Failure: Decodable { let code, message: String }
struct Response: Decodable {
    let type: String
    let id: String?
    let ok: Bool?
    let error: Failure?
    let name: String?
    let revision: Int?
    let taskIds: [String]?
    let detail: Detail?
}
