import AppKit
import SwiftUI
@testable import MiniMe

/// MiniMe's panel, except that it never reaches the screen: it only remembers
/// whether it would be there.
final class UnseenPanel: NSPanel {

    private(set) var isOut = false

    init(size: NSRect) {
        super.init(contentRect: size, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    }

    override func orderFrontRegardless() { isOut = true }
    override func orderOut(_ sender: Any?) { isOut = false }
}

/// Its place and size, which is all that he asks of a screen.
final class PretendScreen: NSScreen {
    private let area: NSRect

    init(_ area: NSRect) {
        self.area = area
        super.init()
    }

    override var frame: NSRect { area }
    /// The menu bar on top and the Dock below.
    override var visibleFrame: NSRect {
        NSRect(x: area.minX, y: area.minY + 70, width: area.width, height: area.height - 100)
    }
}

/// The real `CharacterOverlayController` at a desk with two displays, on a clock
/// that moves only when told to.
final class SimulatedDesk {

    let clock = SimulatedClock(startingAt: SimulatedMac.date(day: 10, "10:00"))
    let left = PretendScreen(NSRect(x: 0, y: 0, width: 1512, height: 982))
    let right = PretendScreen(NSRect(x: 1512, y: 0, width: 1920, height: 1080))
    var cursorIsOnTheRight = false
    var reducesMotion = false

    private(set) var character: CharacterOverlayController!
    private(set) var panel: UnseenPanel!

    init() {
        character = CharacterOverlayController(
            time: clock.source,
            makePanel: { [unowned self] in
                panel = UnseenPanel(size: $0)
                return panel
            },
            screenWithCursor: { [unowned self] in cursorIsOnTheRight ? right : left },
            reducesMotion: { [unowned self] in reducesMotion })
    }

    /// What the panel is showing.
    var view: CharacterOverlayView {
        (panel.contentView!.subviews[0] as! NSHostingView<CharacterOverlayView>).rootView
    }

    /// Where his panel rests on the left-hand screen.
    var restingX: CGFloat { left.visibleFrame.maxX - panel.frame.width - 24 }

    func run(seconds: Double) { clock.run(until: clock.now.addingTimeInterval(seconds)) }

    /// Runs on and returns every place the panel was at, a frame at a time, for
    /// as long as it was on screen.
    func track(seconds: Double) -> [CGFloat] {
        (0..<Int(seconds * 60)).compactMap { _ in
            run(seconds: 1.0 / 60)
            return panel.isOut ? panel.frame.minX : nil
        }
    }
}
