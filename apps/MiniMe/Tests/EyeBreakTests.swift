import AppKit
import Testing
@testable import MiniMe

/// The sixty-minute eye break, and what follows each way of answering it.
@MainActor
@Suite("Eye breaks")
struct EyeBreakTests {

    /// A day whose five litres are already drunk. MiniMe is then silent about
    /// water, and what is seen here is the break clock alone.
    private func dayWithoutWater() -> SimulatedMac {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 20)
        mac.run(seconds: 30)
        mac.character.forget()
        return mac
    }

    /// When each prompt came, in minutes after the first.
    private func minutesAfterFirst(_ prompts: [Bubble]) -> [Double] {
        prompts.map { $0.openedAt.timeIntervalSince(prompts[0].openedAt) / 60 }
    }

    // MARK: The hour

    @Test("he asks after sixty minutes, and again sixty minutes after each break, until 22:00")
    func everySixtyMinutes() {
        let mac = dayWithoutWater()
        mac.run(until: "22:30")

        let times = mac.breakPrompts.map(\.openedAt)
        #expect(times.count == 13, "\(mac.diary)")
        #expect(times.first.map { SimulatedMac.clockFace($0).hasPrefix("09:00") } == true)
        // The hour starts when a break ends, and he looks at the clock twice a minute.
        #expect(gaps(times).allSatisfy { (60...61.5).contains($0) }, "\(gaps(times))")
        #expect(mac.today.breaksTaken == 13)
        #expect(mac.today.breaksSkipped == 0)
    }

    @Test("the panel counts down to the next break")
    func countdown() {
        let mac = dayWithoutWater()
        mac.run(until: "08:45")
        // 15.0 and not 15: given an optional Double and an integer, Swift 6.0
        // compares them as Doubles in some builds and as unlike boxes in others.
        #expect(mac.minutesToNextBreak == 15.0)
        mac.run(until: "09:05")
        #expect(mac.minutesToNextBreak.map { (55...56).contains($0) } == true)
    }

    @Test("outside active hours the panel does not count down to a break that will not come")
    func noCountdownAtNight() {
        let mac = dayWithoutWater()
        mac.run(until: "23:00")
        // No countdown, or one that runs until 08:00 at the earliest.
        #expect(mac.minutesToNextBreak.map { $0 >= 540 } ?? true,
                "at 23:00 the panel says \"Eye break in \(Int(mac.minutesToNextBreak ?? 0)) min\"")
    }

    @Test("the panel says a break is due while he asks about it and while a call holds it back")
    func dueUntilSettled() {
        let mac = dayWithoutWater()
        mac.run(until: "08:59")
        #expect(mac.panelFooter == "Eye break in 1 min")
        mac.onBreakPrompt = .ignore
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.run(seconds: 10)
        #expect(mac.panelFooter == "Eye break due")
        mac.run(minutes: 1)
        #expect(mac.panelFooter == "Eye break in 9 min")

        mac.cameraIsOn = true
        mac.run(until: "09:27")
        #expect(mac.panelFooter == "Eye break due")
    }

    @Test("the panel says a break is due while he asks about one you sent for")
    func dueWhenSentFor() {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        mac.run(until: "08:20")
        mac.clickEyeBreakInPanel()
        mac.run(seconds: 10)
        #expect(mac.panelFooter == "Eye break due")
    }

    @Test("a Mac that slept while you were out does not hold the hour back by the length of the sleep")
    func asleepWhileAway() throws {
        let mac = dayWithoutWater()
        mac.run(until: "08:20")
        mac.leaveDesk()
        mac.sleep(until: "11:00")
        mac.run(until: "11:02")             // Awake, but nobody has touched it yet.
        mac.returnToDesk()
        mac.run(until: "12:05")
        let prompt = try #require(mac.breakPrompts.first, "\(mac.diary)")
        #expect(SimulatedMac.clockFace(prompt.openedAt) >= "12:01", "\(mac.diary)")
    }

    @Test("at night, and for a break that would come after closing time, the panel gives the active hours",
          arguments: ["21:59", "23:00", "tomorrow 03:00"])
    func footerAtNight(time: String) {
        let mac = dayWithoutWater()
        mac.run(until: time)
        #expect(mac.panelFooter == "Active 08:00–22:00")
    }

    @Test("the morning's first break is an hour into the day, or into yours if you come in later",
          arguments: [("tomorrow 07:50", "09:00"), ("tomorrow 09:30", "10:30")])
    func firstBreakOfTheMorning(arrival: String, first: String) throws {
        let mac = dayWithoutWater()
        mac.run(until: "22:20")             // Still there when one falls due after closing time.
        mac.leaveDesk()
        mac.run(until: arrival)
        mac.returnToDesk()
        mac.character.forget()
        mac.run(until: "10:35")
        let prompt = try #require(mac.breakPrompts.first, "\(mac.diary)")
        // To the nearest look at the clock, which he takes every half minute.
        let opened = prompt.openedAt.timeIntervalSince(SimulatedMac.date(day: 11, first))
        #expect(abs(opened) <= 32, "\(mac.diary)")
    }

    // What landing in another time zone does, without changing it under the
    // other tests as well.
    @Test("if the morning moves during the night, the first break moves with it", arguments: [(6, "07:00"), (10, "11:00")])
    func morningMoves(opening: Int, first: String) throws {
        let mac = dayWithoutWater()
        mac.run(until: "22:40")
        mac.character.forget()
        mac.app.activeStartHour = opening
        mac.run(until: "tomorrow 11:59")
        let prompt = try #require(mac.breakPrompts.first, "\(mac.diary)")
        let opened = prompt.openedAt.timeIntervalSince(SimulatedMac.date(day: 11, first))
        #expect(abs(opened) <= 32, "\(mac.diary)")
    }

    @Test("putting off a break just before the day begins still means ten minutes")
    func snoozeIntoTheMorning() {
        let mac = SimulatedMac(launchedAt: "07:30")
        mac.run(until: "07:55")
        mac.onBreakPrompt = .snooze(10)
        mac.clickEyeBreakInPanel()
        mac.run(seconds: 30)
        mac.onBreakPrompt = .takeBreak
        mac.character.forget()
        mac.run(until: "08:07")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("a break asked for in the panel restarts the sixty minutes")
    func onRequest() {
        let mac = dayWithoutWater()
        mac.run(until: "08:30")
        mac.clickEyeBreakInPanel()
        mac.run(until: "08:32")
        #expect(mac.today.breaksTaken == 1)

        mac.character.forget()
        mac.run(until: "09:29")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        mac.run(until: "09:33")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    // MARK: Taking it

    @Test("he asks before the screen goes dark")
    func asksFirst() {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .press("Take break now", after: 9)
        mac.run(until: "08:59")
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.run(seconds: 7)
        #expect(mac.breakPrompts.map(\.buttons) == [["Take break now", "+5 min", "+10 min"]])
        #expect(mac.dimmer.dimmings.isEmpty)
        mac.run(seconds: 4)
        #expect(mac.dimmer.isActive)
    }

    @Test("a break darkens the screens for twenty seconds with one line, and counts as taken")
    func takingABreak() {
        let mac = dayWithoutWater()
        mac.run(until: "09:02")
        #expect(mac.dimmer.dimmings.map(\.seconds) == [20])
        #expect(mac.dimmer.dimmings.allSatisfy { !$0.line.isEmpty })
        #expect(!mac.dimmer.isActive)
        #expect(!mac.character.isVisible)
        #expect(mac.today.breaksTaken == 1)
        #expect(mac.today.breaksSkipped == 0)
    }

    @Test("nobody walks in while the screens are dark")
    func undisturbed() {
        let mac = dayWithoutWater()
        // Slow to answer: the twenty seconds run past the half-minute mark.
        mac.onBreakPrompt = .press("Take break now", after: 15)
        mac.run(until: "09:05")
        #expect(mac.dimmer.dimmings.count == 1)
        let intruders = mac.character.bubbles.filter { bubble in
            mac.dimmer.dimmings.contains { $0.covers(bubble.openedAt) }
        }
        #expect(intruders.isEmpty, "\(mac.diary)")
    }

    @Test("the line on the dimmed screen is one for the dimmed screen")
    func lineWhileDark() {
        let mac = dayWithoutWater()
        mac.run(until: "14:00")
        #expect(mac.dimmer.dimmings.count == 5)
        #expect(mac.dimmer.dimmings.allSatisfy { Persona.bank[.breakUnderway]?.contains($0.line) == true })
    }

    @Test("asked again after ten minutes, or sent for early, he does not claim an hour went by")
    func noHourYet() {
        for _ in 0..<20 {                   // The lines are drawn at random.
            let mac = dayWithoutWater()
            mac.run(until: "08:20")
            mac.clickEyeBreakInPanel()
            mac.onBreakPrompt = .ignore
            mac.run(until: "08:35")
            #expect(mac.breakPrompts.count == 2, "\(mac.diary)")
            #expect(mac.breakPrompts.allSatisfy { Persona.bank[.breakEntrance]?.contains($0.text) == true },
                    "\(mac.diary)")
        }
    }

    // MARK: Putting it off

    @Test("a snooze brings the question back after that long, and is not a skipped break", arguments: [5, 10])
    func snooze(minutes: Int) {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .snooze(minutes)
        mac.run(until: "09:01")
        #expect(!mac.character.isVisible)
        #expect(mac.dimmer.dimmings.isEmpty)

        mac.onBreakPrompt = .takeBreak
        mac.run(minutes: Double(minutes) + 2)
        let times = mac.breakPrompts.map(\.openedAt)
        #expect(times.count == 2, "\(mac.diary)")
        #expect(gaps(times).allSatisfy { (Double(minutes)...Double(minutes) + 1).contains($0) }, "\(gaps(times))")
        #expect(mac.today.breaksTaken == 1)
        #expect(mac.today.breaksSkipped == 0)
    }

    // MARK: Skipping it

    @Test("a prompt nobody answers leaves by itself after half a minute")
    func unanswered() {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        mac.run(until: "08:59")
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.run(seconds: 34)
        #expect(!mac.character.isVisible)
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.today.breaksSkipped == 1)
    }

    @Test("an unanswered break is offered once more after ten minutes, then the hour is forfeited")
    func unansweredTwice() throws {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        mac.run(until: "10:40")
        try expectOneRetryThenAnHoursPeace(mac)
    }

    @Test("a break skipped with Esc is offered once more after ten minutes, then the hour is forfeited")
    func skippedTwice() throws {
        let mac = dayWithoutWater()
        mac.dimmer.escAfter = 3
        mac.run(until: "10:40")
        try expectOneRetryThenAnHoursPeace(mac)
    }

    /// Prompt, retry, an hour's peace, and the next hour goes the same way.
    private func expectOneRetryThenAnHoursPeace(_ mac: SimulatedMac) throws {
        let times = minutesAfterFirst(mac.breakPrompts)
        try #require(times.count >= 4, "\(mac.diary)")
        #expect((9.5...12).contains(times[1]), "the retry came after \(times[1]) min\n\(mac.diary)")
        // The next hour may be counted from the first prompt or from the retry.
        #expect((59...75).contains(times[2]), "the next hour's prompt came after \(times[2]) min\n\(mac.diary)")
        #expect((9.5...12).contains(times[3] - times[2]), "its retry took \(times[3] - times[2]) min")
    }

    @Test("Esc ends the break early, and it is not counted as taken")
    func escape() throws {
        let mac = dayWithoutWater()
        mac.dimmer.escAfter = 3
        mac.run(until: "09:02")
        let dimming = try #require(mac.dimmer.dimmings.first)
        #expect(dimming.endedAt == dimming.startedAt.addingTimeInterval(3))
        #expect(mac.today.breaksTaken == 0)
        #expect(mac.today.breaksSkipped == 1)
    }

    @Test("the second chance starts over with a new day and when the Mac wakes", arguments: [true, false])
    func secondChanceStartsOver(overnight: Bool) {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        if overnight {
            mac.run(until: "21:20")
            mac.onBreakPrompt = .takeBreak
            mac.run(until: "21:30")
            mac.clickEyeBreakInPanel()
            mac.onBreakPrompt = .ignore
            mac.run(until: "21:59")
            mac.clickEyeBreakInPanel()      // Ignored, and its second chance falls after ten.
            mac.run(until: "tomorrow 08:59")
        } else {
            mac.run(until: "09:05")         // Ignored once.
            mac.sleep(until: "09:06")
            mac.run(until: "10:05")
        }
        mac.character.forget()
        mac.run(minutes: 15)
        #expect(mac.breakPrompts.count == 2, "\(mac.diary)")
    }

    @Test("a break sent for after midnight and ignored does not cost the morning's first one its second chance")
    func secondChanceAfterANightlyOne() {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        mac.run(until: "tomorrow 01:00")
        mac.clickEyeBreakInPanel()
        mac.run(until: "08:50")
        mac.character.forget()
        mac.run(until: "09:15")
        #expect(mac.breakPrompts.count == 2, "\(mac.diary)")
    }

    @Test("a second chance that is taken starts a fresh hour")
    func retryTaken() throws {
        let mac = dayWithoutWater()
        mac.dimmer.escAfter = 3
        mac.run(until: "09:05")
        mac.dimmer.escAfter = nil
        mac.run(until: "10:15")

        let times = minutesAfterFirst(mac.breakPrompts)
        try #require(times.count == 3, "\(mac.diary)")
        #expect((9.5...12).contains(times[1]))
        #expect((69.5...75).contains(times[2]))
        #expect(mac.today.breaksTaken == 2)
        #expect(mac.today.breaksSkipped == 1)
    }

    // MARK: Not now

    @Test("a break that falls due during a call waits until the call is over, and is not lost")
    func duringACall() {
        let mac = dayWithoutWater()
        mac.run(until: "08:50")
        mac.cameraIsOn = true
        mac.run(until: "10:40")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        #expect(mac.today.breaksSkipped == 0)

        mac.cameraIsOn = false
        mac.run(until: "10:50")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.today.breaksTaken == 1)
    }

    @Test("he does not ask an empty chair, and does ask within the hour once you are back")
    func emptyChair() {
        let mac = dayWithoutWater()
        mac.run(until: "08:40")
        mac.leaveDesk()
        mac.run(until: "11:00")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        #expect(mac.today.breaksSkipped == 0)

        mac.returnToDesk()
        mac.run(until: "12:02")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("a coffee or a few minutes' reading does not stop the clock")
    func shortPause() {
        let mac = dayWithoutWater()
        mac.run(until: "08:30")
        mac.leaveDesk()
        mac.run(until: "08:38")
        mac.returnToDesk()
        mac.run(until: "09:01")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("time away from the desk does not count towards the sixty minutes")
    func idleStopsTheClock() {
        let mac = dayWithoutWater()
        mac.run(until: "08:05")
        mac.leaveDesk()
        mac.run(until: "08:55")
        mac.returnToDesk()

        // Five minutes at the screen before, so nothing is due soon after. The
        // clock stopped ten minutes in, at 08:15, which leaves 45 to run.
        mac.run(until: "09:35")
        #expect(mac.breakPrompts.isEmpty, "\(mac.diary)")
        mac.run(until: "09:57")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("a call without touching the keyboard is not time away: the break comes within five minutes of its end",
          arguments: ["09:20", "10:00", "11:37"])
    func handsOffCall(callEnds: String) throws {
        let mac = dayWithoutWater()
        mac.run(until: "08:30")
        mac.cameraIsOn = true
        mac.leaveDesk()                     // The keyboard, that is.
        mac.run(until: callEnds)
        #expect(mac.breakPrompts.isEmpty, "\(mac.diary)")
        mac.cameraIsOn = false
        mac.returnToDesk()
        mac.run(minutes: 5.5)
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.today.breaksTaken == 1)
    }

    @Test("a short call without touching the keyboard counts towards the sixty minutes")
    func handsOffCallWithinTheHour() {
        let mac = dayWithoutWater()
        mac.run(until: "08:10")
        mac.cameraIsOn = true
        mac.leaveDesk()
        mac.run(until: "08:50")
        mac.cameraIsOn = false
        mac.returnToDesk()
        mac.run(until: "08:59")
        #expect(mac.breakPrompts.isEmpty, "\(mac.diary)")
        mac.run(until: "09:01")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("walking off after a call is time away again")
    func awayAfterACall() {
        let mac = dayWithoutWater()
        mac.run(until: "08:05")
        mac.leaveDesk()
        mac.cameraIsOn = true
        mac.run(until: "08:30")
        mac.cameraIsOn = false
        mac.run(until: "09:30")             // An hour on which the clock stands still.
        mac.returnToDesk()
        mac.run(until: "09:59")
        #expect(mac.breakPrompts.isEmpty, "\(mac.diary)")
        mac.run(until: "10:01")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }

    @Test("a prompt that was up when the lid closed is gone when it opens, and is not held against you")
    func lidClosedOnAPrompt() {
        let mac = dayWithoutWater()
        mac.onBreakPrompt = .ignore
        mac.run(until: "08:59")
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.sleep(until: "11:00")
        mac.run(seconds: 3)
        #expect(!mac.character.isVisible)
        mac.run(until: "11:59")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.today.breaksSkipped == 0)
    }

    @Test("a break the lid closed on is over when it opens, neither taken nor skipped")
    func lidClosedOnABreak() {
        let mac = dayWithoutWater()
        mac.run(until: "09:00:10")
        #expect(mac.dimmer.isActive)
        mac.sleep(until: "11:00")
        #expect(!mac.dimmer.isActive)
        mac.run(until: "11:59")
        #expect(mac.today.breaksTaken == 0)
        #expect(mac.today.breaksSkipped == 0)
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        mac.run(until: "12:01")
        #expect(mac.breakPrompts.count == 2, "\(mac.diary)")
    }

    // MARK: The keyboard

    /// Another app that is running. Only looked at: nothing is activated here.
    private func otherApps(_ count: Int) throws -> [NSRunningApplication] {
        let others = NSWorkspace.shared.runningApplications.filter { $0 != .current && !$0.isTerminated }
        try #require(others.count >= count)
        return Array(others.prefix(count))
    }

    /// Told to this process alone, like a wake.
    private func announceInFront(_ app: NSRunningApplication) {
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
                                                   userInfo: [NSWorkspace.applicationUserInfoKey: app])
    }

    @Test("after a break the keyboard goes back to whoever had it, unless that was MiniMe or you are elsewhere")
    func keyboard() throws {
        let app = try otherApps(1)[0]
        #expect(KeyboardLoan(from: app).owner(stillOurs: true) == app)
        #expect(KeyboardLoan(from: app).owner(stillOurs: false) == nil)
        #expect(KeyboardLoan(from: .current).owner(stillOurs: true) == nil)
        #expect(KeyboardLoan(from: nil).owner(stillOurs: true) == nil)
    }

    @Test("change apps during a break and skip it: the keyboard goes to the app you changed to")
    func keyboardFollowsYou() throws {
        let apps = try otherApps(2)
        let loan = KeyboardLoan(from: apps[0])
        announceInFront(.current)           // The dimmed screen takes over,
        #expect(loan.owner(stillOurs: true) == apps[0])
        announceInFront(apps[1])            // you switch away from it,
        announceInFront(.current)           // and come back to click Skip.
        #expect(loan.owner(stillOurs: true) == apps[1])
    }

    // MARK: Waking

    @Test("waking the Mac starts the sixty minutes again")
    func wakingRestarts() {
        let mac = dayWithoutWater()
        mac.run(until: "08:50")
        mac.sleep(until: "11:00")
        mac.run(until: "11:59")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        mac.run(until: "12:01")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
    }
}
