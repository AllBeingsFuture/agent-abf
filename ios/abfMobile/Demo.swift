#if DEBUG && targetEnvironment(simulator)
import Foundation

@MainActor final class Demo {
    private struct Sample: Decodable { let projects: Projects; let detail: Detail }
    let projects: [Project]
    private var items: [Detail]

    init() throws {
        guard let file = Bundle.main.url(forResource: "examples", withExtension: "json") else { throw WireError.invalid }
        let sample = try JSONDecoder().decode(Sample.self, from: Data(contentsOf: file))
        projects = sample.projects.projects
        items = [sample.detail]
    }

    func request(_ client: Client, _ op: String, _ args: [String:Any], draft: String?) {
        let id = args["taskId"] as? String
        let text = args["text"] as? String ?? ""
        switch op {
        case "projects.list": client.projects = projects
        case "tasks.list": client.tasks = items.map(\.task)
        case "task.get": client.detail = items.first { $0.task.id == id }
        case "task.create":
            let task = Summary(id: UUID().uuidString, projectId: projects[0].id, title: String(text.prefix(40)),
                phase: "running", agent: "codex", seq: items.count + 1, updated: 0,
                allowedOps: ["task.send","task.stop"], readOnlyReason: nil, branch: nil)
            items.insert(Detail(task: task, messages: [Message(role: "user", text: text, truncated: false)],
                                questions: [], changes: nil, pendingCount: 0, nextBefore: nil), at: 0)
            client.selectTask(task.id)
        case "task.stop", "task.send", "task.answer":
            guard let i = items.firstIndex(where: { $0.task.id == id }) else { return }
            let old = items[i].task
            let phase = op == "task.stop" ? "paused" : "review"
            let task = Summary(id: old.id, projectId: old.projectId, title: old.title, phase: phase,
                agent: old.agent, seq: old.seq, updated: old.updated, allowedOps: ["task.send"],
                readOnlyReason: nil, branch: old.branch)
            var messages = items[i].messages
            if !text.isEmpty { messages.append(Message(role: "user", text: text, truncated: false)) }
            items[i] = Detail(task: task, messages: messages, questions: [], changes: items[i].changes, pendingCount: 0, nextBefore: nil)
        default: return
        }
        if let draft { client.drafts.removeValue(forKey: draft) }
        if op != "tasks.list" && op != "task.get" && op != "projects.list" { client.refresh() }
    }
}
#endif
