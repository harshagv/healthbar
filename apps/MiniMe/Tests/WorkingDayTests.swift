import Foundation
import Testing
@testable import MiniMe

/// Both clocks at once, from the first launch in the morning to the last
/// prompt at night.
@MainActor
@Suite("A working day")
struct WorkingDayTests {

    /// Enough to stay ahead of schedule all morning, so that no break prompt
    /// has a deficit to mention.
    private let twoLitres = 8

    // MARK: Hour after hour

    @Test("thirteen water nudges and thirteen breaks between 08:00 and 22:00, nothing at night, and back in the morning")
    func wholeDay() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: 18)
        // Asking for him at 08:20 sets the water clock twenty minutes past the hour.
        mac.run(until: "08:20")
        mac.clickWaterInPanel()
        mac.run(minutes: 5)
        mac.character.forget()

        mac.run(until: "22:00")
        #expect(mac.waterNudges.count == 13, "\(mac.diary)")
        #expect(mac.breakPrompts.count == 13, "\(mac.diary)")
        #expect(mac.today.breaksTaken == 13)
        #expect(mac.dimmer.dimmings.count == 13)

        // Whoever sits there all night is left alone until the day starts.
        mac.character.forget()
        mac.run(until: "tomorrow 07:59")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        mac.run(until: "09:01")
        #expect(!mac.waterMentions.isEmpty, "\(mac.diary)")
        #expect(!mac.breakPrompts.isEmpty, "\(mac.diary)")
    }

    @Test("on an ordinary day he brings up water every hour, and never comes twice within two minutes")
    func ordinaryDay() {
        // Both clocks start at launch and both run for an hour, so the two
        // falling due together is the everyday case, not a rare one.
        let mac = SimulatedMac()
        mac.onWaterNudge = .drink
        mac.run(until: "22:00")

        let hours = Set(mac.waterMentions.map { SimulatedMac.calendar.component(.hour, from: $0.openedAt) })
        #expect(hours == Set(9...21), "\(mac.diary)")
        for nudge in mac.waterNudges {
            let crowded = mac.breakPrompts.contains { abs($0.openedAt.timeIntervalSince(nudge.openedAt)) < 120 }
            #expect(!crowded, "\(nudge) came on top of a break prompt")
        }
    }

    @Test("on a day with a call, lunch and an errand in it he still offers a glass several times")
    func realDay() {
        let mac = SimulatedMac(launchedAt: "08:45")
        mac.onWaterNudge = .drink
        mac.run(until: "10:30")
        mac.cameraIsOn = true
        mac.run(until: "11:32")
        mac.cameraIsOn = false
        mac.run(until: "12:30")
        mac.sleep(until: "13:15")
        mac.run(until: "15:20")
        mac.leaveDesk()
        mac.run(until: "15:55")
        mac.returnToDesk()
        mac.run(until: "22:00")
        // Behind schedule all day, and at the desk for about eleven hours of it.
        #expect(mac.glassesOffered.count >= 10, "\"Drank water!\" was offered \(mac.glassesOffered.count) times\n\(mac.diary)")
    }

    @Test("someone who ignores him all day sees him for minutes, not for hours")
    func ignoredAllDay() {
        let mac = SimulatedMac()
        mac.onBreakPrompt = .ignore
        mac.run(until: "22:00")
        let minutes = mac.character.secondsOnScreen / 60
        #expect(minutes < 30, "he stood there for \(Int(minutes)) minutes\n\(mac.diary)")
    }

    @Test("active hours of your own hold for water and breaks alike, from a launch or on the spot",
          arguments: [true, false])
    func ownHours(fromLaunch: Bool) {
        let settings = fromLaunch ? ["minimeActiveStartHour": 10, "minimeActiveEndHour": 18] : [:]
        let mac = SimulatedMac(settings: settings)
        if !fromLaunch {
            mac.app.activeStartHour = 10
            mac.app.activeEndHour = 18
        }
        mac.run(until: "08:20")
        mac.clickWaterInPanel()
        mac.run(minutes: 5)
        mac.character.forget()
        mac.run(until: "22:30")

        let hours = mac.character.bubbles.map { SimulatedMac.calendar.component(.hour, from: $0.openedAt) }
        #expect(hours.min() == 10, "\(mac.diary)")
        #expect(hours.max() == 17, "\(mac.diary)")
        #expect(!mac.waterNudges.isEmpty)
        #expect(!mac.breakPrompts.isEmpty)
    }

    // MARK: Both at once

    @Test("a break and a water nudge that fall due together make one prompt, and it mentions the water")
    func oneInterruptionNotTwo() {
        let mac = SimulatedMac()
        mac.run(until: "09:05")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.waterNudges.isEmpty, "\(mac.diary)")
        // An hour in, 5000 / 14 ml should have been drunk, and none has.
        #expect(mac.breakPrompts.first?.quotedML.map { abs($0 - 357) <= 6 } == true, "\(mac.diary)")
        #expect(mac.breakPrompts.first?.buttons == ["Take break now", "Drank water!", "+5 min", "+10 min"])
    }

    @Test("a glass drunk at a shared prompt is logged and cheered, and he stays to ask about the break")
    func bothInOneVisit() throws {
        let mac = SimulatedMac()
        mac.onSharedPrompt = .drink
        mac.onBreakPrompt = .ignore
        mac.run(until: "08:59")
        #expect(mac.runUntilHeSpeaks(within: 3))
        let arrived = mac.character.secondsOnScreen
        mac.run(seconds: 12)
        #expect(mac.app.consumedML == 250)
        try #require(mac.character.bubbles.count == 3, "\(mac.diary)")
        #expect(mac.character.bubbles[1].isCheer)
        #expect(mac.character.bubbles[2].buttons == ["Take break now", "+5 min", "+10 min"])
        #expect(mac.character.bubbles[2].quotedML == nil, "he has only just said thanks")
        #expect(mac.character.phase == .speaking)
        #expect(mac.character.secondsOnScreen >= arrived + 12, "he left in between")

        mac.character.press("Take break now")
        mac.run(minutes: 2)
        #expect(mac.today.breaksTaken == 1)
        #expect(mac.today.breaksSkipped == 0)
    }

    @Test("putting off a shared prompt puts off both halves of it", arguments: [5, 10])
    func snoozingBoth(minutes: Int) throws {
        let mac = SimulatedMac()
        mac.onBreakPrompt = .snooze(minutes)
        mac.run(until: "09:01")
        mac.onBreakPrompt = .takeBreak
        mac.run(minutes: Double(minutes) + 1)
        try #require(mac.character.bubbles.filter(\.isShared).count == 2, "\(mac.diary)")
        #expect(mac.waterNudges.isEmpty, "\(mac.diary)")
    }

    @Test("on a shared prompt too, water can be put off three times running and then rests for an hour")
    func snoozeCapWhenShared() throws {
        let mac = SimulatedMac()
        mac.onBreakPrompt = .snooze(10)
        mac.run(until: "10:30")
        let offers = mac.glassesOffered.map(\.openedAt)
        // 09:00 and three put-offs, half a minute late each at most; then an hour.
        try #require(offers.count == 5, "\(mac.diary)")
        #expect(gaps(Array(offers.prefix(4))).allSatisfy { (10...11).contains($0) }, "\(gaps(offers))")
        #expect((50...62).contains(gaps(offers)[3]), "\(gaps(offers))")
        // The break itself has no such limit and goes on being asked for.
        #expect(mac.breakPrompts.count >= 8, "\(mac.diary)")
    }

    @Test("snoozes used up before a break prompt are not held against the next hour", arguments: [true, false])
    func snoozesAfterASharedPrompt(taken: Bool) throws {
        let mac = SimulatedMac()
        mac.onBreakPrompt = .snooze(10)
        mac.run(until: "09:25")                                 // Put off at 09:00, 09:10 and 09:21.
        mac.onBreakPrompt = taken ? .takeBreak : .ignore
        mac.run(until: "09:50")
        // From here on, water is on its own.
        mac.logBreakOutOfTheWay()
        mac.character.forget()
        mac.onWaterNudge = .snooze(5)
        mac.run(minutes: 75)
        #expect(mac.glassesOffered.first?.canBeSnoozed == true, "\(mac.diary)")
        #expect(mac.glassesOffered.count >= 3, "\(mac.diary)")
    }

    @Test("a water nudge due within ten minutes of a break, before it or after, shares its prompt",
          arguments: [-9, -5, -1, 3, 8])
    func closeTogether(minutesFromBreak: Int) {
        // The break asked for at 08:20 and taken makes the next one due at about
        // 09:20. A glass drunk that many minutes from 08:20 sets the water clock.
        let mac = SimulatedMac()
        mac.onWaterNudge = .drink
        for minute in [min(0, minutesFromBreak), max(0, minutesFromBreak)] {
            mac.run(until: "08:\(20 + minute)")
            if minute == 0 { mac.clickEyeBreakInPanel() } else { mac.clickWaterInPanel() }
            mac.run(seconds: 50)
        }
        mac.character.forget()
        mac.run(until: "09:45")
        #expect(mac.waterNudges.isEmpty, "\(mac.diary)")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.breakPrompts.first?.isShared == true, "\(mac.diary)")
    }

    @Test("a break that falls due while he is seeing to a glass waits until he is done")
    func waterQuestionStays() {
        let mac = SimulatedMac()
        mac.onWaterNudge = .press("Drank water!", after: 20)
        mac.run(until: "08:59:50")
        mac.clickWaterInPanel()
        mac.run(seconds: 25)
        #expect(mac.app.consumedML == 250, "\(mac.diary)")
        mac.run(minutes: 3)
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.today.breaksTaken == 1)
    }

    @Test("a break prompt that something else takes the place of comes back within minutes")
    func displacedBreak() {
        let mac = SimulatedMac()
        mac.onBreakPrompt = .ignore
        mac.run(until: "09:00:10")
        mac.clickWaterInPanel()
        mac.onBreakPrompt = .takeBreak
        mac.run(until: "09:08")
        #expect(mac.today.breaksTaken == 1, "\(mac.diary)")
    }

    @Test("after a call that outlasts both he comes once, about both")
    func afterACall() {
        let mac = SimulatedMac()
        mac.run(until: "08:50")
        mac.cameraIsOn = true
        mac.run(until: "10:17")
        #expect(mac.character.bubbles.isEmpty, "\(mac.diary)")
        mac.cameraIsOn = false
        mac.run(until: "10:40")
        #expect(mac.breakPrompts.count == 1, "\(mac.diary)")
        #expect(mac.breakPrompts.first?.isShared == true, "\(mac.diary)")
        #expect(mac.waterNudges.isEmpty, "\(mac.diary)")
    }

    @Test("a nudge shortly before closing time does not wait for a break that will not come")
    func lastOneOfTheDay() {
        let mac = SimulatedMac(launchedAt: "20:54")
        mac.run(until: "20:58")
        mac.clickEyeBreakInPanel()          // The next break would be at about 21:58…
        mac.run(until: "21:50")
        mac.character.forget()
        mac.onBreakPrompt = .snooze(10)     // …and is put off past ten o'clock.
        mac.run(until: "22:30")
        #expect(!mac.glassesOffered.isEmpty, "\(mac.diary)")
        #expect(mac.character.bubbles.allSatisfy { $0.openedAt < SimulatedMac.date(day: 10, "22:00") })
    }

    @Test("sharing a prompt with a break does not cost the rest of the day its water nudges")
    func nudgesOutliveASharedPrompt() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: twoLitres)
        // Both fall due at 09:00 and are put off together until 09:30.
        mac.onBreakPrompt = .snooze(10)
        mac.run(until: "09:29")
        mac.onBreakPrompt = .takeBreak
        mac.run(until: "10:45")
        let later = mac.glassesOffered.filter { $0.openedAt > SimulatedMac.date(day: 10, "10:00") }
        #expect(later.count == 1, "one offer an hour later\n\(mac.diary)")
    }

    @Test("a water nudge that falls due while he is asking about a break does not take the question away")
    func breakQuestionStays() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: twoLitres)
        // A glass at about 08:00:10 makes the next nudge due ten seconds into
        // the break prompt.
        mac.run(seconds: 5)
        mac.onWaterNudge = .drink
        mac.clickWaterInPanel()
        mac.run(until: "08:59")
        mac.character.forget()

        mac.onWaterNudge = .ignore
        mac.onBreakPrompt = .press("Take break now", after: 20)
        #expect(mac.runUntilHeSpeaks(within: 3))
        mac.run(seconds: 23)
        #expect(mac.character.bubbles.count == 1, "\(mac.diary)")
        #expect(mac.dimmer.isActive, "\"Take break now\" was gone before it could be clicked\n\(mac.diary)")
    }

    @Test("a water nudge that falls due during the twenty seconds of a break does not walk in on it")
    func breakIsNotWalkedInOn() {
        let mac = SimulatedMac()
        mac.logInPanel(glasses: twoLitres)
        mac.run(seconds: 5)
        mac.onWaterNudge = .drink
        mac.clickWaterInPanel()
        mac.run(until: "08:59")
        mac.character.forget()

        mac.onWaterNudge = .ignore
        mac.run(until: "09:02")
        #expect(mac.dimmer.dimmings.count == 1)
        let intruders = mac.character.bubbles.filter { bubble in
            mac.dimmer.dimmings.contains { $0.covers(bubble.openedAt) }
        }
        #expect(intruders.isEmpty, "\(mac.diary)")
    }
}
