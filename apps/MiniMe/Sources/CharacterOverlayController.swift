import AppKit
import SwiftUI

/// What `AppState` needs from the character on screen, and no more, so the
/// tests can put a stand-in here instead of a window.
protocol CharacterPresenting: AnyObject {
    func present(message: String, actions: [CharacterAction],
                 timeout: TimeInterval?, onTimeout: (() -> Void)?)
    func celebrate(message: String, duration: TimeInterval, then next: (() -> Void)?)
    func dismiss()
    var isVisible: Bool { get }
}

/// Owns the floating panel MiniMe lives in: walks him in from off the right
/// edge, holds him at the bottom-right while he says his piece, then walks him
/// back out.
///
/// The panel is a `.nonactivatingPanel` so clicking a button never steals focus
/// from whatever you're working in, and it sits at `.statusBar` level with
/// `.canJoinAllSpaces` + `.fullScreenAuxiliary` so it shows above other apps
/// and follows you between Spaces.
///
/// Mouse events are ignored entirely except while the bubble is up — an idle
/// character must never come between the user and the window underneath.
///
/// With Reduce Motion on he doesn't walk but fades in and out where he stands,
/// and cheers without the hops and the fireworks.
final class CharacterOverlayController: CharacterPresenting {

    private enum Phase { case hidden, walkingIn, speaking, walkingOut }

    // Taller than the character needs so a two-line bubble has headroom above
    // his head. He is pinned to the bottom of the panel, so extra height only
    // ever adds room upward — it can never push him down.
    private let panelSize = NSSize(width: 560, height: 430)
    private let walkDuration: TimeInterval = 1.3
    private let fadeDuration: TimeInterval = 0.4
    private let edgeInset: CGFloat = 24

    private var panel: NSPanel?
    private var hosting: NSHostingView<CharacterOverlayView>?
    private var phase: Phase = .hidden
    /// The screen he came in on. The cursor may be on another by the time he goes.
    private var stage: NSScreen?

    private var walkTimer: Timer?
    private var timeoutTimer: Timer?

    private var message = ""
    private var actions: [CharacterAction] = []
    private var onTimeout: (() -> Void)?

    private let sprites = SpriteLibrary.shared
    private let time: TimeSource
    private let makePanel: (NSRect) -> NSPanel
    private let screenWithCursor: () -> NSScreen?
    /// Asked each time he comes or goes, so switching it takes effect at once.
    private let reducesMotion: () -> Bool

    /// Every argument is a seam for the tests; the app passes none of them.
    init(time: TimeSource = TimeSource(),
         makePanel: @escaping (NSRect) -> NSPanel = {
             NSPanel(contentRect: $0, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
         },
         screenWithCursor: @escaping () -> NSScreen? = CharacterOverlayController.systemScreenWithCursor,
         reducesMotion: @escaping () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }) {
        self.time = time
        self.makePanel = makePanel
        self.screenWithCursor = screenWithCursor
        self.reducesMotion = reducesMotion
    }

    // MARK: Public

    /// Walk MiniMe in and show a line. `timeout` dismisses him quietly if the
    /// user never answers — an ignored nudge is a miss, not a nag loop.
    func present(message: String,
                 actions: [CharacterAction],
                 timeout: TimeInterval? = 30,
                 onTimeout: (() -> Void)? = nil) {
        guard sprites.isLoaded else { return }

        self.message = message
        self.actions = actions
        self.onTimeout = onTimeout

        timeoutTimer?.invalidate()
        walkTimer?.invalidate()

        // Already on screen? Just swap the line rather than re-running the walk.
        whenOnScreen { [weak self] in
            guard let self else { return }
            // He may have been cheering, which lets clicks through.
            self.panel?.ignoresMouseEvents = false
            self.render(frames: self.standingFrames, facingLeft: true, loops: false, bubble: true)
            self.scheduleTimeout(timeout)
        }
    }

