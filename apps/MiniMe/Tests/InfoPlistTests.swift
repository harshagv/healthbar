import Foundation
import Testing

/// What macOS is told about the app before any of its code runs.
@MainActor
@Suite("Info.plist")
struct InfoPlistTests {

    @Test("he lives in the menu bar, with no Dock icon")
    func agent() throws {
        // From the source tree, because `swift test` builds no .app to look inside.
        let plist = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Resources/Info.plist")
        let info = try #require(NSDictionary(contentsOf: plist))
        #expect(info["LSUIElement"] as? Bool == true)
    }
}
