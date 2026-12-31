import AppKit
import Foundation
import Testing
@testable import Upright

/// Parent of every suite that runs a whole `AppState`. Serialized because quitting
/// is announced to the entire process, so two apps must not be alive at once.
@Suite(.serialized)
@MainActor
struct RunningApp {}

extension RunningApp {

    // MARK: - From slouch to nudge

    @Suite("Monitoring")
    @MainActor
    struct Monitoring {

        @Test("does nothing with the AirPods until monitoring is started")
        func idleUntilStarted() {
            let desk = Desk()
            #expect(!desk.airPods.isStreaming)
            #expect(!desk.state.isMonitoring)
            desk.state.startMonitoring()
            #expect(desk.airPods.isStreaming)
            #expect(desk.state.isMonitoring)
        }

        @Test("asks to be calibrated first, and never nudges before that")
        func uncalibrated() {
            let desk = Desk()
            desk.state.startMonitoring()
            desk.sit(at: -40, for: 60)
            #expect(desk.nudges == 0)
            #expect(desk.counted == 0)
            #expect(desk.state.statusHeadline.contains("Calibrate"))
        }

        @Test("calibrating before the AirPods have sent anything has no effect")
        func calibrateTooEarly() {
            let desk = Desk()
            desk.state.startMonitoring()
            desk.state.calibrate()
            #expect(!desk.state.isCalibrated)
        }

        @Test("a slouch is nudged once it has lasted the hold time")
        func nudge() throws {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 60)
            #expect(desk.nudges == 0)

            // Three seconds of hold, plus a moment for the filter to follow the head.
            let delay = try #require(desk.sit(at: -30, until: { $0.nudges > 0 }))
            #expect(delay >= 3)
            #expect(delay < 3.5)
            #expect(desk.state.uprightState == .bad)
            #expect(desk.state.slouchEvents == 1)
        }

