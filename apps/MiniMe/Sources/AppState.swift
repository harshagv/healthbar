import Foundation
import SwiftUI
import Combine

/// View-model for the menu-bar panel. Owns settings (persisted to UserDefaults
/// via `didSet`), today's hydration, and the day-rollover clock.
///
/// Per the project's convention the whole thing lives on the main thread — no
/// `@MainActor` isolation, just the discipline of never mutating from anywhere
/// else. The status-item glyph is driven by `menuBarStep` (a 0…4 quantisation
/// of progress) rather than raw millilitres, so logging a glass redraws the
/// menu bar at most four times a day.
final class AppState: ObservableObject {

    private enum Keys {
        static let goalML       = "minimeDailyGoalML"
        static let logML        = "minimeLogAmountML"
        static let startHour    = "minimeActiveStartHour"
        static let endHour      = "minimeActiveEndHour"
        static let speech       = "minimeSpeechEnabled"
        static let voiceID      = "minimePersonalVoiceID"
        static let consumedML   = "minimeConsumedML"
        static let consumedDay  = "minimeConsumedDay"
    }

    // MARK: Settings

    @Published var dailyGoalML: Int {
        didSet {
            defaults.set(dailyGoalML, forKey: Keys.goalML)
            tracker.goalML = dailyGoalML
            refresh()
        }
    }

    @Published var logAmountML: Int {
        didSet { defaults.set(logAmountML, forKey: Keys.logML) }
    }

    @Published var activeStartHour: Int {
        didSet {
            defaults.set(activeStartHour, forKey: Keys.startHour)
            tracker.activeStartHour = activeStartHour
            eyeBreak.activeStartHour = activeStartHour
            refresh()
        }
    }

    @Published var activeEndHour: Int {
        didSet {
            defaults.set(activeEndHour, forKey: Keys.endHour)
            tracker.activeEndHour = activeEndHour
            eyeBreak.activeEndHour = activeEndHour
            refresh()
        }
    }

    /// Speech ships off — a voice is a great demo and grating by day three.
    @Published var speechEnabled: Bool {
        didSet { defaults.set(speechEnabled, forKey: Keys.speech) }
    }

    /// Which Personal Voice to speak with. Empty means "first one found".
    /// Two can be synced (iPhone and MacBook), hence a stored choice.
    @Published var personalVoiceID: String {
        didSet { defaults.set(personalVoiceID, forKey: Keys.voiceID) }
    }

    // MARK: Live state

    /// Set by `AppDelegate` so the panel does no work while it's closed.
    @Published var popoverIsOpen = false {
        // The minute tick may not have come round yet since the Mac woke up.
        didSet { if popoverIsOpen { refresh() } }
    }

    @Published private(set) var consumedML = 0
    @Published private(set) var deficitML = 0
    @Published private(set) var goalReached = false
    /// 0…4. Only this drives the menu-bar icon.
    @Published private(set) var menuBarStep = 0
    @Published private(set) var streak = 0

    let history: HistoryStore

    private let defaults: UserDefaults
    private let time: TimeSource
    private var tracker: HydrationTracker
    private var tick: Timer?

    // MARK: Nudging

    private let overlay: CharacterPresenting
    private let eyeBreak: EyeBreakScheduler
    private let dim: ScreenDimming
    private var nudgeTimer: Timer?
    /// When the next nudge is due, by the clock on the wall.
    private var nextNudge = Date.distantFuture
    /// The Mac woke to an overdue nudge, which is given a few minutes' grace.
    private var nudgeIsInGrace = false
    /// What he last asked included a glass, and nobody has answered that yet.
    private var askingAboutWater = false
    private var wakeObserver: NSObjectProtocol?

    private let eyeBreakIntervalMinutes = 60.0
    private let breakSeconds = 20
    /// A skipped break gets one retry at +10 min, then the hour is forfeited —
    /// otherwise it's trivial to dismiss every break by reflex.
    private var breakRetried = false
    /// Snoozes stack, but only three times — then MiniMe stops being polite.
    private var consecutiveSnoozes = 0
    private let snoozeCap = 3
    /// Minutes between hydration nudges while the goal is still open.
    private let nudgeIntervalMinutes = 60.0
    /// A nudge and a break due within this long of each other share a prompt.
    private let foldMinutes = 10.0

