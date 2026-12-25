import Foundation

// Match the desktop Reply component: reveal a quarter of the pending text per
// 28 ms frame, preserving Unicode characters and flushing completed replies.
struct ReplyPacer {
    static let frameNanoseconds: UInt64 = 28_000_000
    private(set) var shown = ""
    private var remaining: Substring = ""
    var pending: Bool { !remaining.isEmpty }

    mutating func update(_ text: String, live: Bool, reducedMotion: Bool = false) {
        guard live && !reducedMotion else { shown = text; remaining = ""; return }
        if !text.hasPrefix(shown) { shown = "" }
        remaining = text.dropFirst(shown.count)
    }

    mutating func advance() {
        guard pending else { return }
        let end = remaining.index(remaining.startIndex, offsetBy: (remaining.count + 3) / 4)
        shown += remaining[..<end]
        remaining = remaining[end...]
    }
}

enum ReplyBlock: Equatable {
    case paragraph(String)
    case heading(Int, String)
    case item(String, String)
    case quote(String)
    case code(String, String)
    case divider
}

// Keep an unfinished fenced block as code while tokens are still arriving.
// Inline Markdown is handled by Foundation's Markdown parser in the view.
func replyBlocks(_ text: String) -> [ReplyBlock] {
    var result = [ReplyBlock]()
    var paragraph = [String]()
    var code = [String]()
    var fence: (marker: Character, count: Int, language: String)?
    func flushParagraph() {
        if !paragraph.isEmpty { result.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
    }
    for line in text.components(separatedBy: "\n") {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        let marker = trimmed.first
        let run = marker.map { first in trimmed.prefix { $0 == first }.count } ?? 0
        if let open = fence {
            if marker == open.marker && run >= open.count && trimmed.dropFirst(run).isEmpty {
                result.append(.code(open.language, code.joined(separator: "\n")))
                fence = nil; code = []
            } else { code.append(line) }
            continue
        }
        if (marker == "`" || marker == "~") && run >= 3 {
            flushParagraph()
            fence = (marker!, run, String(trimmed.dropFirst(run)).trimmingCharacters(in: .whitespaces))
        } else if trimmed.isEmpty {
            flushParagraph()
        } else if marker == "#" && run <= 6 && trimmed.dropFirst(run).first == " " {
            flushParagraph()
            result.append(.heading(run, String(trimmed.dropFirst(run + 1))))
        } else if ["---", "***", "___"].contains(trimmed) {
            flushParagraph(); result.append(.divider)
        } else if trimmed.hasPrefix(">") {
            flushParagraph()
            result.append(.quote(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces)))
        } else if ["- ", "* ", "+ "].contains(where: { trimmed.hasPrefix($0) }) {
            flushParagraph()
            let item = String(trimmed.dropFirst(2))
            if item.hasPrefix("[ ] ") { result.append(.item("☐", String(item.dropFirst(4)))) }
            else if item.lowercased().hasPrefix("[x] ") { result.append(.item("☑", String(item.dropFirst(4)))) }
            else { result.append(.item("•", item)) }
        } else if let range = trimmed.range(of: #"^\d+[.)] "#, options: .regularExpression) {
            flushParagraph()
            result.append(.item(String(trimmed[range]).trimmingCharacters(in: .whitespaces), String(trimmed[range.upperBound...])))
        } else { paragraph.append(line) }
    }
    flushParagraph()
    if let open = fence { result.append(.code(open.language, code.joined(separator: "\n"))) }
    return result
}
