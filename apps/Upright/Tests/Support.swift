import AVFoundation
import CoreAudio
import CoreMotion
import Foundation
import ServiceManagement
import UserNotifications
@testable import Upright

// Stand-ins for everything Upright touches outside its own process: AirPods,
// the clock, saved settings, the audio output, the login item, and the sound,
// speech and notification cues.

/// AirPods that exist only in memory. Every call that would reach the sensors is
/// overridden, so no Motion permission prompt can appear.
class FakeAirPods: CMHeadphoneMotionManager {
    /// Fixed, so that it isn't the test runner's own permission that counts.
    override class func authorizationStatus() -> CMAuthorizationStatus { .authorized }

    var available = true
    private(set) var timesStarted = 0
    private var handler: DeviceMotionHandler?
    private var lastHandler: DeviceMotionHandler?
    private weak var listener: CMHeadphoneMotionManagerDelegate?

    var isStreaming: Bool { handler != nil }

    override var delegate: CMHeadphoneMotionManagerDelegate? {
        get { listener }
        set { listener = newValue }
    }
    override var isDeviceMotionAvailable: Bool { available }

    override func startDeviceMotionUpdates(to queue: OperationQueue,
                                           withHandler handler: @escaping DeviceMotionHandler) {
        timesStarted += 1
        self.handler = handler
        lastHandler = handler
    }
    override func stopDeviceMotionUpdates() { handler = nil }

    /// One sensor reading. Goes nowhere unless the app is listening.
    func read(pitch degrees: Double) { handler?(FakeMotion(pitch: degrees), nil) }
    /// A reading that was already in the main queue when the app stopped listening,
    /// which Core Motion delivers all the same.
    func readLate(pitch degrees: Double) { lastHandler?(FakeMotion(pitch: degrees), nil) }
    func fail(_ error: Error) { handler?(nil, error) }
    func disconnect() { listener?.headphoneMotionManagerDidDisconnect?(self) }
}

/// AirPods whose readings the user doesn't let Upright have. Core Motion says so
/// nowhere but in the status: there is no error, and never a reading.
final class RefusedAirPods: FakeAirPods {
    override class func authorizationStatus() -> CMAuthorizationStatus { .denied }
}

/// A login item that exists only in memory, and that can be switched off behind
/// the app's back, as in System Settings.
final class FakeLoginItem: SMAppService {
    var current = SMAppService.Status.notRegistered
    override var status: SMAppService.Status { current }

    override func register() throws {
        if current == .requiresApproval { throw CocoaError(.userCancelled) }
        current = .enabled
    }
    override func unregister() throws { current = .notRegistered }
}

private final class FakeMotion: CMDeviceMotion {
    private let fixed: CMAttitude
    init(pitch degrees: Double) {
        fixed = FakeAttitude(pitch: degrees)
        super.init()
    }
    required init?(coder: NSCoder) { nil }
    override var attitude: CMAttitude { fixed }
}

private final class FakeAttitude: CMAttitude {
    private let radians: Double
    init(pitch degrees: Double) {
        radians = degrees * .pi / 180
        super.init()
    }
    required init?(coder: NSCoder) { nil }
    override var pitch: Double { radians }
}

/// A date by the local clock, which is what history goes by. Spelled out as
/// Gregorian because that need not be the calendar this Mac is set to.
func localDate(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12, _ minute: Int = 0) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    return calendar.date(
        from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
}

/// Settings storage of a test's own, deleted along with it. It lives in the
/// temporary directory: a suite name that is an absolute path is a file there,
/// where a plain name would leave one behind in ~/Library/Preferences.
final class ScratchDefaults {
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("UprightTests-\(UUID().uuidString)")
    private var suite: String { directory.appendingPathComponent("defaults").path }

    init() {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    /// A new handle on the same storage, which is what the next launch opens.
    func open() -> UserDefaults { UserDefaults(suiteName: suite)! }

    deinit {
        open().removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: directory)
    }
}

/// What a nudge did, in place of doing it.
enum Cue: Equatable {
    case sound(String)
    case speech(String)
    case notification(title: String, body: String, audible: Bool)
}

