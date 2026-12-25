import SwiftUI

struct StreamingReply: View {
    let text: String
    let live: Bool
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @State private var pacer = ReplyPacer()
    private struct Input: Equatable { let text: String; let live, reducedMotion: Bool }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            MarkdownReply(text: live && !reducedMotion ? pacer.shown : text)
            if live { ReplyCursor() }
        }
        .task(id: Input(text: text, live: live, reducedMotion: reducedMotion)) {
            pacer.update(text, live: live, reducedMotion: reducedMotion)
            while pacer.pending {
                do { try await Task.sleep(nanoseconds: ReplyPacer.frameNanoseconds) } catch { return }
                guard !Task.isCancelled else { return }
                pacer.advance()
            }
        }
    }
}

private struct ReplyCursor: View {
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @State private var dimmed = false
    var body: some View {
        Circle().fill(Color.accentColor).frame(width: 7, height: 7)
            .opacity(dimmed && !reducedMotion ? 0.3 : 1)
            .animation(reducedMotion ? nil : .easeInOut(duration: 0.6).repeatForever(autoreverses: true), value: dimmed)
            .onAppear { dimmed = true }.accessibilityHidden(true)
    }
}

private struct MarkdownReply: View {
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(replyBlocks(text).enumerated()), id: \.offset) { _, block in
                switch block {
                case .paragraph(let content): inline(content)
                case .heading(let level, let content):
                    inline(content).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                case .item(let marker, let content):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(marker).foregroundStyle(.secondary)
                        inline(content)
                    }
                case .quote(let content):
                    HStack(spacing: 10) {
                        Rectangle().fill(Color.secondary.opacity(0.3)).frame(width: 3)
                        inline(content).foregroundStyle(.secondary)
                    }.fixedSize(horizontal: false, vertical: true)
                case .code(let language, let content): ReplyCode(language: language, text: content)
                case .divider: Divider()
                }
            }
        }.font(.body).lineSpacing(4)
        .environment(\.openURL, OpenURLAction { url in
            // Local desktop paths cannot be opened on the phone.
            ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
        })
    }

    private func inline(_ content: String) -> some View {
        let parsed = try? AttributedString(markdown: content,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        return Text(parsed ?? AttributedString(content)).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct ReplyCode: View {
    let language: String
    let text: String
    @State private var copied = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "代码" : language).lineLimit(1).foregroundStyle(.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                    copied = true
                } label: {
                    Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                }.buttonStyle(.plain).foregroundStyle(copied ? .green : Color.accentColor)
            }.font(.caption).padding(10)
            Divider()
            ScrollView(.horizontal) {
                Text(text).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false).padding(12)
            }
        }
        .background(Color(uiColor: .secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(nanoseconds: 1_800_000_000) } catch { return }
            copied = false
        }
    }
}

struct ToolMessage: View {
    let message: Message
    @State private var expanded = false
    private var active: Bool { message.toolStatus == "执行中" || message.toolStatus == "准备中" }
    private var statusColor: Color {
        message.toolStatus == "失败" ? .red : message.toolStatus == "完成" ? .green : .secondary
    }
    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 12) {
                ReplyCode(language: message.isCommand ? "Shell" : "工具详情", text: message.toolTitle)
                if message.truncated {
                    Text("工具详情已截断，请在电脑上查看全文。").font(.footnote).foregroundStyle(.secondary)
                }
                if let files = message.toolEdits, !files.isEmpty {
                    ForEach(Array(files.enumerated()), id: \.offset) { _, file in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(file.path).font(.caption.monospaced()).textSelection(.enabled)
                            if let stats = file.stats {
                                Text("+\(stats.added) −\(stats.removed)").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    if message.toolEditsTruncated == true {
                        Text("仅显示部分文件信息，请在电脑上查看完整记录。").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if let output = message.output, !output.isEmpty {
                    ReplyCode(language: "输出", text: output)
                    if message.outputTruncated == true {
                        Text("输出已截断，请在电脑上查看完整记录。").font(.footnote).foregroundStyle(.secondary)
                    }
                } else if active {
                    Text("等待工具输出…").font(.footnote).foregroundStyle(.secondary)
                } else { Text("此工具没有文本输出。").font(.footnote).foregroundStyle(.secondary) }
            }.padding(.top, 10)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: message.toolKind == "edit" ? "pencil" : "terminal")
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 4) {
                    Text(message.toolTitle).font(.callout).foregroundStyle(.primary).lineLimit(2)
                    HStack(spacing: 6) {
                        if active { ProgressView().controlSize(.small) }
                        else if message.toolStatus == "完成" { Image(systemName: "checkmark.circle") }
                        else if message.toolStatus == "失败" { Image(systemName: "exclamationmark.circle") }
                        Text(message.toolStatus ?? "工具调用")
                    }.font(.caption).foregroundStyle(statusColor)
                }
            }
        }
        .padding(12).background(Color(uiColor: .secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}
