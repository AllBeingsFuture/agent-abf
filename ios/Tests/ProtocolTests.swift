import Foundation
import XCTest
@testable import MobileWire

final class ProtocolTests: XCTestCase {
    func testSkippedLivePageRemainsReachableInOrder() {
        let task = Summary(id: "t", projectId: "p", title: "Chat", phase: "running", agent: "codex",
                           seq: 1, updated: 0, allowedOps: [], readOnlyReason: nil, branch: nil)
        func page(_ range: Range<Int>) -> Detail {
            Detail(task: task, messages: range.map { Message(role: "tool", text: "step", truncated: false, index: $0) },
                   questions: [], changes: nil, pendingCount: 0, nextBefore: range.lowerBound == 0 ? nil : range.lowerBound,
                   messageStart: range.lowerBound, messageCount: range.upperBound)
        }
        let live = page(7..<37).merging(page(0..<5), live: true)
        XCTAssertEqual(live.nextBefore, 7)
        let refreshed = page(8..<38).merging(live, live: true)
        XCTAssertEqual(refreshed.nextBefore, 7)
        let filled = page(0..<7).merging(refreshed, olderPage: true)
        XCTAssertEqual(filled.messages.compactMap(\.index), Array(0..<38))
        XCTAssertNil(filled.nextBefore)
    }

    func testToolDetailsDecodeAlongsideOlderMessages() throws {
        let raw = #"{"role":"tool","text":"printf 'a · b' · 失败","truncated":false,"index":3,"toolKind":"execute","output":"error\nexit 1","outputTruncated":false}"#
        let tool = try JSONDecoder().decode(Message.self, from: Data(raw.utf8))
        XCTAssertEqual(tool.toolTitle, "printf 'a · b'")
        XCTAssertEqual(tool.toolStatus, "失败")
        XCTAssertEqual(tool.output, "error\nexit 1")
        XCTAssertTrue(tool.isCommand)
        let old = try JSONDecoder().decode(Message.self, from: Data(#"{"role":"agent","text":"Hello","truncated":false}"#.utf8))
        XCTAssertNil(old.output)
        XCTAssertNil(old.toolStatus)
        XCTAssertFalse(old.isCommand)
    }

    func testLiveConversationKeepsHistoryAndReplacesPartialText() throws {
        let task = Summary(id: "t", projectId: "p", title: "Chat", phase: "running", agent: "codex",
                           seq: 1, updated: 0, allowedOps: [], readOnlyReason: nil, branch: nil)
        let history = Detail(task: task, messages: [
            Message(role: "user", text: "Earlier", truncated: false, index: 0),
            Message(role: "agent", text: "Part A", truncated: false, index: 2)
        ], questions: [], changes: Changes(branch: "main", files: [], truncated: false),
           pendingCount: 0, nextBefore: nil, messageStart: 0, messageCount: 3)
        let live = Detail(task: task, messages: [
            Message(role: "agent", text: "Part B", truncated: false, index: 2)
        ], questions: [], changes: nil, pendingCount: 0, nextBefore: 2, messageStart: 2, messageCount: 3)
        let merged = live.merging(history, live: true)
        XCTAssertEqual(merged.messages.map(\.text), ["Earlier", "Part B"])
        XCTAssertEqual(merged.changes?.branch, "main")
        XCTAssertNil(merged.nextBefore)
        XCTAssertEqual(history.merging(merged, olderPage: true).messages.map(\.text), ["Earlier", "Part B"])
        var rewound = live
        rewound.messages = [Message(role: "user", text: "Replacement", truncated: false, index: 0)]
        rewound.messageStart = 0; rewound.messageCount = 1
        XCTAssertEqual(rewound.merging(merged, live: true).messages.map(\.text), ["Replacement"])
    }

    func fixture(_ name: String) throws -> Data {
        var path = URL(fileURLWithPath: #filePath)
        for _ in 0..<3 { path.deleteLastPathComponent() }
        return try Data(contentsOf: path.appendingPathComponent("protocol/mobile/v1/" + name + ".json"))
    }

    func testVectors() throws {
        struct Vector: Decodable {
            struct Direction: Decodable {
                struct Frame: Decodable { let plain, payload: String }
                let name: String
                let frames: [Frame]
            }
            let room, secret, H, P: String
            let directions: [Direction]
        }
        let v = try JSONDecoder().decode(Vector.self, from: fixture("vectors"))
        let auth = Credential(url: "", room: v.room, secret: v.secret)
        for direction in v.directions {
            let mac = direction.name == "mac-to-ios"
            let h = try Data(encoded: v.H), p = try Data(encoded: v.P)
            var sender = try Channel(auth, h: h, p: p, mac: mac)
            var receiver = try Channel(auth, h: h, p: p, mac: !mac)
            var stale = try Channel(auth, h: .random32(), p: p, mac: !mac)
            XCTAssertThrowsError(try receiver.open(direction.frames[1].payload))
            XCTAssertThrowsError(try stale.open(direction.frames[0].payload))
            for frame in direction.frames {
                let bytes = Data(frame.plain.utf8)
                XCTAssertEqual(try sender.seal(bytes), frame.payload)
                var changed = try Data(encoded: frame.payload)
                changed[8] ^= 1
                XCTAssertThrowsError(try receiver.open(changed.encoded))
                XCTAssertEqual(try receiver.open(frame.payload), bytes)
                XCTAssertThrowsError(try receiver.open(frame.payload))
            }
        }
    }

    func testExamples() throws {
        struct Examples: Decodable {
            let detail: Detail
            let projects: Projects
            let tasks: Tasks
            let event, error, result: Response
            let connection: [Envelope]
        }
        let data = try JSONDecoder().decode(Examples.self, from: fixture("examples"))
        XCTAssertEqual(data.detail.task.id, data.tasks.tasks.first?.id)
        XCTAssertEqual(data.detail.questions.first?.fields.first?.choices?.count, 2)
        XCTAssertEqual(data.error.error?.code, "stale_question")
        XCTAssertEqual(data.projects.projects.first?.access, "control")
        XCTAssertEqual(data.event.revision, 42)
    }

    func testInvitation() throws {
        let room = Data(count: 16).encoded, secret = Data.random32().encoded
        let auth = Credential(url: "wss://relay.invalid/v1/relay", room: room, secret: secret)
        XCTAssertNoThrow(try auth.endpoint())
        for url in ["ws://insecure.invalid/v1/relay", "wss://bad@x/v1/relay", "wss://x/v1/relay?token", "wss://x/v1/relay#"] {
            XCTAssertThrowsError(try Credential(url: url, room: room, secret: secret).endpoint())
        }
        XCTAssertThrowsError(try Invitation(v: 1, room: room, secret: secret, url: auth.url, expiresAt: 1).check())
    }
}