    /// Hand in the air, on a loop — MiniMe taking a victory lap. No buttons:
    /// there's nothing to answer, so it plays out and he leaves, or goes on to
    /// `next` if he came with something else to ask as well.
    func celebrate(message: String, duration: TimeInterval = 3.5, then next: (() -> Void)? = nil) {
        guard sprites.isLoaded else { return }

        self.message = message
        self.actions = []

        timeoutTimer?.invalidate()
        walkTimer?.invalidate()

        whenOnScreen { [weak self] in
            guard let self else { return }
            self.panel?.ignoresMouseEvents = true
            let still = self.reducesMotion()
            self.render(frames: still ? Array(self.cheerFrames.prefix(1)) : self.cheerFrames,
                        facingLeft: true, loops: true, bubble: true, celebrating: true, still: still)
            self.timeoutTimer = self.time.scheduledTimer(withTimeInterval: duration, repeats: false) { [weak self] _ in
                if let next { next() } else { self?.dismiss() }
            }
        }
    }

    /// Runs `speak` at once if he's standing there, or else when he arrives.
    private func whenOnScreen(_ speak: @escaping () -> Void) {
        if phase == .speaking {
            speak()
            return
        }

        let panel = ensurePanel()
        guard let screen = screenWithCursor() else { return }
        stage = screen
        let rest = restingOrigin(on: screen)

        let arrive: () -> Void = { [weak self] in
            self?.phase = .speaking
            speak()
        }

        phase = .walkingIn
        panel.ignoresMouseEvents = true
        if reducesMotion() {
            panel.alphaValue = 0
            panel.setFrameOrigin(rest)
            render(frames: standingFrames, facingLeft: true, loops: false, bubble: false)
            panel.orderFrontRegardless()
            animate(over: fadeDuration, { $0.alphaValue = $1 }, completion: arrive)
        } else {
            let startX = screen.frame.maxX + 40
            panel.alphaValue = 1
            panel.setFrameOrigin(NSPoint(x: startX, y: rest.y))
            panel.orderFrontRegardless()
            render(frames: sprites.walk, facingLeft: true, loops: true, bubble: false)
            slide(from: startX, to: rest.x, completion: arrive)
        }
    }

    /// Walk him back out to the right and close.
    func dismiss() {
        timeoutTimer?.invalidate()
        walkTimer?.invalidate()
        guard let panel, phase != .hidden, phase != .walkingOut else {
            hide()
            return
        }

        phase = .walkingOut
        panel.ignoresMouseEvents = true
        let leave: () -> Void = { [weak self] in self?.hide() }

        if reducesMotion() {
            let visible = panel.alphaValue
            render(frames: standingFrames, facingLeft: true, loops: false, bubble: false)
            animate(over: fadeDuration, { $0.alphaValue = visible * (1 - $1) }, completion: leave)
        } else {
            render(frames: sprites.walk, facingLeft: false, loops: true, bubble: false)
            let edge = stage?.frame.maxX ?? panel.frame.maxX
            slide(from: panel.frame.origin.x, to: edge + 40, completion: leave)
        }
    }

    var isVisible: Bool { phase != .hidden }

    // MARK: Panel

