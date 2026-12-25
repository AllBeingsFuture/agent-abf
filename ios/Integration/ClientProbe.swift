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
            let imageData = Data([255, 216, 255]) + Data(repeating:42, count:6 * 1024 * 1024 - 3)
            let photo = DraftPhoto(data:imageData, preview:"data:image/jpeg;base64,/9j/AA==")
            let projectDraft = "project:" + project.id
            client.drafts[projectDraft] = "Swift loopback"
            client.draftPhotos[projectDraft] = [photo]
            client.sendDraft(scope:project.id, creating:true)
            try await wait("create") { client.detail?.task.phase == "review" }
            try await wait("image delivered to adapter") {
                client.detail?.messages.contains(where: { $0.role == "agent" && $0.text.contains("Images received: 1") }) == true
            }
            guard client.draftPhotos[projectDraft] == nil,
                  let image = client.detail?.messages.first?.images?.first else { throw WireError.invalid }
            let restored = try await client.loadImage(taskID:client.taskID!, imageID:image.id)
            guard restored == imageData else { throw WireError.invalid }
            guard let task = client.detail?.task, task.allowedOps.contains("task.send") else { throw WireError.invalid }
            print("stream-ready"); fflush(stdout)
            try await wait("first partial") {
                client.detail?.task.phase == "running" && client.detail?.messages.last?.text == "Live partial A"
            }
            print("stream-first"); fflush(stdout)
            try await wait("second partial") { client.detail?.messages.last?.text == "Live partial B" }
            print("stream-second"); fflush(stdout)
            try await wait("tool started") {
                client.detail?.messages.contains(where: {
                    $0.role == "tool" && $0.isCommand && $0.toolStatus == "执行中" && $0.output == "step 1"
                }) == true
            }
            print("tool-first"); fflush(stdout)
            try await wait("tool output") {
                client.detail?.messages.contains(where: { $0.role == "tool" && $0.output == "step 2" }) == true
            }
            print("tool-output"); fflush(stdout)
            try await wait("stream completion") {
                client.detail?.task.phase == "review" && client.detail?.messages.last?.text == "Live partial B complete" &&
                client.detail?.messages.contains(where: { $0.role == "tool" && $0.toolStatus == "完成" }) == true
            }
            client.foreground(false)
            client.foreground(true)
            try await wait("resync") { client.online && client.detail?.task.id == task.id }
            client.request("task.send", ["taskId":task.id, "text":"Swift follow-up"])
            try await wait("send") {
                client.detail?.messages.contains(where: { $0.role == "user" && $0.text == "Swift follow-up" }) == true
            }
            try await wait("send finished") { client.detail?.task.phase == "review" }
            let taskDraft = "task:" + task.id
            client.draftPhotos[taskDraft] = [photo]
            client.sendDraft(scope:task.id, creating:false)
            try await wait("image-only follow-up") {
                client.detail?.messages.filter({ $0.role == "user" && !($0.images?.isEmpty ?? true) }).count == 2 &&
                client.detail?.task.phase == "review" && !client.uploading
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
