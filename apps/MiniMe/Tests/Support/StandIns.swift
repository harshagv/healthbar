import Foundation
@testable import MiniMe

/// One thing MiniMe said, recorded when its bubble opened and could be read.
struct Bubble: CustomStringConvertible {
    let openedAt: Date
    let text: String
    let buttons: [String]
    let isCheer: Bool

    var offersAGlass: Bool { buttons.contains("Drank water!") }
    var isBreakPrompt: Bool { buttons.contains("Take break now") }
    /// About water and nothing else.
    var isWaterNudge: Bool { offersAGlass && !isBreakPrompt }
    /// A break and a water nudge in one.
    var isShared: Bool { offersAGlass && isBreakPrompt }
    var canBeSnoozed: Bool { buttons.contains { $0.hasPrefix("+") } }

    /// The figure in "… 800 ml …", when the line quotes one.
    var quotedML: Int? {
        text.firstMatch(of: #/(\d+) ml/#).flatMap { Int($0.1) }
    }

    var description: String {
        "\(SimulatedMac.clockFace(openedAt)) \(isCheer ? "(cheers) " : "")\"\(text)\" \(buttons)"
    }
}

/// Stands in for the character on screen. Draws nothing.
///
/// It keeps the rules of `CharacterOverlayController`, because what follows an
/// answer, or the lack of one, depends on them:
///   - he takes 1.3 s to walk in and 1.3 s to walk out;
///   - a bubble can be read and clicked only once he has arrived;
///   - a second `present` while he is speaking swaps the bubble where he stands
///     and starts its timeout afresh;
///   - an unanswered bubble times out, and he leaves;
///   - clicks go through him while he walks or cheers;
///   - to cheer he walks in first if he has to, and then leaves or, given
///     something more to ask, stays and asks it.
/// If one of those changes there, change it here as well.
final class StandInCharacter: CharacterPresenting {

    enum Phase { case hidden, walkingIn, speaking, walkingOut }

    private(set) var phase = Phase.hidden
    /// `CharacterOverlayController` has to turn this back on after a cheer. Here
    /// it only documents the rule: that code is not what these tests run.
    private(set) var acceptsClicks = false
    private(set) var bubbles: [Bubble] = []
    /// Goes up by one with every bubble, whatever `forget` drops.
    private(set) var bubblesOpened = 0
    /// Called as each bubble opens: the person at the desk, reading it.
    var onBubble: ((Bubble) -> Void)?

    private let time: TimeSource
    private let walkDuration: TimeInterval = 1.3
    private var walkTimer: Timer?
    private var timeoutTimer: Timer?
    private var message = ""
    private var actions: [CharacterAction] = []
    private var onTimeout: (() -> Void)?
    private var arrivedAt: Date?
    private var finishedVisits: TimeInterval = 0

    init(time: TimeSource) {
        self.time = time
    }

    var isVisible: Bool { phase != .hidden }

    var secondsOnScreen: TimeInterval {
        finishedVisits + (arrivedAt.map { time.now().timeIntervalSince($0) } ?? 0)
    }

    func present(message: String, actions: [CharacterAction],
                 timeout: TimeInterval?, onTimeout: (() -> Void)?) {
        self.message = message
        self.actions = actions
        self.onTimeout = onTimeout
        whenOnScreen { [weak self] in self?.openBubble(timeout: timeout) }
    }

    func celebrate(message: String, duration: TimeInterval, then next: (() -> Void)?) {
        self.message = message
        actions = []
        whenOnScreen { [weak self] in
            guard let self else { return }
            acceptsClicks = false
            record(isCheer: true)
            timeoutTimer = time.scheduledTimer(withTimeInterval: duration, repeats: false) { [weak self] _ in
                if let next { next() } else { self?.dismiss() }
            }
        }
    }

    private func whenOnScreen(_ speak: @escaping () -> Void) {
        timeoutTimer?.invalidate()
        walkTimer?.invalidate()
        if phase == .speaking {
            speak()
            return
        }
        phase = .walkingIn
        arrivedAt = arrivedAt ?? time.now()
        walkTimer = time.scheduledTimer(withTimeInterval: walkDuration, repeats: false) { [weak self] _ in
            self?.phase = .speaking
            speak()
        }
    }

    func dismiss() {
        timeoutTimer?.invalidate()
        walkTimer?.invalidate()
        guard phase == .walkingIn || phase == .speaking else {
            hide()
            return
        }
        phase = .walkingOut
        acceptsClicks = false
        walkTimer = time.scheduledTimer(withTimeInterval: walkDuration, repeats: false) { [weak self] _ in self?.hide() }
    }

    /// Clicks a button, if he is standing there offering it.
    func press(_ title: String) {
        guard phase == .speaking, acceptsClicks else { return }
        actions.first { $0.title == title }?.handler()
    }

    /// Drops what has been said so far, so a test sees only what comes next.
    func forget() {
        bubbles = []
    }

    private func openBubble(timeout: TimeInterval?) {
        acceptsClicks = true
        timeoutTimer?.invalidate()
        if let timeout {
            timeoutTimer = time.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
                self?.onTimeout?()
                self?.dismiss()
            }
        }
        record(isCheer: false)
    }

    private func record(isCheer: Bool) {
        let bubble = Bubble(openedAt: time.now(), text: message,
                            buttons: actions.map(\.title), isCheer: isCheer)
        bubbles.append(bubble)
        bubblesOpened += 1
        onBubble?(bubble)
    }

    private func hide() {
        walkTimer?.invalidate()
        timeoutTimer?.invalidate()
        finishedVisits = secondsOnScreen
        arrivedAt = nil
        phase = .hidden
    }
}

/// Stands in for the dimmed displays. Darkens nothing, and keeps the rule of
/// `DimOverlayController` that a break under way ignores a second one.
final class StandInDimmer: ScreenDimming {

    struct Dimming {
        let startedAt: Date
        let seconds: Int
        let line: String
        var endedAt: Date?

        func covers(_ date: Date) -> Bool {
            date >= startedAt && date < (endedAt ?? .distantFuture)
        }
    }

    private(set) var dimmings: [Dimming] = []
    /// How long the person lasts before pressing Esc. Nil sits the break out.
    var escAfter: TimeInterval?

    private let time: TimeSource
    private var ending: Timer?

    init(time: TimeSource) {
        self.time = time
    }

    var isActive: Bool { dimmings.last.map { $0.endedAt == nil } ?? false }

    func cancel() {
        guard isActive else { return }
        ending?.invalidate()
        dimmings[dimmings.count - 1].endedAt = time.now()
    }

    func begin(seconds: Int, message: String, completion: @escaping (Bool) -> Void) {
        guard !isActive else { return }
        dimmings.append(Dimming(startedAt: time.now(), seconds: seconds, line: message))
        let taken = escAfter == nil
        ending = time.scheduledTimer(withTimeInterval: escAfter ?? Double(seconds), repeats: false) { [weak self] _ in
            guard let self else { return }
            dimmings[dimmings.count - 1].endedAt = time.now()
            completion(taken)
        }
    }
}
