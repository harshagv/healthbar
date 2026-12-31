import Foundation
import Testing
@testable import MiniMe

@MainActor
@Suite("History")
struct HistoryStoreTests {

    private static let now = SimulatedMac.date(day: 10, "12:00")

    private let defaults: ThrowawayDefaults
    private let history: HistoryStore

    init() {
        defaults = ThrowawayDefaults()
        history = HistoryStore(defaults: defaults.values, clock: { Self.now })
    }

    /// The same history, read back from disk as a relaunch would.
    private func reopen() -> HistoryStore {
        HistoryStore(defaults: defaults.values, clock: { Self.now })
    }

    private func daysAgo(_ count: Int) -> Date {
        SimulatedMac.calendar.date(byAdding: .day, value: -count, to: Self.now)!
    }

    // MARK: The week

    @Test("the chart shows the last seven days, oldest first, with empty days at zero")
    func lastSevenDays() {
        history.recordWater(1000, goalML: 5000, on: daysAgo(6))
        history.recordWater(2000, goalML: 5000, on: daysAgo(2))
        history.recordWater(3000, goalML: 5000)
        history.recordWater(9000, goalML: 5000, on: daysAgo(7))   // too old for the chart

        let week = history.lastDays(7, goalML: 5000)
        #expect(week.map(\.day) == ["2026-06-04", "2026-06-05", "2026-06-06", "2026-06-07",
                                    "2026-06-08", "2026-06-09", "2026-06-10"])
        #expect(week.map(\.waterML) == [1000, 0, 0, 0, 2000, 0, 3000])
        // The bars are placed by weekday name, so two alike would merge.
        #expect(Set(week.map(\.shortWeekday)).count == 7)
    }

    @Test("a day adds up its glasses, takes back an undone one, and never goes below zero")
    func dailyTotal() {
        history.recordWater(250, goalML: 5000)
        history.recordWater(250, goalML: 5000)
        history.recordWater(-250, goalML: 5000)
        #expect(history.lastDays(1, goalML: 5000)[0].waterML == 250)
        history.recordWater(-900, goalML: 5000)
        #expect(history.lastDays(1, goalML: 5000)[0].waterML == 0)
    }

    @Test("breaks taken and breaks skipped are counted apart")
    func breaks() {
        history.recordBreak(taken: true, goalML: 5000)
        history.recordBreak(taken: true, goalML: 5000)
        history.recordBreak(taken: false, goalML: 5000)
        let today = history.lastDays(1, goalML: 5000)[0]
        #expect(today.breaksTaken == 2)
        #expect(today.breaksSkipped == 1)
    }

    // MARK: Keeping it

    @Test("history is still there after a relaunch")
    func persists() {
        history.recordWater(1250, goalML: 5000, on: daysAgo(1))
        history.recordBreak(taken: true, goalML: 5000, on: daysAgo(1))

        let yesterday = reopen().lastDays(2, goalML: 5000)[0]
        #expect(yesterday.waterML == 1250)
        #expect(yesterday.breaksTaken == 1)
    }

    @Test("days are kept for ninety days and then dropped")
    func retention() {
        history.recordWater(100, goalML: 5000, on: daysAgo(400))
        history.recordWater(200, goalML: 5000, on: daysAgo(91))
        history.recordWater(300, goalML: 5000, on: daysAgo(89))
        history.recordWater(400, goalML: 5000)

        let kept = reopen().days.values.map(\.waterML).sorted()
        #expect(kept == [300, 400])
    }

    @Test("unreadable history is an empty history, not a crash")
    func garbage() {
        defaults.values.set(Data("not json".utf8), forKey: "minimeHistoryDays")
        let reopened = reopen()
        #expect(reopened.days.isEmpty)
        reopened.recordWater(250, goalML: 5000)
        #expect(reopen().lastDays(1, goalML: 5000)[0].waterML == 250)
    }

    // MARK: Streaks

    /// Records one total per day, ending today. Nil leaves the day out.
    private func record(_ totals: [Int?], goalML: Int = 5000) {
        for (age, total) in totals.reversed().enumerated() {
            if let total { history.recordWater(total, goalML: goalML, on: daysAgo(age)) }
        }
    }

    @Test("a streak counts the days in a row that met the goal, today included once it is won")
    func streak() {
        record([5000, 5250, 6000])
        #expect(history.currentStreak() == 3)
    }

    @Test("a day still in progress does not break a streak")
    func unfinishedToday() {
        record([5000, 5000, 750])
        #expect(history.currentStreak() == 2)
    }

    @Test("a missed day ends a streak, whether it fell short or was never logged", arguments: [4999, nil])
    func missedDay(total: Int?) {
        record([5000, 5000, total, 5000, 5000])
        #expect(history.currentStreak() == 2)
    }

    @Test("an old day is judged by the goal it had, not by today's")
    func goalInForce() {
        record([3000, 3000, nil], goalML: 3000)
        history.recordWater(100, goalML: 5000)
        #expect(history.currentStreak() == 2)
        #expect(history.lastDays(3, goalML: 5000).map(\.goalML) == [3000, 3000, 5000])
    }
}