        @Test("a slouch that goes on is nudged again after each cooldown, but is still one slouch")
        func repeatedNudges() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 3.5 + 19)
            #expect(desk.nudges == 1)
            desk.sit(at: -30, for: 2)
            #expect(desk.nudges == 2)
            desk.sit(at: -30, for: 20)
            #expect(desk.nudges == 3)
            #expect(desk.state.slouchEvents == 1)
        }

        @Test("nobody is nudged once their head is back up, even if the cooldown runs out just then")
        func noNudgeAfterSittingUp() throws {
            let desk = Desk.monitoring()
            _ = try #require(desk.sit(at: -30, until: { $0.nudges == 1 }))
            desk.sit(at: -30, for: 19)   // of the 20 seconds
            desk.sit(at: 0, for: 10)
            #expect(desk.nudges == 1)
        }

        @Test("sitting up and slouching again within the cooldown counts twice but nudges once")
        func secondSlouchInCooldown() {
            let desk = Desk.monitoring()
            for _ in 0..<2 {
                desk.sit(at: -30, for: 4)
                desk.sit(at: 0, for: 4)
                #expect(desk.state.uprightState == .good)
            }
            #expect(desk.state.slouchEvents == 2)
            #expect(desk.nudges == 1)
        }

        @Test("the menu bar has a glyph for each state, and changes it only when the state changes")
        func glyph() throws {
            let desk = Desk()
            var glyphs: [String] = []
            let watching = desk.state.$menuBarSymbolName.sink { glyphs.append($0) }
            defer { watching.cancel() }

            desk.state.startMonitoring()
            desk.sit(at: 0, for: 5)
            desk.state.calibrate()
            desk.sit(at: 0, for: 5)
            desk.sit(at: -30, for: 10)
            desk.sit(at: 0, for: 5)
            desk.state.stopMonitoring()

            try #require(glyphs.count == 6)
            let paused = glyphs[0], uncalibrated = glyphs[1], good = glyphs[2], bad = glyphs[3]
            #expect(glyphs == [paused, uncalibrated, good, bad, good, paused])
            #expect(Set(glyphs).count == 4)
            // A name that is no SF Symbol would leave a hole in the menu bar.
            #expect(glyphs.allSatisfy { NSImage(systemSymbolName: $0, accessibilityDescription: nil) != nil })
        }
    }

    // MARK: - Interruptions

    /// A slouch that is still going on when the readings stop: too short to have
    /// been flagged yet, or already flagged.
    enum Slouch: String, CaseIterable, CustomTestStringConvertible {
        case unflagged, flagged
        var seconds: Double { self == .unflagged ? 2 : 10 }
        var verdictSoFar: UprightState { self == .unflagged ? .good : .bad }
        var testDescription: String { "slouch \(rawValue) when it broke off" }
    }

    @Suite("Interruptions")
    @MainActor
    struct Interruptions {

        @Test("stopping goes back to paused and stops listening to the AirPods")
        func stop() {
            let desk = Desk.monitoring()
            let paused = Desk().state
            desk.sit(at: -30, for: 10)
            desk.state.stopMonitoring()
            #expect(!desk.airPods.isStreaming)
            #expect(!desk.state.isMonitoring)
            #expect(desk.state.uprightState == .unknown)
            #expect(desk.state.statusHeadline == paused.statusHeadline)
            #expect(desk.state.menuBarSymbolName == paused.menuBarSymbolName)
        }

        @Test("a reading that turns up after stopping is ignored")
        func lateReading() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 2)
            desk.state.stopMonitoring()
            let before = desk.counted
            for _ in 0..<100 { desk.wait(Desk.frame); desk.airPods.readLate(pitch: -30) }
            #expect(desk.nudges == 0)
            #expect(desk.counted == before)
        }

        @Test("stopping and starting keeps the calibration")
        func calibrationSurvivesStop() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10)
            desk.state.stopMonitoring()
            desk.wait(3600)
            desk.state.startMonitoring()
            desk.sit(at: 0, for: 5)
            #expect(desk.state.isCalibrated)
            #expect(desk.state.uprightState == .good)
            desk.sit(at: -30, for: 5)
            #expect(desk.nudges == 1)
        }

        @Test("starting again while sitting upright brings no nudge and no slouch", arguments: Slouch.allCases)
        func uprightAfterRestart(before: Slouch) {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: before.seconds)
            desk.state.stopMonitoring()
            desk.wait(3600)
            let nudgesBefore = desk.nudges

            desk.state.startMonitoring()
            desk.sit(at: 0, for: 60)
            #expect(desk.nudges == nudgesBefore)
            #expect(desk.state.slouchEvents == 0)
        }

        @Test("a slouch after starting again has to last the whole hold time", arguments: Slouch.allCases)
        func holdAfterRestart(before: Slouch) {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: before.seconds)
            desk.state.stopMonitoring()
            desk.wait(3600)
            let nudgesBefore = desk.nudges

            desk.state.startMonitoring()
            desk.sit(at: -30, for: 2.5)
            #expect(desk.nudges == nudgesBefore)
            desk.sit(at: -30, for: 2)
            #expect(desk.nudges == nudgesBefore + 1)
        }

        @Test("putting the AirPods back in while sitting upright brings no nudge and no slouch",
              arguments: Slouch.allCases)
        func uprightAfterDisconnect(before: Slouch) async {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: before.seconds)
            let nudgesBefore = desk.nudges, slouchesBefore = desk.state.slouchEvents
            await desk.takeAirPodsOut()
            desk.wait(600)

            desk.sit(at: 0, for: 60)
            #expect(desk.nudges == nudgesBefore)
            #expect(desk.state.slouchEvents == slouchesBefore)
            #expect(desk.state.uprightState == .good)
        }

        @Test("the readings drying up does not count towards the hold time")
        func holdAcrossSilence() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 2)
            desk.wait(600)   // the Mac slept, say; nothing said the AirPods had gone
            desk.sit(at: -30, for: 2.5)
            #expect(desk.nudges == 0)
            desk.sit(at: -30, for: 2)
            #expect(desk.nudges == 1)
        }

        /// Gaps short enough to be a hiccup.
        nonisolated static let hiccups = [2.0, 5, 9]

        @Test("a slouch goes on through short gaps as one slouch, with one warning and nudges as usual",
              arguments: hiccups)
        func hiccupsWhileSlouching(gap: Double) {
            let desk = Desk.monitoring()
            var glyphs: [String] = []
            let watching = desk.state.$menuBarSymbolName.sink { glyphs.append($0) }
            defer { watching.cancel() }
            for _ in 0..<6 {
                desk.sit(at: -30, for: 20)
                desk.wait(gap)
            }
            desk.sit(at: -30, for: 1)
            #expect(desk.state.slouchEvents == 1)
            #expect(glyphs.count == 2)
            #expect(desk.nudges >= 6)
            #expect(desk.state.goodSeconds < 4)
        }

        @Test("a short gap neither counts towards the hold time nor starts it again", arguments: hiccups)
        func hiccupWhileHolding(gap: Double) throws {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 2)
            desk.wait(gap)
            desk.sit(at: -30, for: 0.5)
            #expect(desk.nudges == 0)
            desk.sit(at: -30, for: 1)
            #expect(desk.nudges == 1)
            #expect(desk.state.slouchEvents == 1)
        }

        @Test("sitting up during a short gap brings no nudge, and clears the warning as usual",
              arguments: hiccups, Slouch.allCases)
        func satUpDuringHiccup(gap: Double, before: Slouch) {
            let desk = Desk.monitoring()
            // Flagged: long enough for the cooldown to run out during the gap or
            // the recovery, which is when a nudge would come.
            desk.sit(at: -30, for: before == .flagged ? 22 : before.seconds)
            let nudgesBefore = desk.nudges, slouchesBefore = desk.state.slouchEvents
            desk.wait(gap)
            desk.sit(at: 0, for: 1.5)
            #expect(desk.state.uprightState == before.verdictSoFar)
            desk.sit(at: 0, for: 60)
            #expect(desk.nudges == nudgesBefore)
            #expect(desk.state.slouchEvents == slouchesBefore)
            #expect(desk.state.uprightState == .good)
        }

        @Test("slouching that began during a short gap has to last the whole hold time", arguments: hiccups)
        func slouchedDuringHiccup(gap: Double) {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10)
            desk.wait(gap)
            desk.sit(at: -30, for: 3)
            #expect(desk.nudges == 0)
            desk.sit(at: -30, for: 2 * Desk.frame)
            #expect(desk.nudges == 1)
        }

        @Test("readings that come in short bursts add up to a slouch")
        func bursts() {
            let desk = Desk.monitoring()
            for _ in 0..<3 {
                desk.sit(at: -30, for: 1.5)
                desk.wait(3)
            }
            #expect(desk.nudges == 1)
            #expect(desk.state.slouchEvents == 1)
        }

        @Test("a long gap is a fresh start, even in the middle of a slouch")
        func longGapWhileSlouching() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10)
            desk.wait(10)
            desk.sit(at: -30, for: 1)
            #expect(desk.state.uprightState == .good)
            desk.sit(at: -30, for: 3)
            #expect(desk.state.uprightState == .bad)
            #expect(desk.state.slouchEvents == 2)
        }

        @Test("setting the clock back does not put off the next nudge until it has caught up",
              arguments: Slouch.allCases)
        func clockSetBack(before: Slouch) {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: before.seconds)
            let nudgesBefore = desk.nudges
            desk.wait(-3600)
            desk.sit(at: -30, for: 4)
            #expect(desk.nudges == nudgesBefore + 1)
        }

        @Test("no verdict or reading outlasts the AirPods, good or bad", arguments: [0.0, -30])
        func nothingLeftOnDisconnect(pitch: Double) async {
            let desk = Desk.monitoring()
            desk.state.popoverIsOpen = true
            desk.sit(at: pitch, for: 10)
            #expect(desk.state.uprightState != .unknown)
            await desk.takeAirPodsOut()
            #expect(desk.state.uprightState == .unknown)
            #expect(desk.state.statusHeadline == "Waiting for AirPods…")
            #expect(desk.state.livePitch == 0)
            #expect(desk.state.deviation == 0)
            #expect(desk.state.isCalibrated)
        }

        @Test("a slouch after putting the AirPods back in is nudged as usual, without calibrating again")
        func slouchAfterDisconnect() async throws {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10)
            await desk.takeAirPodsOut()
            desk.wait(600)
            desk.sit(at: 0, for: 10)
            let delay = try #require(desk.sit(at: -30, until: { $0.nudges > 0 }))
            #expect(delay >= 3)
            #expect(delay < 3.5)
        }

        @Test("the slouch warning goes when the AirPods come out, as nobody is slouching any more")
        func warningClearsOnDisconnect() async {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10)
            #expect(desk.state.uprightState == .bad)
            let glyph = desk.state.menuBarSymbolName, headline = desk.state.statusHeadline
            await desk.takeAirPodsOut()
            #expect(desk.state.menuBarSymbolName != glyph)
            #expect(desk.state.statusHeadline != headline)
        }
    }

    // MARK: - Recalibration

    @Suite("Recalibration")
    @MainActor
    struct Recalibration {

        @Test("throws the old baseline away and waits for a new one")
        func forgetsBaseline() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10)
            desk.state.recalibrate()
            #expect(!desk.state.isCalibrated)
            #expect(desk.state.isMonitoring)
            #expect(desk.state.statusHeadline.contains("Calibrate"))
            let nudgesBefore = desk.nudges
            desk.sit(at: -30, for: 60)
            #expect(desk.nudges == nudgesBefore)
        }

        @Test("measures from the new pose, with nothing left over from the old one")
        func newBaseline() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10)
            desk.state.recalibrate()
            desk.sit(at: -25, for: Desk.frame)
            desk.state.calibrate()
            #expect(abs((desk.state.analyzer.baselinePitch ?? 0) + 25) < 1e-9)

            desk.sit(at: -25, for: 60)
            #expect(desk.nudges == 0)
            desk.sit(at: -50, for: 5)
            #expect(desk.nudges == 1)
        }

        @Test("the first slouch after calibrating is nudged even if there was a nudge just before")
        func cooldownStartsAfresh() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 4)
            #expect(desk.nudges == 1)
            desk.state.recalibrate()
            desk.sit(at: 0, for: 2)
            desk.state.calibrate()
            desk.sit(at: -30, for: 4)
            #expect(desk.nudges == 2)
        }
    }

    // MARK: - What gets logged

    @Suite("Session log")
    @MainActor
    struct SessionLog {
        private let week = { (desk: Desk) in desk.state.history.lastDays(7, now: desk.now) }

        @Test("monitored time is split into good and slouched")
        func goodAndBad() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 60 + Desk.frame)   // the first reading only starts the clock
            #expect(desk.state.goodSeconds == 60)
            #expect(desk.state.badSeconds == 0)

            desk.sit(at: -30, for: 30)
            #expect(desk.counted == 90)
            // Give or take the few seconds it takes to call it a slouch.
            #expect((26...30).contains(desk.state.badSeconds))
        }

        @Test("time without readings is not monitored time")
        func gaps() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10 + Desk.frame)
            desk.wait(600)
            desk.sit(at: 0, for: 10 + Desk.frame)
            #expect(desk.counted == 20)
        }

        @Test("time before calibration is not monitored time")
        func beforeCalibration() {
            let desk = Desk()
            desk.state.startMonitoring()
            desk.sit(at: 0, for: 120)
            desk.state.calibrate()
            desk.sit(at: 0, for: 10 + Desk.frame)
            #expect(desk.counted == 10)
        }

        @Test("stopping adds the session to today")
        func stopLogs() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 60)
            desk.sit(at: -30, for: 10)
            let good = desk.state.goodSeconds, bad = desk.state.badSeconds
            desk.state.stopMonitoring()

            let today = week(desk)[6]
            #expect(today.sessions == 1)
            #expect(today.goodSeconds == good)
            #expect(today.badSeconds == bad)
            #expect(today.slouches == 1)
            #expect(week(desk).dropLast().allSatisfy { $0.sessions == 0 })
        }

        @Test("a session of five seconds is logged and a shorter one is not", arguments: [
            (seconds: 5 - Desk.frame, logged: 0),
            (seconds: 5, logged: 1)
        ])
        func fiveSecondRule(seconds: Double, logged: Int) {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: seconds + Desk.frame)
            #expect(desk.counted == seconds)
            desk.state.stopMonitoring()
            #expect(week(desk)[6].sessions == logged)
        }

        @Test("a session too short to log is dropped, not carried into the next one")
        func shortSessionsDoNotAddUp() {
            let desk = Desk.monitoring()
            for _ in 0..<5 {
                desk.sit(at: 0, for: 3)
                desk.state.stopMonitoring()
                desk.wait(60)
                desk.state.startMonitoring()
            }
            desk.state.stopMonitoring()
            #expect(week(desk)[6].sessions == 0)
        }

        @Test("each stop logs its own session, once")
        func twoSessions() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10 + Desk.frame)
            desk.state.stopMonitoring()
            desk.state.stopMonitoring()
            desk.wait(3600)
            desk.state.startMonitoring()
            desk.sit(at: 0, for: 20 + Desk.frame)
            desk.state.stopMonitoring()
            #expect(week(desk)[6].sessions == 2)
            #expect(week(desk)[6].totalSeconds == 30)
        }

        @Test("recalibrating logs the session so far and starts another from zero")
        func recalibrateLogs() {
            let desk = Desk.monitoring()
            desk.sit(at: -30, for: 10 + Desk.frame)
            desk.state.recalibrate()
            #expect(week(desk)[6].sessions == 1)
            #expect(week(desk)[6].totalSeconds == 10)
            #expect(week(desk)[6].slouches == 1)
            #expect(desk.counted == 0)
            #expect(desk.state.slouchEvents == 0)
        }

        @Test("a session that runs past midnight is split between the two days")
        func acrossMidnight() {
            let desk = Desk.monitoring(at: localDate(2026, 6, 10, 23, 59))
            desk.sit(at: 0, for: 118)   // calibrating took the first two seconds
            desk.state.stopMonitoring()
            let days = week(desk).suffix(2).map { $0.totalSeconds.rounded() }
            #expect(days == [58, 60])
        }

        @Test("a session left running overnight logs each day's time under that day")
        func overnight() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 10 + Desk.frame)
            desk.wait(24 * 3600)   // AirPods away, and nobody pressed Stop
            desk.sit(at: 0, for: 20 + Desk.frame)
            desk.state.stopMonitoring()
            #expect(week(desk).suffix(2).map(\.totalSeconds) == [10, 20])
        }

        /// The seconds logged for 10 and 11 June by a session that ran this long
        /// before midnight and this long after it, and the sessions counted.
        private func logged(before: Double, after: Double) -> [DayStat] {
            let midnight = localDate(2026, 6, 11, 0)
            let desk = Desk.monitoring(at: midnight - before - 2 - 2 * Desk.frame)
            desk.sit(at: 0, for: before + Desk.frame)
            desk.sit(at: 0, for: after)
            desk.state.stopMonitoring()
            return desk.state.history.lastDays(2, now: midnight)
        }

        @Test("neither end of a session is lost for being shorter than five seconds itself", arguments: [
            (before: 3.0, after: 60.0), (60, 3), (3, 3)
        ])
        func shortEndAtMidnight(before: Double, after: Double) {
            let days = logged(before: before, after: after)
            #expect(days.map(\.totalSeconds) == [before, after])
            #expect(days.map(\.sessions) == [1, 1])
        }

        @Test("midnight does not get a session logged that is too short as a whole")
        func shortSessionAcrossMidnight() {
            #expect(logged(before: 2, after: 2).map(\.sessions) == [0, 0])
        }

        @Test("stopping the next morning logs the session under the day of its readings, and nothing for the new day")
        func stoppedNextDay() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 60 + Desk.frame)
            desk.wait(21 * 3600)
            desk.state.stopMonitoring()
            #expect(week(desk).suffix(2).map(\.totalSeconds) == [60, 0])
            #expect(week(desk).suffix(2).map(\.sessions) == [1, 0])
        }

        @Test("a day's time is in the history the next morning, before there are any new readings")
        func shownNextDay() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 60 + Desk.frame)
            desk.wait(21 * 3600)
            desk.state.popoverIsOpen = true
            #expect(week(desk).suffix(2).map(\.totalSeconds) == [60, 0])

            desk.state.stopMonitoring()
            #expect(week(desk).suffix(2).map(\.sessions) == [1, 0])
        }

        @Test("days on end without pressing Stop are logged one by one as they finish")
        func daysOnEnd() {
            let desk = Desk.monitoring(at: localDate(2026, 6, 7))
            for day in 0..<4 {
                desk.sit(at: 0, for: 60 + Desk.frame)
                #expect(week(desk).suffix(day + 1).map(\.totalSeconds) == Array(repeating: 60, count: day) + [0])
                desk.wait(localDate(2026, 6, 8 + day).timeIntervalSince(desk.now))
            }
            #expect(desk.counted == 240)
        }

        @Test("a slouch that lasts past midnight is one slouch, on the day it began")
        func slouchAcrossMidnight() {
            let desk = Desk.monitoring(at: localDate(2026, 6, 10, 23, 59))
            desk.sit(at: -30, for: 120)
            desk.state.stopMonitoring()
            #expect(week(desk).suffix(2).map(\.slouches) == [1, 0])
            #expect(week(desk)[6].badSeconds > 59)
        }

        @Test("setting the clock back to the day before loses nothing and counts nothing twice")
        func clockSetBackOverMidnight() {
            let desk = Desk.monitoring(at: localDate(2026, 6, 11, 0, 5))
            desk.sit(at: 0, for: 60 + Desk.frame)
            desk.wait(-3600)
            desk.sit(at: 0, for: 30 + Desk.frame)
            desk.state.stopMonitoring()
            let days = desk.state.history.lastDays(2, now: localDate(2026, 6, 11))
            #expect(days.map(\.totalSeconds) == [30, 60])
        }

        @Test("recalibrating drops a session too short to log")
        func recalibrateDropsShortSession() {
            let desk = Desk.monitoring()
            desk.sit(at: 0, for: 3)
            desk.state.recalibrate()
            #expect(desk.counted == 0)
            #expect(week(desk)[6].sessions == 0)
        }

        @Test("quitting logs the session, and only once though the app delegate asks for it as well")
        func quitLogs() {
            let storage = ScratchDefaults()
            let desk = Desk.monitoring(storage: storage)
            desk.sit(at: 0, for: 10 + Desk.frame)
            let saved = { HistoryStore(defaults: storage.open()).lastDays(1, now: desk.now)[0] }

            NotificationCenter.default.post(name: NSApplication.willTerminateNotification, object: nil)
            #expect(saved().sessions == 1)
            #expect(saved().totalSeconds == 10)
            desk.state.flushSessionToHistory()   // the delegate's part
            #expect(saved().sessions == 1)
        }
    }
}