    /// Every argument is a seam for the tests; the app passes none of them.
    init(defaults: UserDefaults = .standard,
         time: TimeSource = TimeSource(),
         overlay: CharacterPresenting = CharacterOverlayController(),
         eyeBreak: EyeBreakScheduler = EyeBreakScheduler(),
         dim: ScreenDimming = DimOverlayController()) {
        self.defaults = defaults
        self.time = time
        self.overlay = overlay
        self.eyeBreak = eyeBreak
        self.dim = dim
        history = HistoryStore(defaults: defaults, clock: time.now)

        // Defaults chosen in the design pass: 5 L, 250 ml per log, 08:00–22:00.
        let goal  = defaults.object(forKey: Keys.goalML) as? Int ?? 5000
        let log   = defaults.object(forKey: Keys.logML) as? Int ?? 250
        let start = defaults.object(forKey: Keys.startHour) as? Int ?? 8
        let end   = defaults.object(forKey: Keys.endHour) as? Int ?? 22

        dailyGoalML     = goal
        logAmountML     = log
        activeStartHour = start
        activeEndHour   = end
        speechEnabled   = defaults.bool(forKey: Keys.speech)
        personalVoiceID = defaults.string(forKey: Keys.voiceID) ?? ""

        tracker = HydrationTracker(goalML: goal, activeStartHour: start, activeEndHour: end,
                                   now: time.now())
        resumeDay()
        tracker.restore(consumedML: defaults.integer(forKey: Keys.consumedML),
                        dayKey: defaults.string(forKey: Keys.consumedDay) ?? "",
                        now: time.now())

        refresh()

        // One minute is plenty to catch midnight and keep the pacing deficit
        // current; anything finer would just wake the CPU for nothing.
        tick = time.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            self?.refresh()
        }

        scheduleNextNudge(afterMinutes: nudgeIntervalMinutes)

