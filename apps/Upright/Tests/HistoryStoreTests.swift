import Foundation
import Testing
@testable import Upright

@Suite("HistoryStore")
struct HistoryStoreTests {
    private let storage = ScratchDefaults()
    private let history: HistoryStore

    init() {
        history = HistoryStore(defaults: storage.open())
    }

    /// Most tests happen in June, when no time zone changes its clocks.
    private func june(_ day: Int, _ hour: Int = 12, _ minute: Int = 0) -> Date {
        localDate(2026, 6, day, hour, minute)
    }

    // MARK: Per-day totals

    @Test("sessions on the same day are added together")
    func sameDay() throws {
        history.record(good: 60, bad: 20, slouches: 2, on: june(10, 0, 1))
        history.record(good: 30, bad: 10, slouches: 1, on: june(10, 23, 59))

        let day = try #require(history.lastDays(1, now: june(10)).first)
        #expect(day.goodSeconds == 90)
        #expect(day.badSeconds == 30)
        #expect(day.slouches == 3)
        #expect(day.sessions == 2)
        #expect(day.goodPercent == 75)
    }

    @Test("a new day starts at local midnight")
    func midnight() {
        history.record(good: 60, bad: 0, slouches: 0, on: june(10, 23, 59))
        history.record(good: 30, bad: 0, slouches: 0, on: june(11, 0, 1))
        #expect(history.lastDays(2, now: june(11)).map(\.goodSeconds) == [60, 30])
    }

    @Test("a day with nothing recorded counts as zero percent, not a crash or a hundred")
    func emptyDay() throws {
        let day = try #require(history.lastDays(1, now: june(10)).first)
        #expect(day.totalSeconds == 0)
        #expect(day.goodPercent == 0)
    }

    // MARK: Seven-day window

    @Test("the week is today and the six days before it, oldest first, empty days included")
    func week() {
        history.record(good: 1, bad: 0, slouches: 0, on: june(4))
        history.record(good: 2, bad: 0, slouches: 0, on: june(8))
        history.record(good: 3, bad: 0, slouches: 0, on: june(10))

        let week = history.lastDays(7, now: june(10, 23, 59))
        #expect(week.map(\.day) == ["2026-06-04", "2026-06-05", "2026-06-06", "2026-06-07",
                                    "2026-06-08", "2026-06-09", "2026-06-10"])
        #expect(week.map(\.goodSeconds) == [1, 0, 0, 0, 2, 0, 3])
    }

    @Test("sessions from before the week are left out of it")
    func olderThanAWeek() {
        history.record(good: 500, bad: 500, slouches: 9, on: june(3, 23, 59))
        #expect(history.lastDays(7, now: june(10, 0, 1)).allSatisfy { $0.totalSeconds == 0 })
        #expect(history.lastDays(7, now: june(9)).map(\.totalSeconds).first == 1000)
    }

    @Test("the week runs across the end of a month, a year and a leap February")
    func weekAcrossBoundaries() {
        #expect(history.lastDays(7, now: localDate(2027, 1, 2)).map(\.day)
                == ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
                    "2027-01-01", "2027-01-02"])
        #expect(history.lastDays(3, now: localDate(2028, 3, 1)).map(\.day)
                == ["2028-02-28", "2028-02-29", "2028-03-01"])
    }

    @Test("each bar in the week chart has a label of its own, or the chart would merge two days")
    func weekdayLabels() {
        #expect(Set(history.lastDays(7, now: june(10)).map(\.shortWeekday)).count == 7)
    }

    /// Only a time zone that puts its clocks forward at midnight, where one day a
    /// year has no 00:00, can fail this: `TZ=Africa/Cairo scripts/test.sh swift`.
    @Test("every day of the year is labelled with its weekday")
    func weekdayLabelsAllYear() {
        let days = history.lastDays(365, now: june(10))
        #expect(days.filter { $0.shortWeekday == $0.day }.map(\.day) == [])
        #expect(Set(days.map(\.shortWeekday)).count == 7)
    }

    // MARK: Persistence

    @Test("history is still there after the app is relaunched")
    func persistence() throws {
        history.record(good: 60, bad: 20, slouches: 2, on: june(9))
        history.record(good: 30, bad: 10, slouches: 1, on: june(10))

        let relaunched = HistoryStore(defaults: storage.open())
        let days = relaunched.lastDays(2, now: june(10))
        #expect(days.map(\.goodSeconds) == [60, 30])
        #expect(days.map(\.badSeconds) == [20, 10])
        #expect(days.map(\.slouches) == [2, 1])
        #expect(days.map(\.sessions) == [1, 1])

        relaunched.record(good: 5, bad: 0, slouches: 0, on: june(10))
        #expect(relaunched.lastDays(1, now: june(10)).first?.goodSeconds == 35)
    }

    @Test("clearing history clears what was saved too")
    func clear() {
        history.record(good: 60, bad: 20, slouches: 2, on: june(10))
        history.clear()
        #expect(history.lastDays(1, now: june(10)).first?.totalSeconds == 0)
        #expect(HistoryStore(defaults: storage.open()).days.isEmpty)
    }

    @Test("saved history that cannot be read starts empty and can be written again")
    func corruptHistory() {
        storage.open().set(Data("not json".utf8), forKey: "historyDays")
        let store = HistoryStore(defaults: storage.open())
        #expect(store.days.isEmpty)

        store.record(good: 60, bad: 0, slouches: 0, on: june(10))
        #expect(HistoryStore(defaults: storage.open()).lastDays(1, now: june(10)).first?.goodSeconds == 60)
    }
}
