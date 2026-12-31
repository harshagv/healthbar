import AppKit
@testable import MiniMe

/// What the person at the desk does about a prompt.
enum Answer {
    case ignore
    case press(String, after: TimeInterval)

    static let drink = Answer.press("Drank water!", after: 5)
    static let takeBreak = Answer.press("Take break now", after: 5)
    static func snooze(_ minutes: Int) -> Answer { .press("+\(minutes) min", after: 5) }
}

/// A Mac, the person using it, and a day that passes in an instant.
///
/// Runs the real `AppState`, `EyeBreakScheduler`, `HydrationTracker` and
/// `HistoryStore`. Only what would reach a real desk is a stand-in: the clock,
/// the character's window, the dimmed displays, the keyboard-idle reading and
/// the camera. Every simulated day starts on Wednesday 10 June 2026 in whatever
/// time zone the tests run in; no zone changes its clocks that month.
final class SimulatedMac {

    let clock: SimulatedClock
    let character: StandInCharacter
    let dimmer: StandInDimmer
    private(set) var app: AppState!

    var onWaterNudge = Answer.ignore
    var onBreakPrompt = Answer.takeBreak
    /// For a prompt about both. Nil answers it like any other break prompt.
    var onSharedPrompt: Answer?
    var cameraIsOn = false

    private let store = ThrowawayDefaults()
    private var leftDeskAt: Date?

    init(launchedAt time: String = "08:00", settings: [String: Int] = [:]) {
        clock = SimulatedClock(startingAt: SimulatedMac.date(day: 10, time))
        character = StandInCharacter(time: clock.source)
        dimmer = StandInDimmer(time: clock.source)
        for (key, value) in settings { store.values.set(value, forKey: key) }
        character.onBubble = { [unowned self] in react(to: $0) }
        launch()
    }

    // MARK: The app

    private func launch() {
        let scheduler = EyeBreakScheduler(
            time: clock.source,
            secondsIdle: { [unowned self] in leftDeskAt.map { clock.now.timeIntervalSince($0) } ?? 0 },
            cameraInUse: { [unowned self] in cameraIsOn })
        app = AppState(defaults: store.values, time: clock.source,
                       overlay: character, eyeBreak: scheduler, dim: dimmer)
    }

    func quit() {
        app = nil
        clock.cancelEverything()
        character.dismiss()
    }

    /// Quits now and starts the app again at `time`.
    func relaunch(at time: String) {
        quit()
        clock.run(until: moment(time))
        launch()
    }

    // MARK: The person

    /// Logs glasses with the button in the panel, as opposed to answering MiniMe.
    func logInPanel(glasses: Int) {
        for _ in 0..<glasses { app.logWater() }
    }

    /// The panel's "Water" link.
    func clickWaterInPanel() {
        app.summonMiniMe()
    }

    /// The panel's "Eye break" link.
    func clickEyeBreakInPanel() {
        app.presentEyeBreak()
    }

    /// Takes a break now, so that the next one is an hour from here.
    func logBreakOutOfTheWay() {
        onBreakPrompt = .takeBreak
        clickEyeBreakInPanel()
        run(minutes: 1)
    }

    func leaveDesk() { leftDeskAt = clock.now }
    func returnToDesk() { leftDeskAt = nil }

    private func react(to bubble: Bubble) {
        guard leftDeskAt == nil else { return }
        let answer = bubble.isWaterNudge ? onWaterNudge
            : bubble.isShared ? onSharedPrompt ?? onBreakPrompt
            : bubble.isBreakPrompt ? onBreakPrompt : .ignore
        guard case .press(let title, let delay) = answer else { return }
        let number = character.bubblesOpened
        clock.after(delay) { [weak self] in
            // Whoever was about to click has to start over if the bubble changed.
            guard let self, character.bubblesOpened == number else { return }
            character.press(title)
        }
    }

    // MARK: Time