final class CueLog {
    private(set) var cues: [Cue] = []
    func clear() { cues = [] }

    func alertManager() -> AlertManager {
        AlertManager(
            play: { self.cues.append(.sound($0?.name ?? "none")) },
            speak: { self.cues.append(.speech($0.speechString)) },
            post: {
                self.cues.append(.notification(title: $0.content.title, body: $0.content.body,
                                               audible: $0.content.sound != nil))
            }
        )
    }
}

/// Someone at their desk with AirPods in and Upright running. The app is the real
/// `AppState`; time only moves when a test moves it.
@MainActor
final class Desk {
    /// The app hears from the AirPods 16 times a second here. The real ones send
    /// about 25, but a sixteenth is exact in binary, so durations add up exactly
    /// and can be compared with `==`.
    nonisolated static let frame = 1.0 / 16

    /// Midday, so an hour or two of pretend time stays inside one calendar day
    /// whatever time zone the tests run in.
    nonisolated static let midday = localDate(2026, 6, 10)

    let airPods: FakeAirPods
    let loginItem = FakeLoginItem()
    let storage: ScratchDefaults
    let state: AppState
    private let log = CueLog()
    private let clock: Clock

    private final class Clock {
        var now: Date
        init(_ now: Date) { self.now = now }
    }

    init(storage: ScratchDefaults = ScratchDefaults(), at start: Date = Desk.midday,
         airPods: FakeAirPods = FakeAirPods(), bluetoothOutput: String? = nil) {
        let clock = Clock(start), log = log
        self.clock = clock
        self.airPods = airPods
        self.storage = storage
        state = AppState(
            defaults: storage.open(),
            clock: { clock.now },
            makeMotionManager: { airPods },
            makeAlerts: { log.alertManager() },
            makeAudio: {
                AudioDeviceMonitor(currentOutput: {
                    bluetoothOutput.map { ($0, kAudioDeviceTransportTypeBluetooth) }
                        ?? ("MacBook Pro Speakers", kAudioDeviceTransportTypeBuiltIn)
                })
            },
            loginItem: loginItem
        )
    }

    /// Monitoring, and calibrated with the head level at 0°.
    static func monitoring(storage: ScratchDefaults = ScratchDefaults(), at start: Date = Desk.midday) -> Desk {
        let desk = Desk(storage: storage, at: start)
        desk.state.startMonitoring()
        desk.sit(at: 0, for: 2)
        desk.state.calibrate()
        return desk
    }

    var now: Date { clock.now }

    /// Every sound, spoken line and notification so far.
    var cues: [Cue] { log.cues }

    /// How often the user has been nudged. Every nudge makes a sound by default.
    var nudges: Int {
        cues.filter { if case .sound = $0 { true } else { false } }.count
    }

    /// The seconds this session has counted so far, good and bad.
    var counted: Double { state.goodSeconds + state.badSeconds }

    /// Hold the head at `pitch` degrees; negative is down.
    func sit(at pitch: Double, for seconds: Double) {
        for _ in 0..<Int((seconds / Desk.frame).rounded()) {
            clock.now += Desk.frame
            airPods.read(pitch: pitch)
        }
    }

    /// As `sit(at:for:)`, but until something happens. Returns how long that took,
    /// or nil if it hadn't happened after a minute.
    func sit(at pitch: Double, until happened: (Desk) -> Bool) -> Double? {
        let start = now
        while now.timeIntervalSince(start) < 60 {
            sit(at: pitch, for: Desk.frame)
            if happened(self) { return now.timeIntervalSince(start) }
        }
        return nil
    }

    /// Time passes and the AirPods say nothing.
    func wait(_ seconds: Double) { clock.now += seconds }

    func takeAirPodsOut() async {
        airPods.disconnect()
        // The news travels by way of the main queue. A few turns of it, so that
        // whatever the app does in response has happened too.
        for _ in 0..<3 {
            await withCheckedContinuation { done in
                DispatchQueue.main.async { done.resume() }
            }
        }
    }
}
