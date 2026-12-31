import Foundation
import Testing
@testable import MiniMe

/// The hourly nudge, and what follows each way of answering it.
@MainActor
@Suite("Water nudges")
struct WaterNudgeTests {

    /// A day on which the water clock can be watched alone.
    ///
    /// Drinking early puts you far ahead of schedule, so no break prompt has a
    /// deficit to mention. Then asking for MiniMe at 08:20, and drinking when he
    /// comes, starts the water clock afresh: nudges fall due twenty minutes
    /// after the hour while breaks stay on it.
    private func quietDay(startingWith glasses: Int = 8) -> SimulatedMac {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: glasses)
        mac.run(until: "08:20")
        mac.onWaterNudge = .drink
        mac.clickWaterInPanel()
        mac.run(minutes: 1)
        mac.onWaterNudge = .ignore
        mac.character.forget()
        return mac
    }

    // MARK: The hour

    @Test("he nudges once an hour, from an hour after the last glass until 22:00")
    func hourly() {
        let mac = quietDay(startingWith: 18)    // Ahead until 21:18, and never quite done.
        mac.run(until: "22:30")

        let times = mac.waterNudges.map(\.openedAt)
        #expect(times.count == 13, "\(mac.diary)")
        #expect(times.first.map { SimulatedMac.clockFace($0).hasPrefix("09:20") } == true)
        // On schedule, there is nothing about water for a break prompt to say.
        #expect(mac.breakPrompts.allSatisfy { $0.quotedML == nil }, "\(mac.diary)")
        #expect(gaps(times).allSatisfy { (59...62).contains($0) }, "\(gaps(times))")
    }

    @Test("he offers a glass, five minutes' grace or ten")
    func buttons() {
        let mac = quietDay()
        mac.run(until: "09:21")
        #expect(mac.waterNudges.map(\.buttons) == [["Drank water!", "+5 min", "+10 min"]])
    }

    @Test("he talks in deficits, and every figure he quotes is the one at that moment")
    func deficits() {
        let mac = SimulatedMac()
        mac.run(until: "08:20")
        mac.clickWaterInPanel()
        mac.run(until: "12:00")
        mac.logInPanel(glasses: 4)
        mac.run(until: "17:00")

        let quoting = mac.waterMentions.filter { $0.quotedML != nil }
        #expect(!quoting.isEmpty)
        for mention in quoting {
            let drunk = mention.openedAt < SimulatedMac.date(day: 10, "12:00") ? 0 : 1000
            let expected = mac.deficit(at: mention.openedAt, drunk: drunk)
            // The schedule moves on by 6 ml a minute, and the app looks once a minute.
            #expect(abs(mention.quotedML! - expected) <= 12, "\(mention) but the deficit was \(expected)")
        }
    }

    // MARK: Drinking

    @Test("\"Drank water!\" logs a glass, earns a cheer and buys an hour's peace")
    func drinking() {
        let mac = quietDay()
        mac.onWaterNudge = .drink
        mac.run(until: "09:22")
        #expect(mac.app.consumedML == 2500)
        #expect(mac.today.waterML == 2500)
        #expect(mac.character.bubbles.last?.isCheer == true)
        #expect(!mac.character.isVisible)

        mac.run(until: "10:18")
        #expect(mac.waterNudges.count == 1, "\(mac.diary)")
        mac.run(until: "10:23")
        #expect(mac.waterNudges.count == 2, "\(mac.diary)")
    }

    @Test("after a glass he says where you stand against the schedule, not how much is left")
    func acknowledgement() throws {
        let mac = quietDay()
        mac.onWaterNudge = .drink
        mac.run(until: "09:22")
        let cheer = try #require(mac.character.bubbles.last { $0.isCheer })
        // 2.5 L is what remains of the five.
        #expect(!cheer.text.contains("2.5 L"), "said \"\(cheer.text)\"")
    }

    @Test("after a glass on an empty day he quotes what you are behind by, that glass included")
    func acknowledgementWhenBehind() throws {
        let mac = SimulatedMac()
        mac.onWaterNudge = .drink
        mac.run(until: "12:10")
        mac.clickWaterInPanel()
        mac.run(seconds: 7)
        let cheer = try #require(mac.character.bubbles.last { $0.isCheer })
        let expected = mac.deficit(at: cheer.openedAt, drunk: 250)
        #expect(cheer.text == "Logged. \(expected) ml behind schedule.")
    }

    // MARK: Snoozing

    @Test("a snooze brings him back after exactly that long", arguments: [5, 10])
    func snooze(minutes: Int) {
        let mac = quietDay()
        mac.onWaterNudge = .snooze(minutes)
        mac.run(until: "09:21")
        #expect(mac.waterNudges.count == 1)
        #expect(!mac.character.isVisible)
        #expect(mac.app.consumedML == 2250)

        mac.onWaterNudge = .ignore
        mac.run(minutes: Double(minutes) + 2)
        let times = mac.waterNudges.map(\.openedAt)
        #expect(times.count == 2, "\(mac.diary)")
        #expect(gaps(times).allSatisfy { abs($0 - Double(minutes)) < 0.2 }, "\(gaps(times))")
    }

    @Test("he can be put off three times running, and the fourth time only a glass will do")
    func snoozeCap() {
        let mac = quietDay()
        mac.onWaterNudge = .snooze(5)
        mac.run(until: "09:40")
        #expect(mac.waterNudges.map(\.canBeSnoozed) == [true, true, true, false], "\(mac.diary)")
        #expect(mac.waterNudges.last?.buttons == ["Drank water!"])
    }

    /// A day on which he has been put off three times and has no snoozes left.
    private func dayOutOfSnoozes(from start: String? = nil, until end: String) throws -> SimulatedMac {
        let mac = quietDay()
        if let start { mac.run(until: start) }
        mac.character.forget()
        mac.onWaterNudge = .snooze(5)
        mac.run(until: end)
        try #require(mac.waterNudges.count == 3, "\(mac.diary)")
        mac.onWaterNudge = .ignore
        return mac
    }

    /// The next time he comes about water he can be put off again.
    private func expectSnoozesAreBack(_ mac: SimulatedMac) throws {
        mac.character.forget()
        mac.run(minutes: 62)
        let next = try #require(mac.waterNudges.first, "\(mac.diary)")
        #expect(next.canBeSnoozed, "\(mac.diary)")
    }

    @Test("a glass drunk when he asks gives the snooze buttons back")
    func snoozesAfterAnswering() throws {
        let mac = try dayOutOfSnoozes(until: "09:35")
        mac.onWaterNudge = .drink
        mac.run(minutes: 1)
        mac.onWaterNudge = .ignore
        try expectSnoozesAreBack(mac)
    }

    @Test("a glass logged in the panel gives the snooze buttons back")
    func snoozesAfterThePanel() throws {
        let mac = try dayOutOfSnoozes(until: "09:35")
        mac.logInPanel(glasses: 1)
        try expectSnoozesAreBack(mac)
    }

    @Test("a new day gives the snooze buttons back")
    func snoozesNextMorning() throws {
        let mac = try dayOutOfSnoozes(from: "21:00", until: "21:34")
        mac.sleep(until: "tomorrow 08:00")
        try expectSnoozesAreBack(mac)
    }

    @Test("three snoozes and then no answer: the next hour's nudge can be put off again")
    func snoozesAfterSilence() throws {
        let mac = try dayOutOfSnoozes(until: "09:34")
        mac.run(minutes: 2)
        try expectSnoozesAreBack(mac)
    }

    @Test("a clock set back by hours does not put water off by hours", arguments: [60, 180, 720])
    func clockSetBack(minutes: Int) {
        let mac = SimulatedMac(launchedAt: "21:00")
        mac.run(minutes: 5)
        mac.clock.setBack(minutes: minutes)
        mac.sleep(until: SimulatedMac.clockFace(mac.clock.now.addingTimeInterval(60)))
        mac.run(minutes: 65)
        #expect(mac.glassesOffered.count == 1, "\(mac.diary)")
    }

    @Test("a Mac that dozes off every few minutes still gets its water reminders",
          arguments: [(4.0, 3.0), (4.5, 0.5)])
    func dozingMac(awake: Double, asleep: Double) {
        let mac = SimulatedMac()
        while mac.clock.now < SimulatedMac.date(day: 10, "12:00") {
            mac.run(minutes: awake)
            mac.sleep(until: SimulatedMac.clockFace(mac.clock.now.addingTimeInterval(asleep * 60)))
        }
        #expect(mac.glassesOffered.count >= 2, "\(mac.diary)")
    }

    @Test("after a long call without touching the keyboard he comes once, about the break and the water",
          arguments: ["10:31", "11:00", "11:58"])
    func handsOffCall(callEnds: String) throws {
        let mac = SimulatedMac()
        mac.onSharedPrompt = .ignore
        mac.run(until: "08:30")
        mac.cameraIsOn = true
        mac.leaveDesk()                     // The keyboard, that is.
        mac.run(until: callEnds)
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        mac.cameraIsOn = false
        mac.returnToDesk()
        mac.run(minutes: 9)
        #expect(mac.character.bubbles.count == 1, "\(mac.diary)")
        #expect(mac.character.bubbles.first?.isShared == true, "\(mac.diary)")
    }

    @Test("a water question the lid closed on is asked again soon after it opens, unless it had been answered",
          arguments: [true, false])
    func lidClosedOnAWaterQuestion(answered: Bool) {
        let mac = quietDay()
        mac.onWaterNudge = answered ? .drink : .ignore
        mac.clickWaterInPanel()
        #expect(mac.runUntilHeSpeaks(within: 1))
        if answered { #expect(mac.runUntilHeSpeaks(within: 1)) }        // "Logged."
        #expect(mac.character.isVisible)
        mac.sleep(until: SimulatedMac.clockFace(mac.clock.now.addingTimeInterval(600)))
        mac.run(seconds: 3)
        #expect(!mac.character.isVisible)
        mac.character.forget()
        mac.run(minutes: 7)
        #expect(mac.waterNudges.count == (answered ? 0 : 1), "\(mac.diary)")
    }

    // MARK: Silence

    @Test("ignored, he leaves by himself after half a minute and nothing is held against you")
    func ignored() {
        let mac = quietDay()
        mac.run(until: "09:19")
        #expect(mac.runUntilHeSpeaks(within: 5))
        mac.run(seconds: 28)
        #expect(mac.character.phase == .speaking)
        mac.run(seconds: 6)
        #expect(!mac.character.isVisible)
        #expect(mac.waterNudges.count == 1)
        #expect(mac.app.consumedML == 2250)
        #expect(mac.today.breaksSkipped == 0)
    }

    @Test("a water nudge that falls due during a call waits until the call is over")
    func duringACall() {
        let mac = quietDay()
        mac.run(until: "09:05")
        mac.character.forget()
        mac.cameraIsOn = true
        mac.run(until: "09:25")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")

        mac.cameraIsOn = false
        mac.run(until: "09:40")
        #expect(mac.waterNudges.count == 1, "postponed, not dropped, and only the once\n\(mac.diary)")
    }

    @Test("hours away never come back as a backlog of nudges", arguments: [true, false])
    func noBacklog(withTheLidShut: Bool) {
        let mac = quietDay()
        mac.run(until: "09:10")
        if withTheLidShut {
            mac.sleep(until: "13:10")
        } else {
            mac.leaveDesk()
            mac.run(until: "13:10")
            mac.returnToDesk()
        }
        mac.character.forget()
        // Short of an hour, so that the next one on the clock is not counted.
        mac.run(minutes: 50)
        #expect(mac.glassesOffered.count <= 1, "\(mac.diary)")
    }

    @Test("back at the desk after two hours you get one line about water, soon and up to date")
    func backAtTheDesk() throws {
        let mac = SimulatedMac()
        mac.run(until: "11:05")
        mac.leaveDesk()
        mac.run(until: "13:10")
        mac.returnToDesk()
        try expectOneLineSoon(mac)
    }

    @Test("opening the lid after two hours you get one line about water, soon and up to date")
    func openingTheLid() throws {
        let mac = SimulatedMac()
        mac.run(until: "11:05")
        mac.sleep(until: "13:10")
        try expectOneLineSoon(mac)
    }

    /// "Returning from away gets one recalculated line, never a backlog." Soon is
    /// taken to mean ten minutes; the app itself looks again every five.
    private func expectOneLineSoon(_ mac: SimulatedMac) throws {
        let back = SimulatedMac.clockFace(mac.clock.now)
        mac.character.forget()
        mac.run(minutes: 10)
        let mention = try #require(mac.waterMentions.first, "nothing about water in the ten minutes after \(back)")
        if let quoted = mention.quotedML {
            let expected = mac.deficit(at: mention.openedAt, drunk: 0)
            #expect(abs(quoted - expected) <= 12, "\(mention) but it was \(expected)")
        }
        mac.run(minutes: 35)
        #expect(mac.waterMentions.count == 1, "\(mac.diary)")
    }

    // MARK: The goal

    private var victoryLines: [String] { Persona.bank[.goalHit] ?? [] }

    @Test("crossing the goal earns a victory line, then silence about water until tomorrow")
    func victory() {
        let mac = quietDay(startingWith: 18)
        #expect(mac.app.consumedML == 4750)
        mac.onWaterNudge = .drink
        mac.run(until: "09:22")
        #expect(mac.app.goalReached)
        #expect(mac.character.bubbles.contains { $0.isCheer && victoryLines.contains($0.text) }, "\(mac.diary)")

        mac.character.forget()
        mac.run(until: "23:00")
        #expect(mac.waterMentions.isEmpty, "\(mac.diary)")

        mac.sleep(until: "tomorrow 08:00")
        mac.run(until: "09:30")
        #expect(!mac.waterMentions.isEmpty, "back to work the next morning\n\(mac.diary)")
    }

    @Test("crossing the goal from the panel earns the victory line too")
    func victoryFromPanel() {
        let mac = quietDay(startingWith: 18)
        mac.logInPanel(glasses: 1)
        mac.run(minutes: 1)
        #expect(mac.app.goalReached)
        #expect(mac.character.bubbles.contains { victoryLines.contains($0.text) }, "\(mac.diary)")
    }

    @Test("he cheers a goal crossed in the panel once, not again for the glasses after it")
    func victoryFromPanelOnce() {
        let mac = quietDay(startingWith: 18)
        mac.logInPanel(glasses: 1)
        mac.run(minutes: 1)
        mac.logInPanel(glasses: 2)
        mac.run(minutes: 1)
        #expect(mac.character.bubbles.map(\.isCheer) == [true], "\(mac.diary)")
        #expect(!mac.character.isVisible)
    }

    @Test("an ordinary glass logged in the panel does not bring him out")
    func ordinaryGlassInPanel() {
        let mac = quietDay()
        mac.logInPanel(glasses: 1)
        mac.run(minutes: 1)
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
    }

    @Test("a goal crossed during a call goes without the fireworks")
    func victoryDuringACall() {
        let mac = quietDay(startingWith: 18)
        mac.cameraIsOn = true
        mac.logInPanel(glasses: 1)
        mac.run(minutes: 1)
        #expect(mac.app.goalReached)
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
    }

    @Test("a goal crossed in the panel while he asks about a break: he cheers, then asks again")
    func victoryDuringABreakPrompt() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 19)
        mac.onBreakPrompt = .ignore
        mac.run(until: "08:59")
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.run(seconds: 5)
        mac.logInPanel(glasses: 1)
        mac.run(seconds: 5)
        #expect(mac.character.bubbles.map(\.isCheer) == [false, true, false], "\(mac.diary)")
        #expect(mac.character.bubbles.last?.buttons == ["Take break now", "+5 min", "+10 min"])
    }

    @Test("he does not nudge anyone who met the goal in the panel")
    func silentAfterGoalFromPanel() {
        let mac = quietDay(startingWith: 18)
        mac.logInPanel(glasses: 1)
        mac.run(until: "22:00")
        #expect(mac.waterMentions.isEmpty, "\(mac.diary)")
    }

    @Test("taking back the glass that crossed the goal puts him back to work")
    func goalTakenBack() {
        let mac = quietDay(startingWith: 18)
        mac.logInPanel(glasses: 1)
        mac.app.removeWater()
        mac.run(until: "09:30")
        #expect(mac.waterNudges.count == 1, "\(mac.diary)")
    }

    @Test("asked for in the panel he comes at once, whatever the hour")
    func onRequest() {
        let mac = SimulatedMac(launchedAt: "23:00")
        mac.clickWaterInPanel()
        mac.run(seconds: 2)
        #expect(mac.waterNudges.count == 1)
        #expect(mac.character.phase == .speaking)
    }
}