    // A `time` is later today, "13:00", or the next day, "tomorrow 08:00".

    func run(until time: String) { clock.run(until: moment(time)) }
    func run(minutes: Double) { clock.run(until: clock.now.addingTimeInterval(minutes * 60)) }
    func run(seconds: Double) { clock.run(until: clock.now.addingTimeInterval(seconds)) }

    /// Runs until he next says something, to the second. False if he never does.
    @discardableResult
    func runUntilHeSpeaks(within minutes: Double) -> Bool {
        let already = character.bubblesOpened
        for _ in 0..<Int(minutes * 60) where character.bubblesOpened == already { run(seconds: 1) }
        return character.bubblesOpened > already
    }

    /// Shuts the lid now and opens it at `time`.
    func sleep(until time: String) {
        clock.sleep(until: moment(time))
        // Local to this process: it tells nobody else that a Mac woke up.
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
    }

    private func moment(_ time: String) -> Date {
        let day = SimulatedMac.calendar.component(.day, from: clock.now)
        let words = time.split(separator: " ")
        let date = SimulatedMac.date(day: words.count > 1 ? day + 1 : day, String(words.last!))
        precondition(date > clock.now, "it is already \(SimulatedMac.clockFace(clock.now)), past \(time)")
        return date
    }

    // MARK: What happened

    var waterNudges: [Bubble] { character.bubbles.filter(\.isWaterNudge) }
    var breakPrompts: [Bubble] { character.bubbles.filter(\.isBreakPrompt) }
    /// Every "Drank water!" button he held out, shared prompts included.
    var glassesOffered: [Bubble] { character.bubbles.filter(\.offersAGlass) }
    /// Everything he said about water, with or without a button for it.
    var waterMentions: [Bubble] {
        character.bubbles.filter { $0.offersAGlass || ($0.isBreakPrompt && $0.quotedML != nil) }
    }
    var today: DayStat { app.history.lastDays(1, goalML: 5000)[0] }
    /// The panel's bottom line.
    var panelFooter: String { MenuContentView(state: app).activeHoursLine }
    /// What the panel's "Eye break in … min" is worked out from.
    var minutesToNextBreak: Double? { app.timeUntilNextBreak.map { $0 / 60 } }

    /// Everything said so far, to explain a failure.
    var diary: String {
        let lines = character.bubbles.prefix(12).map(\.description)
        let rest = character.bubbles.count - lines.count
        return (["He said:"] + lines + (rest > 0 ? ["… and \(rest) more"] : [])).joined(separator: "\n")
    }

    /// The deficit as the design defines it: five litres spread evenly from
    /// 08:00 to 22:00, less what has been drunk. Worked out here on purpose
    /// rather than asked of the app.
    func deficit(at date: Date, drunk: Int) -> Int {
        let parts = SimulatedMac.calendar.dateComponents([.hour, .minute], from: date)
        let minutes = min(max(parts.hour! * 60 + parts.minute! - 8 * 60, 0), 14 * 60)
        return Int((5000 * Double(minutes) / (14 * 60)).rounded()) - drunk
    }

    // MARK: Dates

    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }()

    /// `time` on a day in June 2026.
    static func date(day: Int, _ time: String) -> Date {
        var parts = components(time)
        (parts.year, parts.month, parts.day) = (2026, 6, day)
        return calendar.date(from: parts)!
    }

    static func clockFace(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute, .second], from: date)
        return String(format: "%02d:%02d:%02d", parts.hour!, parts.minute!, parts.second!)
    }

    private static func components(_ time: String) -> DateComponents {
        let parts = time.split(separator: ":").map { Int($0)! }
        return DateComponents(hour: parts[0], minute: parts[1], second: parts.count > 2 ? parts[2] : 0)
    }
}

/// Minutes from each moment to the next.
func gaps(_ moments: [Date]) -> [Double] {
    zip(moments, moments.dropFirst()).map { $1.timeIntervalSince($0) / 60 }
}
