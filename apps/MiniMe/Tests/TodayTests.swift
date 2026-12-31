import Combine
import Foundation
import Testing
@testable import MiniMe

/// What the panel and the menu bar show, through a day and a relaunch.
@MainActor
@Suite("Today's water")
struct TodayTests {

    @Test("a first launch aims for five litres, 250 ml at a time, from 08:00 to 22:00")
    func firstLaunch() {
        let mac = SimulatedMac()
        #expect(mac.app.dailyGoalML == 5000)
        #expect(mac.app.logAmountML == 250)
        #expect(mac.app.activeStartHour == 8)
        #expect(mac.app.activeEndHour == 22)
        #expect(mac.app.consumedML == 0)
        #expect(mac.app.streak == 0)
        #expect(!mac.app.speechEnabled)
    }

    @Test("the panel's buttons add a glass and take one back, in the history too")
    func logAndUndo() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 2)
        #expect(mac.app.consumedML == 500)
        #expect(mac.today.waterML == 500)

        mac.app.removeWater()
        #expect(mac.app.consumedML == 250)
        #expect(mac.today.waterML == 250)
    }

    @Test("undoing more than was drunk stops at zero")
    func undoAtZero() {
        let mac = SimulatedMac()
        mac.app.logWater(100)
        mac.app.removeWater()
        #expect(mac.app.consumedML == 0)
        mac.app.removeWater()
        #expect(mac.app.consumedML == 0)
        #expect(mac.today.waterML == 0)
    }

    @Test("the panel's deficit keeps up with the clock on its own")
    func deficitFollowsTheClock() {
        let mac = SimulatedMac()
        #expect(mac.app.deficitML == 0)
        mac.run(until: "11:30")
        #expect(mac.app.deficitML == 1250)
        mac.logInPanel(glasses: 2)
        #expect(mac.app.deficitML == 750)
    }

    @Test("the panel's headline says how far behind or ahead you are, never how much is left", arguments: [
        ("12:00", 0, "1429 ml behind schedule."),
        ("12:00", 8, "571 ml ahead of schedule."),
        ("11:30", 5, "Right on pace.")
    ])
    func headline(time: String, glasses: Int, says: String) {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: glasses)
        mac.run(until: time)
        #expect(MenuContentView(state: mac.app).paceLine == says)
    }

    @Test("the panel's headline knows when the goal is met and when he is off the clock")
    func headlineOffTheClock() {
        let mac = SimulatedMac()
        mac.run(until: "22:10")
        #expect(MenuContentView(state: mac.app).paceLine.contains("off the clock"))
        mac.logInPanel(glasses: 20)
        #expect(MenuContentView(state: mac.app).paceLine.contains("Goal hit"))
    }

    @Test("a glass is 0.25 L in the panel, and whole tenths stay short", arguments: [
        (0, "0.0 L"), (250, "0.25 L"), (500, "0.5 L"), (750, "0.75 L"), (1000, "1.0 L"), (4750, "4.75 L"), (5000, "5.0 L")
    ])
    func litres(ml: Int, says: String) {
        #expect(MenuContentView(state: SimulatedMac().app).litres(ml) == says)
    }

    @Test("moving the goal re-judges the day on the spot")
    func movingTheGoal() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 8)
        #expect(!mac.app.goalReached)
        mac.app.dailyGoalML = 2000
        #expect(mac.app.goalReached)
        #expect(mac.app.menuBarStep == 4)
        mac.app.dailyGoalML = 8000
        #expect(!mac.app.goalReached)
        #expect(mac.app.menuBarStep == 1)
    }

    // MARK: The menu bar

    @Test("a day of twenty glasses redraws the menu-bar ring four times, once per quarter")
    func quarterSteps() {
        let mac = SimulatedMac()
        var steps: [Int] = []
        let watching = mac.app.$menuBarStep.dropFirst().sink { steps.append($0) }
        for glass in 1...20 {
            mac.logInPanel(glasses: 1)
            mac.run(minutes: 40)
            #expect(mac.app.menuBarStep == glass * 250 / 1250)
        }
        watching.cancel()
        #expect(steps == [1, 2, 3, 4])
    }

    @Test("the ring stays full past the goal, and steps back when a glass is taken back")
    func ringAtTheEnds() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 26)
        #expect(mac.app.menuBarStep == 4)
        mac.app.removeWater(1500)
        #expect(mac.app.menuBarStep == 4)
        mac.app.removeWater()
        #expect(mac.app.menuBarStep == 3)
    }

    // MARK: Quitting and coming back

    @Test("a relaunch on the same day carries on where you left off")
    func relaunchSameDay() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 6)
        mac.relaunch(at: "13:00")
        #expect(mac.app.consumedML == 1500)
        #expect(mac.app.menuBarStep == 1)
        #expect(mac.app.deficitML == mac.deficit(at: mac.clock.now, drunk: 1500))
        #expect(mac.today.waterML == 1500)
    }

    @Test("a relaunch the next day starts from zero and leaves yesterday in the history")
    func relaunchNextDay() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 6)
        mac.relaunch(at: "tomorrow 07:30")
        #expect(mac.app.consumedML == 0)
        #expect(mac.app.menuBarStep == 0)
        #expect(mac.app.history.lastDays(2, goalML: 5000).map(\.waterML) == [1500, 0])
    }

    @Test("settings survive a relaunch")
    func settingsSurvive() {
        let mac = SimulatedMac()
        mac.app.dailyGoalML = 6000
        mac.app.logAmountML = 330
        mac.app.activeStartHour = 9
        mac.app.activeEndHour = 20
        mac.relaunch(at: "09:00")
        #expect(mac.app.dailyGoalML == 6000)
        #expect(mac.app.logAmountML == 330)
        #expect(mac.app.activeStartHour == 9)
        #expect(mac.app.activeEndHour == 20)
    }

    // MARK: Midnight

    @Test("at midnight the count resets, the ring empties and the day is filed under its own date")
    func midnight() {
        let mac = SimulatedMac(launchedAt: "22:30")
        mac.logInPanel(glasses: 12)
        mac.run(until: "23:59")
        #expect(mac.app.consumedML == 3000)
        #expect(mac.app.menuBarStep == 2)

        mac.run(until: "tomorrow 00:01")
        #expect(mac.app.consumedML == 0)
        #expect(mac.app.menuBarStep == 0)
        #expect(mac.app.history.lastDays(2, goalML: 5000).map(\.waterML) == [3000, 0])
    }

    @Test("a glass logged seconds after midnight counts for the new day")
    func glassJustAfterMidnight() {
        // The app looks at the date once a minute, here at half past each one,
        // so at ten past midnight it has not noticed yet.
        let mac = SimulatedMac(launchedAt: "23:00:30")
        mac.run(until: "23:59:50")
        mac.logInPanel(glasses: 1)
        mac.run(until: "tomorrow 00:00:10")
        mac.logInPanel(glasses: 2)
        #expect(mac.app.consumedML == 500)
        #expect(mac.app.history.lastDays(2, goalML: 5000).map(\.waterML) == [250, 500])
    }

    @Test("a Mac that slept through midnight wakes up to a fresh day")
    func sleptThroughMidnight() {
        let mac = SimulatedMac(launchedAt: "22:30")
        mac.logInPanel(glasses: 8)
        mac.sleep(until: "tomorrow 08:30")
        mac.run(minutes: 1)
        #expect(mac.app.consumedML == 0)
        #expect(mac.app.deficitML == mac.deficit(at: mac.clock.now, drunk: 0))
        #expect(mac.app.history.lastDays(2, goalML: 5000).map(\.waterML) == [2000, 0])
    }

    @Test("opened right after the Mac wakes, the panel is already on the new day")
    func panelAfterWaking() {
        let mac = SimulatedMac(launchedAt: "22:30")
        mac.logInPanel(glasses: 20)
        mac.sleep(until: "tomorrow 07:58")
        #expect(mac.app.consumedML == 0)
        #expect(!mac.app.goalReached)
    }

    @Test("opening the panel brings its numbers up to date")
    func openingThePanel() {
        let mac = SimulatedMac()
        mac.run(until: "11:30:50")
        mac.app.popoverIsOpen = true
        #expect(mac.app.deficitML == mac.deficit(at: mac.clock.now, drunk: 0))
        mac.clock.sleep(until: SimulatedMac.date(day: 10, "12:00"))     // Not a sleep: a clock put forward.
        mac.app.popoverIsOpen = false
        mac.app.popoverIsOpen = true
        #expect(mac.app.deficitML == mac.deficit(at: mac.clock.now, drunk: 0))
    }

    // What a flight west does, too.
    @Test("a clock put back past midnight leads back into the day before, with its water and its streak",
          arguments: [true, false])
    func backIntoYesterday(relaunching: Bool) {
        let mac = SimulatedMac(launchedAt: "22:30")
        mac.logInPanel(glasses: 20)
        mac.run(until: "tomorrow 00:20")
        mac.logInPanel(glasses: 2)
        #expect(mac.app.consumedML == 500)

        mac.clock.setBack(minutes: 180)
        if relaunching { mac.relaunch(at: "21:21") } else { mac.run(minutes: 1) }
        #expect(mac.app.consumedML == 5000)
        #expect(mac.app.streak == 1)
        mac.logInPanel(glasses: 1)

        mac.run(until: "tomorrow 00:01")
        #expect(mac.app.consumedML == 500)
        #expect(mac.app.streak == 1)
        #expect(mac.app.history.lastDays(2, goalML: 5000).map(\.waterML) == [5250, 500])
    }

    @Test("the streak grows with each day won, waits through a day in progress and restarts after a miss")
    func streakOverDays() {
        let mac = SimulatedMac()
        func nextMorning() {
            mac.sleep(until: "tomorrow 08:00")
            mac.run(minutes: 1)
        }
        mac.logInPanel(glasses: 20)
        #expect(mac.app.streak == 1)

        nextMorning()
        #expect(mac.app.streak == 1)
        mac.logInPanel(glasses: 20)
        #expect(mac.app.streak == 2)

        nextMorning()
        mac.logInPanel(glasses: 3)          // This one falls short …
        #expect(mac.app.streak == 2)        // … but is not over yet.

        nextMorning()
        #expect(mac.app.streak == 0)
        mac.logInPanel(glasses: 20)
        #expect(mac.app.streak == 1)
    }
}
