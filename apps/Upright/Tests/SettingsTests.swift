import Foundation
import Testing
@testable import Upright

extension RunningApp {

    @Suite("Settings")
    @MainActor
    struct Settings {

        @Test("a first launch has sound and notifications on, speech and reverse detection off")
        func firstLaunch() {
            let state = Desk().state
            #expect(state.soundEnabled)
            #expect(state.notificationsEnabled)
            #expect(!state.voiceEnabled)
            #expect(!state.invert)
            #expect(AlertManager.availableSounds.contains(state.soundName))
            // Inside the sliders in the Settings panel, so none of them starts pinned.
            #expect(5...30 ~= state.threshold)
            #expect(1...10 ~= state.holdSeconds)
            #expect(5...120 ~= state.cooldown)
        }

        @Test("every setting is remembered after a relaunch")
        func persistence() {
            let storage = ScratchDefaults()
            let before = Desk(storage: storage).state
            before.threshold = 22
            before.holdSeconds = 6
            before.cooldown = 45
            before.soundEnabled = false
            before.soundName = "Glass"
            before.voiceEnabled = true
            before.notificationsEnabled = false
            before.invert = true

            let after = Desk(storage: storage).state
            #expect(after.threshold == 22)
            #expect(after.holdSeconds == 6)
            #expect(after.cooldown == 45)
            #expect(!after.soundEnabled)
            #expect(after.soundName == "Glass")
            #expect(after.voiceEnabled)
            #expect(!after.notificationsEnabled)
            #expect(after.invert)
        }

        /// Every way for a setting to come into force: changed while monitoring, or
        /// saved and picked up by the next launch.
        enum Arrival: String, CaseIterable, CustomTestStringConvertible {
            case whileMonitoring = "changed while monitoring"
            case atLaunch = "remembered from last time"
            var testDescription: String { rawValue }
        }

        private func desk(_ arrival: Arrival, with change: (AppState) -> Void) -> Desk {
            switch arrival {
            case .whileMonitoring:
                let desk = Desk.monitoring()
                change(desk.state)
                return desk
            case .atLaunch:
                let storage = ScratchDefaults()
                change(Desk(storage: storage).state)
                return Desk.monitoring(storage: storage)
            }
        }

        @Test("sensitivity decides how far the head may drop", arguments: Arrival.allCases)
        func sensitivity(arrival: Arrival) {
            let relaxed = desk(arrival) { $0.threshold = 28 }
            relaxed.sit(at: -25, for: 30)
            #expect(relaxed.nudges == 0)

            let strict = desk(arrival) { $0.threshold = 5 }
            strict.sit(at: -8, for: 5)
            #expect(strict.nudges == 1)
        }

        @Test("hold decides how long a slouch may last", arguments: Arrival.allCases)
        func hold(arrival: Arrival) throws {
            let patient = desk(arrival) { $0.holdSeconds = 8 }
            let delay = try #require(patient.sit(at: -30, until: { $0.nudges > 0 }))
            #expect(delay >= 8)
            #expect(delay < 8.5)
        }

        @Test("cooldown decides how often a slouch is nudged", arguments: Arrival.allCases)
        func cooldown(arrival: Arrival) throws {
            let desk = desk(arrival) { $0.cooldown = 5 }
            _ = try #require(desk.sit(at: -30, until: { $0.nudges == 1 }))
            #expect(desk.sit(at: -30, until: { $0.nudges == 2 }) == 5)
        }

        @Test("reverse detection swaps which way counts as slouching", arguments: Arrival.allCases)
        func reverse(arrival: Arrival) {
            let desk = desk(arrival) { $0.invert = true }
            desk.sit(at: -30, for: 30)
            #expect(desk.nudges == 0)
            desk.sit(at: 30, for: 5)
            #expect(desk.nudges == 1)
        }

        @Test("the cues a nudge uses are the ones switched on, with the sound that was picked",
              arguments: Arrival.allCases)
        func cues(arrival: Arrival) {
            let quiet = desk(arrival) {
                $0.soundEnabled = false
                $0.notificationsEnabled = false
                $0.voiceEnabled = true
            }
            quiet.sit(at: -30, for: 5)
            #expect(quiet.cues == [.speech("Sit up straight")])

            let audible = desk(arrival) {
                $0.soundName = "Glass"
                $0.notificationsEnabled = false
            }
            audible.sit(at: -30, for: 5)
            #expect(audible.cues == [.sound("Glass")])
        }
    }
}
