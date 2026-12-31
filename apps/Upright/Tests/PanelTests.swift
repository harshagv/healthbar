import Foundation
import Testing
@testable import Upright

extension RunningApp {

    /// What the panel shows, and that nothing is published for it while it is shut.
    @Suite("Panel")
    @MainActor
    struct Panel {

        @Test("while the panel is closed, readings that change nothing publish nothing")
        func closedPanelIsQuiet() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 1)
            var updates = 0
            let watching = desk.state.objectWillChange.sink { updates += 1 }
            defer { watching.cancel() }
            desk.sit(at: 0, for: 60)
            #expect(updates == 0)
            #expect(desk.state.recentSamples.isEmpty)
        }

        @Test("detection and the session count carry on while the panel is closed")
        func closedPanelStillWatches() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10 + Desk.frame)
            #expect(desk.nudges == 1)
            #expect(desk.counted == 10)
        }

        @Test("an open panel follows the head")
        func openPanelIsLive() {
            let desk = Desk.monitoring()
            desk.state.popoverIsOpen = true
            desk.sit(at: -10, for: 5)
            #expect(abs(desk.state.livePitch + 10) < 0.001)
            #expect(abs(desk.state.deviation - 10) < 0.001)
            #expect(abs(desk.state.slouchFraction - 10 / 15.0) < 0.001)
        }

        @Test("the live chart takes a few points a second and keeps the last minute")
        func chart() throws {
            let desk = Desk.monitoring()
            desk.state.popoverIsOpen = true
            desk.sit(at: -10, for: 10)
            #expect((40...51).contains(desk.state.recentSamples.count))

            desk.sit(at: -10, for: 300)
            let samples = desk.state.recentSamples
            let first = try #require(samples.first), last = try #require(samples.last)
            #expect(last.t - first.t <= 60)
            #expect(last.t - first.t > 59)
            #expect(desk.state.chartXDomain == (last.t - 60)...last.t)
        }

        @Test("the live chart carries on when the clock is set back", arguments: [1.0, 3600])
        func chartAfterClockSetBack(step: Double) throws {
            let desk = Desk.monitoring()
            desk.state.popoverIsOpen = true
            desk.sit(at: 0, for: 10)
            desk.wait(-step)
            desk.sit(at: -10, for: 10)
            let times = desk.state.recentSamples.map(\.t)
            #expect(times == times.sorted())
            #expect((19...20).contains(try #require(times.last)))
            #expect((80...102).contains(times.count))
        }

        @Test("the chart starts afresh each time the panel is opened")
        func chartRestarts() {
            let desk = Desk.monitoring()
            desk.state.popoverIsOpen = true
            desk.sit(at: -10, for: 30)
            desk.state.popoverIsOpen = false
            desk.sit(at: -10, for: 30)
            desk.state.popoverIsOpen = true
            #expect(desk.state.recentSamples.isEmpty)
            desk.sit(at: -10, for: 1)
            #expect(desk.state.recentSamples.first?.t == 0)
            #expect(desk.state.chartXDomain == 0...60)
        }

        @Test("the tiles go on counting the same session after midnight")
        func tilesAcrossMidnight() {
            let desk = Desk.monitoring(at: localDate(2026, 6, 10, 23, 59))
            desk.sit(at: -30, for: 30)
            desk.sit(at: 0, for: 90 + Desk.frame)
            #expect(desk.now > localDate(2026, 6, 11, 0))
            #expect(desk.state.monitoredTimeString == "2:00")
            #expect(desk.state.slouchEvents == 1)
        }

        // MARK: Status line

        @Test("the status line calls it posture")
        func wording() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 5)
            #expect(desk.state.statusHeadline == "Good posture")
        }

        @Test("until there are readings it waits for the AirPods, whatever else is connected",
              arguments: [nil, "JBL Flip 6", "Sam's AirPods Pro"])
        func waiting(output: String?) {
            let desk = Desk(bluetoothOutput: output)
            desk.state.startMonitoring()
            #expect(desk.state.statusHeadline == "Waiting for AirPods…")
            #expect(desk.state.connectionText == "Waiting for AirPods…")

            desk.sit(at: 0, for: 1)
            #expect(desk.state.statusHeadline.contains("Calibrate"))
            #expect(desk.state.connectionText == "AirPods connected")
        }

        @Test("while paused it names the headphones that are connected")
        func pausedWithHeadphones() {
            let desk = Desk(bluetoothOutput: "Sam's AirPods Pro")
            #expect(desk.state.connectionText == "Sam's AirPods Pro connected")
            #expect(desk.state.isConnected)
        }

        @Test("without Motion access it says so, and where to allow it")
        func motionRefused() {
            let desk = Desk(airPods: RefusedAirPods())
            #expect(desk.state.statusHeadline == "Paused")
            desk.state.startMonitoring()
            #expect(desk.state.motionAccessRefused)
            #expect(desk.state.statusHeadline.contains("Motion & Fitness"))
            #expect(desk.state.connectionText == "No Motion access")
            desk.state.stopMonitoring()
            #expect(desk.state.statusHeadline == "Paused")
        }

        @Test("opening the panel notices that the readings have dried up, and the next one brings it all back",
              arguments: [0.0, -30])
        func driedUp(pitch: Double) {
            let desk = Desk.monitoring()
            desk.sit(at: pitch, for: 10)
            let verdict = desk.state.statusHeadline, glyph = desk.state.menuBarSymbolName
            let slouches = desk.state.slouchEvents, nudges = desk.nudges
            desk.wait(3600)
            desk.state.popoverIsOpen = true
            #expect(desk.state.statusHeadline == "Waiting for AirPods…")
            #expect(desk.state.connectionText == "Waiting for AirPods…")
            #expect(desk.state.uprightState == .unknown)
            #expect(desk.state.menuBarSymbolName != glyph)

            desk.sit(at: 0, for: 5)
            #expect(desk.state.statusHeadline == "Good posture")
            #expect(desk.state.connectionText == "AirPods connected")
            #expect(desk.nudges == nudges)
            desk.sit(at: pitch, for: 5)
            #expect(desk.state.statusHeadline == verdict)
            #expect(desk.state.menuBarSymbolName == glyph)
            #expect(desk.state.slouchEvents == slouches * 2)
        }

        @Test("readings that dried up before calibrating are noticed as well")
        func driedUpUncalibrated() {
            let desk = Desk()
            desk.state.startMonitoring()
            desk.sit(at: 0, for: 5)
            desk.wait(60)
            desk.state.popoverIsOpen = true
            #expect(desk.state.statusHeadline == "Waiting for AirPods…")
            desk.state.calibrate()
            #expect(desk.state.isCalibrated == false)

            desk.sit(at: 0, for: 1)
            desk.state.calibrate()
            #expect(desk.state.statusHeadline == "Good posture")
        }

        @Test("opening the panel while readings are coming in changes nothing")
        func openedMidStream() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10)
            desk.wait(1)
            desk.state.popoverIsOpen = true
            #expect(desk.state.uprightState == .bad)
            #expect(desk.state.connectionText == "AirPods connected")
            #expect(desk.airPods.timesStarted == 1)
        }

        @Test("a sensor error does not outlast monitoring")
        func errorThenStop() {
            let desk = Desk.monitoring()
            desk.airPods.fail(CocoaError(.featureUnsupported))
            #expect(desk.state.statusHeadline != "Good posture")
            desk.state.stopMonitoring()
            #expect(desk.state.statusHeadline == "Paused")
        }

        @Test("once headphone motion is available, opening the panel starts listening")
        func availableLater() {
            let airPods = FakeAirPods()
            airPods.available = false
            let desk = Desk(airPods: airPods)
            desk.state.startMonitoring()
            desk.state.popoverIsOpen = true
            #expect(desk.state.connectionText == "Headphone motion unavailable")
            desk.state.popoverIsOpen = false

            airPods.available = true
            desk.state.popoverIsOpen = true
            desk.sit(at: 0, for: 1)
            #expect(desk.state.connectionText == "AirPods connected")
            #expect(desk.state.statusHeadline.contains("Calibrate"))
        }

        // MARK: Start at login

        @Test("opening the panel picks up a login item switched off in System Settings")
        func loginItemChangedElsewhere() {
            let desk = Desk()
            desk.state.setLaunchAtLogin(true)
            #expect(desk.state.launchAtLogin)

            desk.loginItem.current = .requiresApproval
            desk.state.popoverIsOpen = true
            #expect(!desk.state.launchAtLogin)
        }

        @Test("a login item that System Settings holds back says where to allow it, until it is allowed")
        func loginItemNeedsApproval() {
            let desk = Desk()
            desk.loginItem.current = .requiresApproval
            desk.state.popoverIsOpen = true
            desk.state.setLaunchAtLogin(true)
            #expect(!desk.state.launchAtLogin)
            #expect(desk.state.loginItemError?.contains("Login Items") == true)

            desk.state.popoverIsOpen = false
            desk.loginItem.current = .enabled
            desk.state.popoverIsOpen = true
            #expect(desk.state.launchAtLogin)
            #expect(desk.state.loginItemError == nil)
        }

        @Test("the session tiles show the share of good time and minutes and seconds")
        func tiles() {
            let desk = Desk.monitoring()
            #expect(desk.state.monitoredTimeString == "0:00")

            desk.sit(at: 0, for: 65 + Desk.frame)
            #expect(desk.state.monitoredTimeString == "1:05")
            #expect(desk.state.goodUprightPercent == 100)

            desk.sit(at: -30, for: 65)
            #expect(desk.state.monitoredTimeString == "2:10")
            #expect((50...53).contains(desk.state.goodUprightPercent))
        }
    }
}
