import Foundation
import AppKit
import AVFoundation
import UserNotifications

/// Delivers upright nudges: an in‑ear sound, an optional spoken cue, and a
/// macOS notification. A cooldown prevents alert spam while you're slouching.
final class AlertManager {

    /// macOS system sounds (from /System/Library/Sounds) offered as alert cues.
    static let availableSounds = [
        "Funk", "Glass", "Ping", "Submarine", "Hero",
        "Tink", "Sosumi", "Pop", "Purr", "Bottle", "Blow"
    ]

    var soundEnabled = true
    var voiceEnabled = false
    var notificationEnabled = true
    var cooldown: TimeInterval = 20
    var soundName = "Funk" {
        didSet { reloadSound() }
    }

    private var lastAlert: Date?
    private var sound = NSSound(named: "Funk")

    private let play: (NSSound?) -> Void
    private let speak: (AVSpeechUtterance) -> Void
    private let post: (UNNotificationRequest) -> Void

    /// The three ways out of the app are closures so the tests can see which
    /// cues a nudge uses without making one.
    init(
        play: @escaping (NSSound?) -> Void = { sound in
            sound?.stop()
            sound?.play()
        },
        speak: @escaping (AVSpeechUtterance) -> Void = { [synth = AVSpeechSynthesizer()] in
            synth.speak($0)
        },
        post: @escaping (UNNotificationRequest) -> Void = {
            UNUserNotificationCenter.current().add($0)
        }
    ) {
        self.play = play
        self.speak = speak
        self.post = post
    }

    private func reloadSound() {
        sound = NSSound(named: NSSound.Name(soundName)) ?? NSSound(named: "Funk")
    }

    /// Play the currently selected alert sound once (for previewing in settings).
    func previewSound() {
        play(sound)
    }

    func requestNotificationAuthorization() {
        // `current()` traps in a process that isn't an app bundle, which is what
        // the test runner is.
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// Reset the cooldown so the next bad-upright event alerts immediately
    /// (e.g. right after calibration).
    func resetCooldown() {
        lastAlert = nil
    }

    func triggerSlouchAlert(deviation: Double, now: Date = Date()) {
        // `abs`, or setting the clock back an hour would silence nudges for that hour.
        if let lastAlert, abs(now.timeIntervalSince(lastAlert)) < cooldown { return }
        lastAlert = now

        if soundEnabled {
            play(sound)
        }
        if voiceEnabled {
            let utterance = AVSpeechUtterance(string: "Sit up straight")
            utterance.rate = 0.5
            speak(utterance)
        }
        if notificationEnabled {
            postNotification(deviation: deviation)
        }
    }

    private func postNotification(deviation: Double) {
        let content = UNMutableNotificationContent()
        content.title = "Fix your posture"
        content.body = String(
            format: "Your head dropped %.0f° below your baseline — straighten your neck.",
            abs(deviation)
        )
        content.sound = nil   // we play our own cue
        let request = UNNotificationRequest(
            identifier: UUID().uuidString,
            content: content,
            trigger: nil
        )
        post(request)
    }
}
