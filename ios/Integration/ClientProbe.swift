// Compiled only by the loopback test. Never use the host's actual Keychain.
import Foundation

@MainActor enum DeviceStore {
    static var pending = false
    static var value: Credential?
    static func read() throws -> Credential? { value }
    static func save(_ auth: Credential) throws { value = auth }
    static func clear() throws { value = nil }
}

@main @MainActor struct Probe {
    static func main() async {
        let client = Client()
        func wait(_ phase: String, _ ok: () -> Bool) async throws {
            for _ in 0..<180 {
                if ok() { return }
                try await Task.sleep(for: .milliseconds(50))
            }
            print("timeout", phase, client.status)
            throw WireError.timeout
        }
        do {
            guard let qr = readLine() else { throw WireError.invalid }
            let invitation = try Invitation.scan(qr)
            client.pair(invitation, name: "Swift test")
            try await wait("projects") { client.online && client.projects.first?.canCreate == true }
            let project = client.projects[0]
            client.selectProject(project.id)
            client.request("task.create", ["projectId":project.id, "text":"Swift loopback"])
            try await wait("create") { client.detail?.task.phase == "review" }
            guard let task = client.detail?.task, task.allowedOps.contains("task.send") else { throw WireError.invalid }
            client.foreground(false)
            client.foreground(true)
            try await wait("resync") { client.online && client.detail?.task.id == task.id }
            client.request("task.send", ["taskId":task.id, "text":"Swift follow-up"])
            try await wait("send") {
                client.detail?.messages.contains(where: { $0.role == "user" && $0.text == "Swift follow-up" }) == true
            }
            // Disconnect before the main actor can process any acknowledgement.
            let text = "Unconfirmed follow-up"
            client.drafts[task.id] = text
            client.request("task.send", ["taskId":task.id, "text":text], draft: task.id)
            client.foreground(false)
            guard client.uncertain, client.drafts[task.id] == text else { throw WireError.invalid }
            client.foreground(true)
            try await wait("uncertain resync") { client.online && client.detail?.task.id == task.id }
            guard client.uncertain, client.drafts[task.id] == text, !client.writing else { throw WireError.invalid }
            client.unpair()
            print("Swift loopback passed")
        } catch { exit(1) }
    }
}
