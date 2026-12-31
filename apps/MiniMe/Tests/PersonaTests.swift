import Foundation
import Testing
@testable import MiniMe

/// Written out rather than taken from the bank, so a moment left without lines
/// is noticed.
private let everyBeat: [Persona.Beat] = [
    .onPace, .behind, .ahead, .goalHit, .breakEntrance, .breakAfterAnHour, .breakUnderway,
    .breakComplete, .snooze5, .snooze10,
    .snoozeCap, .rare, .morning, .lateNight, .offHours
]

@MainActor
@Suite("What he says")
struct PersonaTests {

    /// The lines as spoken, with nothing left to fill in.
    private func spoken(_ beat: Persona.Beat, ml: Int, name: String = "Harsha") -> [String] {
        (Persona.bank[beat] ?? []).map {
            $0.replacingOccurrences(of: "{d}", with: "\(ml)").replacingOccurrences(of: "{name}", with: name)
        }
    }

    @Test("no line comes round again until every line for that moment has been used",
          arguments: everyBeat)
    func noRepeats(beat: Persona.Beat) {
        // Every test draws from the same bags, so start from unopened ones. Here
        // and not in `init`: another test may run between that and this.
        Persona.bags = [:]
        let lines = spoken(beat, ml: 800)
        // A nudge is now and then swapped for a rare line, at random. Those come
        // out of a bag of their own, so follow the two apart.
        let rare = spoken(.rare, ml: 800)
        var own: [String] = [], swapped: [String] = []
        for _ in 0..<10_000 where own.count < lines.count * 3 {
            let line = Persona.line(beat, deficitML: 800)
            if lines.contains(line) { own.append(line) } else { swapped.append(line) }
        }

        #expect(own.count == lines.count * 3)
        for round in 0..<3 {
            let bag = own[(round * lines.count)..<((round + 1) * lines.count)]
            #expect(Set(bag) == Set(lines), "round \(round + 1) repeated a line: \(bag)")
        }
        for start in stride(from: 0, to: swapped.count, by: rare.count) {
            let bag = swapped[start..<min(start + rare.count, swapped.count)]
            #expect(Set(bag).count == bag.count, "a rare line repeated: \(bag)")
            #expect(Set(bag).isSubset(of: rare))
        }
    }

    @Test("every placeholder is filled in, and an amount never carries a minus sign",
          arguments: everyBeat, [-800, 0, 800])
    func placeholders(beat: Persona.Beat, deficit: Int) {
        let expected = Set(spoken(beat, ml: abs(deficit), name: "Sam")
                           + spoken(.rare, ml: abs(deficit), name: "Sam"))
        for _ in 0..<60 {
            let line = Persona.line(beat, deficitML: deficit, name: "Sam")
            #expect(expected.contains(line), "said \"\(line)\"")
            #expect(!line.contains("{") && !line.contains("}"))
        }
    }

    @Test("he always has something to say", arguments: everyBeat)
    func neverEmpty(beat: Persona.Beat) {
        #expect(!Persona.line(beat).isEmpty)
    }

    @Test("what he says about water fits the hour and how far along you are", arguments: [
        ("08:20", 100, Persona.Beat.morning),
        ("11:00", 800, .behind),
        ("11:00", -800, .ahead),
        ("11:00", 0, .onPace),
        ("21:59", 800, .behind),
        ("22:30", 800, .lateNight)
    ])
    func beat(time: String, deficit: Int, expected: Persona.Beat) {
        let beat = Persona.hydrationBeat(goalReached: false, deficitML: deficit,
                                         now: SimulatedMac.date(day: 10, time))
        #expect(beat == expected)
    }

    @Test("he only says an hour has gone by when it has", arguments: [true, false])
    func mentionsOfTheHour(anHourWentBy: Bool) {
        let asked = Set((0..<200).map { _ in Persona.breakQuestion(afterWholeInterval: anHourWentBy) })
        let hourly = asked.filter { $0.contains("hour") || $0.contains("Sixty") }
        #expect(hourly.isEmpty != anHourWentBy, "\(asked)")
        // And it isn't all he has to say on the hour.
        #expect(asked.count > hourly.count)
    }

    @Test("while the screen is still on he never says it is off")
    func screenStillOn() {
        for beat in [Persona.Beat.breakEntrance, .breakAfterAnHour] {
            #expect((Persona.bank[beat] ?? []).allSatisfy { !$0.contains("off") }, "\(beat)")
        }
    }

    @Test("where you stand is put as behind, ahead or on pace, never as an amount to go", arguments: [
        (357, "357 ml behind schedule."), (-571, "571 ml ahead of schedule."), (50, "Right on pace.")
    ])
    func pace(deficit: Int, says: String) {
        #expect(Persona.pace(deficitML: deficit) == says)
    }

    @Test("once the goal is met that is all he has to say about water, at any hour",
          arguments: ["08:20", "15:00", "23:00"])
    func goalMet(time: String) {
        let beat = Persona.hydrationBeat(goalReached: true, deficitML: -200,
                                         now: SimulatedMac.date(day: 10, time))
        #expect(beat == .goalHit)
    }

    @Test("asked for in the small hours he is off the clock, not wishing you good morning")
    func smallHours() {
        let beat = Persona.hydrationBeat(goalReached: false, deficitML: 0,
                                         now: SimulatedMac.date(day: 10, "03:00"))
        #expect(beat == .offHours || beat == .lateNight)
    }
}
