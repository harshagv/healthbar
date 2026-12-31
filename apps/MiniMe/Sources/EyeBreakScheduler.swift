import AppKit
import CoreGraphics
import CoreMediaIO

/// The 60-minute eye-break clock.
///
/// Deliberately conservative about *when* it's allowed to interrupt: outside
/// active hours, while you're away, or while the camera is live, the break is
/// pushed rather than fired. Pushing instead of skipping means a day spent in
/// meetings still ends with breaks taken, just later.
final class EyeBreakScheduler {

    var intervalMinutes: Double = 60
    var activeStartHour = 8
    var activeEndHour = 22
    /// Away this long and the clock stops — a break you weren't there for is
    /// worse than useless, because it resets the cycle for no benefit.
    var idlePauseMinutes: Double = 10
    /// How long to wait before re-checking when something defers a break.
    var deferMinutes: Double = 5

    /// The break is owed: being asked about, or held back by a call. Until an
    /// answer sets the next one, `timeUntilNext` only says when to look again.
    private(set) var isOverdue = false
    /// It is owed because a whole interval went by, as opposed to a snooze, a
    /// second chance or a click in the panel.
    private(set) var intervalIsUp = false

    /// Fired when a break is genuinely due. The owner decides what to show.
    var onDue: (() -> Void)?

    private let time: TimeSource
    private let secondsIdle: () -> TimeInterval
    private let cameraInUse: () -> Bool

    private var timer: Timer?
    private var nextDue: Date?
    private var waitsWholeInterval = false
    private var lastCheck = Date.distantPast
    private var wakeObserver: NSObjectProtocol?

    init(time: TimeSource = TimeSource(),
         secondsIdle: @escaping () -> TimeInterval = EyeBreakScheduler.systemSecondsIdle,
         cameraInUse: @escaping () -> Bool = EyeBreakScheduler.systemCameraInUse) {
        self.time = time
        self.secondsIdle = secondsIdle
        self.cameraInUse = cameraInUse
    }

    var timeUntilNext: TimeInterval? {
        guard let nextDue else { return nil }
        return max(0, nextDue.timeIntervalSince(time.now()))
    }

    func start() {
        lastCheck = time.now()
        scheduleNext(afterMinutes: intervalMinutes)

        // Waking from sleep restarts the cycle rather than firing instantly —
        // opening the lid shouldn't be greeted by a black screen.
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            // Or the whole sleep would count as time away, on top of the hour.
            self.lastCheck = self.time.now()
            self.scheduleNext(afterMinutes: self.intervalMinutes)
        }

        timer?.invalidate()
        timer = time.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            self?.check()
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        if let wakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver)
        }
        wakeObserver = nil
        nextDue = nil
    }

    func scheduleNext(afterMinutes minutes: Double) {
        nextDue = time.now().addingTimeInterval(minutes * 60)
        waitsWholeInterval = minutes >= intervalMinutes
        isOverdue = false
        intervalIsUp = false
    }

    /// Ask again in a while, about the same break.
    func postpone(minutes: Double? = nil) {
        nextDue = time.now().addingTimeInterval((minutes ?? deferMinutes) * 60)
        waitsWholeInterval = false
        isOverdue = true
    }

    // MARK: Gating

    private func check() {
        pauseWhileAway()
        guard let due = nextDue else { return }

        // Nothing is owed at night. The hour starts over at every look, so the
        // first break is an hour into the day, wherever that day begins.
        guard isWithinActiveHours else {
            if waitsWholeInterval || time.now() >= due { scheduleNext(afterMinutes: intervalMinutes) }
            return
        }
        guard time.now() >= due else { return }

        isOverdue = true
        if waitsWholeInterval { intervalIsUp = true }

        if deferralReason() != nil {
            postpone()
            return
        }

        onDue?()
    }

    /// Time away from the desk doesn't count towards the hour, so what went by
    /// since the last look goes back on the clock. Hands off the keyboard during
    /// a call isn't away: those eyes are on the screen.
    private func pauseWhileAway() {
        let sinceLastCheck = time.now().timeIntervalSince(lastCheck)
        lastCheck = time.now()
        guard secondsIdle() > idlePauseMinutes * 60, !isOnCall, sinceLastCheck > 0,
              isWithinActiveHours, let due = nextDue else { return }
        nextDue = due.addingTimeInterval(sinceLastCheck)
    }

    private var isWithinActiveHours: Bool {
        let hour = Calendar.current.component(.hour, from: time.now())
        return hour >= activeStartHour && hour < activeEndHour
    }

    /// Non-nil when something is due but must not interrupt right now. Hydration
    /// nudges ask this too, so a call holds back both.
    func deferralReason() -> String? {
        if !isWithinActiveHours { return "outside active hours" }
        if secondsIdle() > idlePauseMinutes * 60 { return "away from the keyboard" }
        if isOnCall { return "camera is live" }
        return nil
    }

    var isOnCall: Bool { cameraInUse() }

    static func systemSecondsIdle() -> TimeInterval {
        guard let any = CGEventType(rawValue: ~0) else { return 0 }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
    }

    /// A call in progress is the main thing worth deferring for. macOS exposes
    /// no public "screen is being shared" signal, so the camera stands in for
    /// it — it catches the meeting case, which is the one that actually hurts.
    ///
    /// Not `AVCaptureDevice.isInUseByAnotherApplication`: despite the name it
    /// only reports *exclusive* access, and call apps share the camera, so it
    /// stayed false through every meeting. CoreMediaIO knows whether a camera is
    /// running for anyone. All of them are asked, since a call need not use the
    /// default one. Reading this opens nothing and prompts for nothing.
    static func systemCameraInUse() -> Bool {
        var address = CMIOObjectPropertyAddress(
            mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyDevices),
            mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
            mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
        let system = CMIOObjectID(kCMIOObjectSystemObject)
        var size: UInt32 = 0
        var used: UInt32 = 0
        guard CMIOObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return false }
        var cameras = [CMIOObjectID](repeating: 0, count: Int(size) / MemoryLayout<CMIOObjectID>.size)
        guard CMIOObjectGetPropertyData(system, &address, 0, nil, size, &used, &cameras) == noErr else { return false }

        address.mSelector = CMIOObjectPropertySelector(kCMIODevicePropertyDeviceIsRunningSomewhere)
        return cameras.contains { camera in
            var running: UInt32 = 0
            let status = CMIOObjectGetPropertyData(camera, &address, 0, nil,
                                                   UInt32(MemoryLayout<UInt32>.size), &used, &running)
            return status == noErr && running != 0
        }
    }
}
