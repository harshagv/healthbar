import AppKit
import Foundation
import Testing
@testable import Upright

/// Whether a nudge happens, and which cues it uses. Nothing here is played,
/// spoken or posted; see `CueLog`. On the main thread, as in the app: looking up
/// an `NSSound` by name is not safe from several threads at once.
@Suite("AlertManager")
@MainActor
struct AlertManagerTests {
    private let log = CueLog()
    private let alerts: AlertManager
    private let start = Date(timeIntervalSinceReferenceDate: 0)

    init() {
        alerts = log.alertManager()
        alerts.cooldown = 20
        alerts.voiceEnabled = false
        alerts.notificationEnabled = false
    }

    /// The moments, out of these seconds, at which a slouch led to a nudge.
    private func nudges(at seconds: [Double]) -> [Double] {
        seconds.filter { second in
            log.clear()
            alerts.triggerSlouchAlert(deviation: 20, now: start + second)
            return !log.cues.isEmpty
        }
    }

    // MARK: Cooldown

    @Test("the first slouch is nudged at once, and the next only after the cooldown")
    func cooldown() {
        #expect(nudges(at: [0, 0.04, 10, 19.96, 20, 20.04, 39.96, 40]) == [0, 20, 40])
    }

    @Test("a slouch that never lets up is nudged once per cooldown, not put off for ever")
    func cooldownRunsFromTheLastNudge() {
        #expect(nudges(at: Array(stride(from: 0, through: 100, by: 1))) == [0, 20, 40, 60, 80, 100])
    }

    @Test("a shorter cooldown applies to the nudge already waiting")
    func cooldownCanChange() {
        #expect(nudges(at: [0, 6]) == [0])
        alerts.cooldown = 5
        #expect(nudges(at: [7]) == [7])
    }

    @Test("resetting the cooldown lets the next slouch through straight away")
    func resetCooldown() {
        #expect(nudges(at: [0, 1]) == [0])
        alerts.resetCooldown()
        #expect(nudges(at: [2, 3]) == [2])
    }

    @Test("setting the clock back does not hold nudges up until it has caught up")
    func cooldownAfterClockSetBack() {
        #expect(nudges(at: [3600, 3601]) == [3600])
        #expect(nudges(at: [0, 1, 19, 20]) == [0, 20])
    }

    @Test("a small step back of the clock does not bring a second nudge", arguments: [0.5, 5, 19])
    func cooldownAfterSmallStepBack(step: Double) {
        #expect(nudges(at: [100, 100 - step, 101, 119, 120]) == [100, 120])
    }

    // MARK: Cues

    @Test("each cue can be switched on and off by itself", arguments: [
        (sound: true, voice: false, notification: false),
        (sound: false, voice: true, notification: false),
        (sound: false, voice: false, notification: true),
        (sound: true, voice: true, notification: true),
        (sound: false, voice: false, notification: false)
    ])
    func cueToggles(sound: Bool, voice: Bool, notification: Bool) {
        alerts.soundEnabled = sound
        alerts.voiceEnabled = voice
        alerts.notificationEnabled = notification
        alerts.triggerSlouchAlert(deviation: 20, now: start)

        #expect(log.cues.contains(.sound("Funk")) == sound)
        #expect(log.cues.contains(.speech("Sit up straight")) == voice)
        #expect(log.cues.count == [sound, voice, notification].filter { $0 }.count)
    }

    @Test("the notification says how far the head dropped, and leaves the sound to the sound cue")
    func notificationText() throws {
        alerts.soundEnabled = false
        alerts.notificationEnabled = true
        alerts.triggerSlouchAlert(deviation: 17.6, now: start)

        let cue = try #require(log.cues.first)
        guard case .notification(let title, let body, let audible) = cue else {
            Issue.record("expected a notification, got \(cue)")
            return
        }
        #expect(title == "Fix your posture")
        #expect(body.contains("18°"))
        #expect(!audible)
    }

    // MARK: Choice of sound

    @Test("every sound on offer exists, so none of them silently falls back to another",
          arguments: AlertManager.availableSounds)
    func offeredSoundsExist(name: String) {
        #expect(NSSound(named: name) != nil)
        alerts.soundName = name
        alerts.triggerSlouchAlert(deviation: 20, now: start)
        #expect(log.cues == [.sound(name)])
    }

    @Test("previewing plays the chosen sound and does not use up the next nudge")
    func preview() {
        alerts.soundName = "Glass"
        alerts.previewSound()
        #expect(log.cues == [.sound("Glass")])
        #expect(nudges(at: [0]) == [0])
    }

    @Test("a preview during the cooldown is still heard")
    func previewIgnoresCooldown() {
        #expect(nudges(at: [0]) == [0])
        log.clear()
        alerts.previewSound()
        #expect(log.cues == [.sound("Funk")])
    }
}
