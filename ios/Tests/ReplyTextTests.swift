import XCTest
@testable import MobileWire

final class ReplyTextTests: XCTestCase {
    func testPacingContinuesAcrossBatchesAndFlushesOnCompletion() {
        var pacer = ReplyPacer()
        pacer.update("abcdefghijklmnop", live: true)
        XCTAssertEqual(pacer.shown, "")
        pacer.advance()
        XCTAssertEqual(pacer.shown, "abcd")
        pacer.update("abcdefghijklmnopqrst", live: true)
        pacer.advance()
        XCTAssertEqual(pacer.shown, "abcdefgh")
        pacer.update("abcdefghijklmnopqrst", live: false)
        XCTAssertEqual(pacer.shown, "abcdefghijklmnopqrst")
        XCTAssertFalse(pacer.pending)
    }

    func testUnicodeCorrectionsAndReducedMotion() {
        var pacer = ReplyPacer()
        let characters = ["👨‍👩‍👧‍👦", "🇨🇳", "e\u{301}", "好"]
        let text = characters.joined()
        pacer.update(text, live: true)
        for index in characters.indices {
            pacer.advance()
            XCTAssertEqual(pacer.shown, characters[...index].joined())
        }
        pacer.update("Corrected reply", live: true)
        XCTAssertEqual(pacer.shown, "")
        pacer.update("Corrected reply", live: true, reducedMotion: true)
        XCTAssertEqual(pacer.shown, "Corrected reply")
        XCTAssertFalse(pacer.pending)
        pacer.update("Existing completed reply", live: false)
        XCTAssertEqual(pacer.shown, "Existing completed reply")
        XCTAssertFalse(pacer.pending)
    }

    func testIncompleteCodeFencesKeepTheirFormatting() {
        let partial = "# Title\n\n```swift\n  let greeting = \"你好\"\n"
        XCTAssertEqual(replyBlocks(partial), [.heading(1, "Title"), .code("swift", "  let greeting = \"你好\"\n")])
        XCTAssertEqual(replyBlocks(partial + "```\n\n**Done**"),
                       [.heading(1, "Title"), .code("swift", "  let greeting = \"你好\""), .paragraph("**Done**")])
        XCTAssertEqual(replyBlocks("~~~~text\n```literal\n~~~~"), [.code("text", "```literal")])
    }
}
