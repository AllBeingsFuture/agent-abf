import Foundation
import XCTest
@testable import MobileWire

final class ProtocolTests: XCTestCase {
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
