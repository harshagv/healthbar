import Foundation
import Testing
@testable import MiniMe

@MainActor
@Suite("Pacing")
struct HydrationTrackerTests {

    private var tracker = HydrationTracker(goalML: 5000, activeStartHour: 8, activeEndHour: 22,
                                           now: SimulatedMac.date(day: 10, "08:00"))

    // MARK: The schedule

    @Test("the goal is spread evenly from 08:00 to 22:00", arguments: [
        ("00:00", 0), ("07:59", 0), ("08:00", 0),
        ("08:42", 250), ("11:30", 1250), ("15:00", 2500), ("18:30", 3750),
        ("22:00", 5000), ("23:59", 5000)
    ])
    func target(time: String, millilitres: Int) {
        #expect(tracker.targetML(at: SimulatedMac.date(day: 10, time)) == millilitres)
    }

    @Test("he is behind when less has been drunk than the hour calls for, ahead when more has")
    mutating func deficit() {
        let threeInTheAfternoon = SimulatedMac.date(day: 10, "15:00")
        tracker.log(1700)
        #expect(tracker.deficitML(at: threeInTheAfternoon) == 800)
        tracker.log(1500)
        #expect(tracker.deficitML(at: threeInTheAfternoon) == -700)
    }

    @Test("a goal and hours of your own are paced the same way")
    func otherSettings() {
        let short = HydrationTracker(goalML: 2000, activeStartHour: 10, activeEndHour: 18)
        #expect(short.targetML(at: SimulatedMac.date(day: 10, "10:00")) == 0)
        #expect(short.targetML(at: SimulatedMac.date(day: 10, "14:00")) == 1000)
        #expect(short.targetML(at: SimulatedMac.date(day: 10, "18:00")) == 2000)
    }

    @Test("active hours run from 08:00 up to, but not including, 22:00", arguments: [
        ("07:59", false), ("08:00", true), ("21:59", true), ("22:00", false), ("03:00", false)
    ])
    func activeHours(time: String, active: Bool) {
        #expect(tracker.isWithinActiveHours(SimulatedMac.date(day: 10, time)) == active)
    }

    // MARK: Progress

    @Test("never goes below zero when a log is undone")
    mutating func neverNegative() {
        tracker.log(250)
        tracker.log(-400)
        #expect(tracker.consumedML == 0)
    }

    @Test("the goal is reached at the last millilitre, and progress stops at full")
    mutating func goalReached() {
        tracker.log(4999)
        #expect(!tracker.goalReached)
        tracker.log(1)
        #expect(tracker.goalReached)
        #expect(tracker.progress == 1)
        tracker.log(1000)
        #expect(tracker.progress == 1)
    }

    // MARK: Days

    @Test("the count starts again at midnight and hands back the finished day")
    mutating func rollover() {
        tracker.log(3000)
        let tooSoon = tracker.rolloverIfNeeded(now: SimulatedMac.date(day: 10, "23:59:59"))
        #expect(tooSoon == nil)
        #expect(tracker.consumedML == 3000)

        let finished = tracker.rolloverIfNeeded(now: SimulatedMac.date(day: 11, "00:00"))
        #expect(finished?.day == "2026-06-10")
        #expect(finished?.totalML == 3000)
        #expect(tracker.consumedML == 0)
        #expect(tracker.dayKey == "2026-06-11")
    }

    @Test("a launch picks up today's total but never an earlier day's")
    mutating func restore() {
        let now = SimulatedMac.date(day: 10, "08:00")
        tracker.restore(consumedML: 1750, dayKey: "2026-06-09", now: now)
        #expect(tracker.consumedML == 0)
        tracker.restore(consumedML: 1750, dayKey: "2026-06-10", now: now)
        #expect(tracker.consumedML == 1750)
    }
}