    private func ensurePanel() -> NSPanel {
        if let panel { return panel }

        let p = makePanel(NSRect(origin: .zero, size: panelSize))
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .statusBar
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        p.isMovableByWindowBackground = false
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false

        // The hosting view goes inside a plain container rather than being the
        // contentView directly: as contentView, NSHostingView propagates the
        // SwiftUI layout's intrinsic size up and resizes the window itself,
        // which stretched the panel to ~1200pt and pushed the character far
        // below the bottom of the screen.
        let container = NSView(frame: NSRect(origin: .zero, size: panelSize))
        let view = NSHostingView(rootView: blankView())
        container.addSubview(view)
        // NSHostingView defaults translatesAutoresizingMaskIntoConstraints to
        // false, so setting .frame/.autoresizingMask on it does nothing and it
        // sizes itself to SwiftUI's intrinsic content instead. Pin all four
        // edges so the SwiftUI layout gets exactly the panel's box — that's
        // what makes bottom alignment put the character's feet on the bottom
        // edge of the screen.
        view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            view.topAnchor.constraint(equalTo: container.topAnchor),
            view.bottomAnchor.constraint(equalTo: container.bottomAnchor)
        ])
        p.contentView = container
        p.setContentSize(panelSize)

        hosting = view
        panel = p
        return p
    }

    private func blankView() -> CharacterOverlayView {
        CharacterOverlayView(message: "", actions: [], frames: sprites.walk,
                             facingLeft: true, loops: true, showBubble: false,
                             size: panelSize)
    }

    private func render(frames: [NSImage], facingLeft: Bool, loops: Bool,
                        bubble: Bool, celebrating: Bool = false, still: Bool = false) {
        hosting?.rootView = CharacterOverlayView(
            message: message,
            actions: actions,
            frames: frames,
            facingLeft: facingLeft,
            loops: loops,
            showBubble: bubble,
            size: panelSize,
            celebrating: celebrating,
            still: still
        )
    }

    /// The pose he holds while talking. `idle` and not `wave`: the wave frames
    /// are cropped at the thigh, so standing in them looks like he's sunk into
    /// the floor.
    var standingFrames: [NSImage] {
        if let idle = sprites.idle { return [idle] }
        return sprites.walk
    }

    /// Arm pumping up and down for the victory lap. Falls back to standing if
    /// the composited frames haven't been generated.
    var cheerFrames: [NSImage] {
        sprites.cheer.isEmpty ? standingFrames : sprites.cheer
    }

    private func hide() {
        walkTimer?.invalidate()
        timeoutTimer?.invalidate()
        panel?.orderOut(nil)
        phase = .hidden
        // Out of sight, the walk would go on playing until he's next needed.
        render(frames: standingFrames, facingLeft: true, loops: false, bubble: false)
    }

    // MARK: Geometry

    /// The screen the user is actually looking at — the one holding the cursor.
    static func systemScreenWithCursor() -> NSScreen? {
        let mouse = NSEvent.mouseLocation
        return NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
    }

    /// Bottom-right, sitting just above the Dock rather than behind it.
    private func restingOrigin(on screen: NSScreen) -> NSPoint {
        NSPoint(x: screen.visibleFrame.maxX - panelSize.width - edgeInset,
                y: screen.visibleFrame.minY)
    }

    // MARK: Animation

    /// Slides the panel horizontally with an ease-in-out curve while the walk
    /// cycle plays independently — decoupling the two keeps the footfalls even
    /// no matter how far he has to travel.
    private func slide(from startX: CGFloat, to endX: CGFloat, completion: @escaping () -> Void) {
        animate(over: walkDuration, { panel, progress in
            panel.setFrameOrigin(NSPoint(x: startX + (endX - startX) * progress, y: panel.frame.origin.y))
        }, completion: completion)
    }

    /// Moves something about the panel along from 0 to 1, easing in and out.
    private func animate(over duration: TimeInterval, _ step: @escaping (NSPanel, CGFloat) -> Void,
                         completion: @escaping () -> Void) {
        walkTimer?.invalidate()
        let start = time.now()

        walkTimer = time.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] timer in
            guard let self, let panel = self.panel else {
                timer.invalidate()
                return
            }
            let raw = min(self.time.now().timeIntervalSince(start) / duration, 1)
            let eased = raw < 0.5
                ? 2 * raw * raw
                : 1 - pow(-2 * raw + 2, 2) / 2
            step(panel, eased)

            if raw >= 1 {
                timer.invalidate()
                self.walkTimer = nil
                completion()
            }
        }
    }

    private func scheduleTimeout(_ timeout: TimeInterval?) {
        timeoutTimer?.invalidate()
        guard let timeout else { return }
        timeoutTimer = time.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
            self?.onTimeout?()
            self?.dismiss()
        }
    }
}