        eyeBreak.activeStartHour = activeStartHour
        eyeBreak.activeEndHour = activeEndHour
        eyeBreak.intervalMinutes = eyeBreakIntervalMinutes
        eyeBreak.onDue = { [weak self] in self?.breakFellDue() }
        eyeBreak.start()

        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in self?.macDidWake() }
    }

    deinit {
        tick?.invalidate()
        nudgeTimer?.invalidate()
        if let wakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver)
        }
    }

    private func macDidWake() {
        // Whatever was on screen when the lid closed is hours old by now. It was
        // neither answered nor ignored, so nothing goes on record.
        dim.cancel()
        if overlay.isVisible {
            overlay.dismiss()
            // The glass he was asking about is still due.
            if askingAboutWater { nextNudge = time.now() }
        }
        breakRetried = false
        refresh()

        // Timers stand still while the Mac sleeps, so a nudge that fell due with
        // the lid shut would come up to an hour late. However many were missed,
        // one is enough, and not the moment the lid opens. A grace already
        // running carries on: started over at every wake, it would never end on
        // a Mac that keeps dozing off.
        guard !nudgeIsInGrace else { return }
        let remaining = nextNudge.timeIntervalSince(time.now()) / 60
        // Never further off than usual, even if the clock was set back meanwhile.
        scheduleNextNudge(afterMinutes: min(max(remaining, eyeBreak.deferMinutes), nudgeIntervalMinutes))
        nudgeIsInGrace = remaining < eyeBreak.deferMinutes
    }

    // MARK: Nudging

    /// Walk MiniMe in with whatever the day currently deserves.
    func summonMiniMe() {
        // The next one goes on the clock before he says a word. This used to be
        // left to the buttons, so a nudge that another prompt talked over was
        // never answered, and was the last of the day.
        scheduleNextNudge(afterMinutes: nudgeIntervalMinutes)
        askingAboutWater = true

        let beat = Persona.hydrationBeat(goalReached: goalReached, deficitML: deficitML, now: time.now())
        let line = Persona.line(beat, deficitML: deficitML)

        var actions = [drankWater(then: nil)]

        // Past the cap there's nothing to negotiate with, so the snooze buttons
        // simply stop being offered.
        if consecutiveSnoozes < snoozeCap {
            actions.append(CharacterAction("+5 min") { [weak self] in self?.snooze(minutes: 5) })
            actions.append(CharacterAction("+10 min") { [weak self] in self?.snooze(minutes: 10) })
        }

        overlay.present(message: line, actions: actions, timeout: 30) { [weak self] in
            // Ignored rather than answered: a quiet miss, no penalty beyond
            // falling further behind pace. The next one starts afresh.
            self?.consecutiveSnoozes = 0
        }
    }

    /// Logs a glass and cheers. `next` is what else he came to ask, if anything.
    private func drankWater(then next: (() -> Void)?) -> CharacterAction {
        CharacterAction("Drank water!", isPrimary: true) { [weak self] in
            guard let self else { return }
            self.recordGlass(self.logAmountML)
            self.scheduleNextNudge(afterMinutes: self.nudgeIntervalMinutes)
            // Crossing the goal earns a victory lap; an ordinary glass just
            // gets an acknowledgement and he sees himself out.
            if self.goalReached {
                self.overlay.celebrate(message: Persona.line(.goalHit), duration: 3.5, then: next)
            } else {
                self.overlay.celebrate(message: "Logged. \(Persona.pace(deficitML: self.deficitML))",
                                       duration: 2.2, then: next)
            }
        }
    }

    // MARK: Eye breaks

    /// For the panel: zero from the moment a break is due until it's settled, and
    /// nil when none is coming, which is any that would fall outside active hours.
    var timeUntilNextBreak: TimeInterval? {
        guard isWithinActiveHours, let wait = eyeBreak.timeUntilNext else { return nil }
        if eyeBreak.isOverdue { return 0 }
        return tracker.isWithinActiveHours(time.now().addingTimeInterval(wait)) ? wait : nil
    }

    private func breakFellDue() {
        // Never talk over himself: whatever he's in the middle of, let him finish.
        guard !overlay.isVisible else {
            eyeBreak.postpone(minutes: 1)
            return
        }
        // After a whole hour it's a new break, not the last one's second chance.
        if eyeBreak.intervalIsUp { breakRetried = false }
        presentEyeBreak()
    }

    /// Ask first, dim second. The prompt *is* the warning, which is what keeps
    /// a break from swallowing whatever you were mid-way through typing.
    ///
    /// `mentioningWater` is off when he has only just thanked you for a glass.
    func presentEyeBreak(mentioningWater: Bool = true) {
        // Left due, it was asked again every 30 seconds and a prompt nobody
        // answered never left. The answer sets the real time; this one only
        // counts if another prompt takes this one's place.
        eyeBreak.postpone()

        // When a hydration nudge and a break coincide, fold them into one
        // interruption rather than two.
        let sharesWithNudge = isWithinActiveHours && !goalReached
            && nextNudge.timeIntervalSince(time.now()) <= foldMinutes * 60

        var line = Persona.breakQuestion(afterWholeInterval: eyeBreak.intervalIsUp)
        if mentioningWater, !goalReached, deficitML > 50, isWithinActiveHours {
            line += " And you're \(deficitML) ml behind."
        } else if sharesWithNudge {
            line += " And a glass of water, while you're at it."
        }

        var actions = [
            CharacterAction("Take break now", isPrimary: true) { [weak self] in self?.startEyeBreak() },
            CharacterAction("+5 min") { [weak self] in self?.snoozeBreak(5, withNudge: sharesWithNudge) },
            CharacterAction("+10 min") { [weak self] in self?.snoozeBreak(10, withNudge: sharesWithNudge) }
        ]
        if sharesWithNudge {
            scheduleNextNudge(afterMinutes: nudgeIntervalMinutes)
            // A glass answers half the question, so he goes on to the other half.
            actions.insert(drankWater { [weak self] in self?.presentEyeBreak(mentioningWater: false) }, at: 1)
        }
        askingAboutWater = sharesWithNudge

        overlay.present(message: line, actions: actions, timeout: 30) { [weak self] in
            self?.breakSkipped()
        }
    }

    private func startEyeBreak() {
        overlay.dismiss()
        consecutiveSnoozes = 0
        dim.begin(seconds: breakSeconds, message: Persona.line(.breakUnderway)) { [weak self] taken in
            guard let self else { return }
            guard taken else {
                self.breakSkipped()
                return
            }
            self.history.recordBreak(taken: true, goalML: self.dailyGoalML)
            self.breakRetried = false
            self.eyeBreak.scheduleNext(afterMinutes: self.eyeBreakIntervalMinutes)
            self.overlay.present(message: Persona.line(.breakComplete), actions: [],
                                 timeout: 3.5, onTimeout: nil)
        }
    }

    private func snoozeBreak(_ minutes: Double, withNudge: Bool) {
        overlay.dismiss()
        eyeBreak.scheduleNext(afterMinutes: minutes)
        guard withNudge else { return }
        // Water comes along three times at most, like on its own. After that only
        // the break moves, and water rests until its next hour.
        if consecutiveSnoozes < snoozeCap {
            consecutiveSnoozes += 1
            scheduleNextNudge(afterMinutes: minutes)
        } else {
            consecutiveSnoozes = 0
        }
    }

    /// How long until he asks about a break, if that is within the next few
    /// minutes. A break that would fall outside active hours isn't coming.
    private var breakComingUp: TimeInterval? {
        guard let wait = eyeBreak.timeUntilNext, wait <= foldMinutes * 60,
              tracker.isWithinActiveHours(time.now().addingTimeInterval(wait)) else { return nil }
        return wait
    }

    /// Not answered, or cut short with Esc: it comes to the same thing.
    private func breakSkipped() {
        history.recordBreak(taken: false, goalML: dailyGoalML)
        eyeBreak.scheduleNext(afterMinutes: breakRetried ? eyeBreakIntervalMinutes : 10)
        breakRetried.toggle()
        consecutiveSnoozes = 0
    }

    private func snooze(minutes: Double) {
        consecutiveSnoozes += 1
        overlay.dismiss()
        scheduleNextNudge(afterMinutes: minutes)
    }

    private func scheduleNextNudge(afterMinutes minutes: Double) {
        nextNudge = time.now().addingTimeInterval(minutes * 60)
        nudgeIsInGrace = false
        askingAboutWater = false
        nudgeTimer?.invalidate()
        nudgeTimer = time.scheduledTimer(withTimeInterval: minutes * 60, repeats: false) { [weak self] _ in
            self?.fireNudgeIfAppropriate()
        }
    }

    private func fireNudgeIfAppropriate() {
        refresh()
        // Off the clock, or already done for the day — try again next cycle
        // rather than nagging into the evening.
        guard isWithinActiveHours, !goalReached else {
            scheduleNextNudge(afterMinutes: nudgeIntervalMinutes)
            return
        }
        // On a call or away from the desk: postponed like a break, not skipped.
        guard eyeBreak.deferralReason() == nil else {
            scheduleNextNudge(afterMinutes: eyeBreak.deferMinutes)
            return
        }
        // Wait for a break that's nearly due, which will take this nudge along.
        // Looking again just after it is a safety net, should it not come.
        if let wait = breakComingUp {
            scheduleNextNudge(afterMinutes: wait / 60 + 1)
            return
        }
        summonMiniMe()
    }

    // MARK: Intake

    /// The panel's button. MiniMe has no part in it, unless it wins the day.
    func logWater(_ ml: Int? = nil) {
        let hadReached = goalReached
        recordGlass(ml ?? logAmountML)
        // Not in the middle of a call, though. The panel shows it as well.
        guard goalReached, !hadReached, !eyeBreak.isOnCall else { return }
        // Someone he was asking about a break gets the question back afterwards.
        var next: (() -> Void)?
        if overlay.isVisible, eyeBreak.isOverdue {
            next = { [weak self] in self?.presentEyeBreak(mentioningWater: false) }
        }
        overlay.celebrate(message: Persona.line(.goalHit), duration: 3.5, then: next)
    }

    private func recordGlass(_ amount: Int) {
        rolloverIfNeeded()
        consecutiveSnoozes = 0
        tracker.log(amount)
        history.recordWater(amount, goalML: dailyGoalML)
        persistToday()
        refresh()
    }

    /// Undo a mis-tap. Never goes below zero.
    func removeWater(_ ml: Int? = nil) {
        let amount = ml ?? logAmountML
        rolloverIfNeeded()
        let actual = min(amount, tracker.consumedML)
        guard actual > 0 else { return }
        tracker.log(-actual)
        history.recordWater(-actual, goalML: dailyGoalML)
        persistToday()
        refresh()
    }

    var isWithinActiveHours: Bool { tracker.isWithinActiveHours(time.now()) }

    // MARK: Derived

    private func rolloverIfNeeded() {
        guard let finished = tracker.rolloverIfNeeded(now: time.now()) else { return }
        consecutiveSnoozes = 0
        breakRetried = false
        // Freeze the finished day at its true total before the counter resets.
        history.setWater(finished.totalML, goalML: dailyGoalML, dayKey: finished.day)
        resumeDay()
    }

    /// Carries on from what the history has for the day the tracker is on. For a
    /// new day that's nothing, but a flight west, or a clock put right, leads
    /// back into one already begun.
    private func resumeDay() {
        tracker.restore(consumedML: history.waterML(on: tracker.dayKey), dayKey: tracker.dayKey, now: time.now())
    }

    private func refresh() {
        rolloverIfNeeded()
        consumedML  = tracker.consumedML
        deficitML   = tracker.deficitML(at: time.now())
        goalReached = tracker.goalReached
        streak      = history.currentStreak()

        let step = Int((tracker.progress * 4).rounded(.down))
        let clamped = min(max(step, 0), 4)
        if clamped != menuBarStep { menuBarStep = clamped }
    }

    private func persistToday() {
        defaults.set(tracker.consumedML, forKey: Keys.consumedML)
        defaults.set(tracker.dayKey, forKey: Keys.consumedDay)
    }
}
