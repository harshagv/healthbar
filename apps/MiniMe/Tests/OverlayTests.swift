import AppKit
import SwiftUI
import Testing
@testable import MiniMe

/// How he comes, goes and cheers: the real controller, on a panel that never
/// reaches the screen.
@MainActor
@Suite("Coming and going")
struct OverlayTests {

    private func ask(_ desk: SimulatedDesk, onTimeout: (() -> Void)? = nil) {
        desk.character.present(message: "Water?", actions: [CharacterAction("Drank water!") {}],
                               timeout: 30, onTimeout: onTimeout)
    }

    @Test("he walks in from the right, asks, and walks out again after half a minute without an answer")
    func visit() {
        let desk = SimulatedDesk()
        var timedOut = 0
        ask(desk) { timedOut += 1 }
        #expect(desk.panel.isOut)
        #expect(desk.panel.frame.minX >= desk.left.frame.maxX)
        #expect(desk.view.frames.count == 8)
        #expect(!desk.view.showBubble)
        #expect(desk.panel.ignoresMouseEvents)

        let way = desk.track(seconds: 2)
        #expect(way == way.sorted(by: >))
        #expect(desk.panel.frame.minX == desk.restingX)
        #expect(desk.panel.frame.minY == desk.left.visibleFrame.minY)
        #expect(desk.view.showBubble)
        #expect(!desk.panel.ignoresMouseEvents)
        #expect(timedOut == 0)

        desk.run(seconds: 32)
        #expect(timedOut == 1)
        #expect(!desk.panel.isOut)
        #expect(!desk.character.isVisible)
    }

    @Test("asked to cheer while he is away, he walks in first, cheers without taking clicks, and leaves")
    func cheerFromOffScreen() throws {
        let desk = SimulatedDesk()
        desk.character.celebrate(message: "Goal hit.", duration: 3.5, then: nil)
        try #require(desk.character.isVisible)
        #expect(desk.panel.isOut)
        #expect(!desk.view.celebrating)
        desk.run(seconds: 2)
        #expect(desk.panel.frame.minX == desk.restingX)
        #expect(desk.view.celebrating)
        #expect(desk.view.message == "Goal hit.")
        #expect(desk.view.frames.count == 2)
        #expect(desk.panel.ignoresMouseEvents)
        desk.run(seconds: 5)
        #expect(!desk.panel.isOut)
    }

    @Test("he cheers at once where he stands, and what was under his buttons can be clicked again")
    func cheerOnTheSpot() {
        let desk = SimulatedDesk()
        ask(desk)
        desk.run(seconds: 5)
        desk.character.celebrate(message: "Logged.", duration: 2.2, then: nil)
        #expect(desk.view.celebrating)
        #expect(desk.view.actions.isEmpty)
        #expect(desk.panel.ignoresMouseEvents)
    }

    @Test("asked to cheer on his way in, he finishes the walk first")
    func cheerWhileWalkingIn() {
        let desk = SimulatedDesk()
        ask(desk)
        desk.run(seconds: 0.5)
        desk.character.celebrate(message: "Goal hit.", duration: 3.5, then: nil)
        #expect(!desk.view.celebrating)
        desk.run(seconds: 2)
        #expect(desk.panel.frame.minX == desk.restingX)
        #expect(desk.view.celebrating)
    }

    @Test("he leaves by the edge of the screen he came in on, wherever the cursor has gone",
          arguments: [0.2, 5])
    func leavesOnHisSide(after seconds: Double) {
        let desk = SimulatedDesk()
        ask(desk)
        desk.run(seconds: seconds)          // Barely in sight yet, or standing there.
        desk.cursorIsOnTheRight = true
        desk.character.dismiss()
        let way = desk.track(seconds: 2)
        #expect(way == way.sorted())
        #expect((way.last ?? 0) <= desk.left.frame.maxX + 40)
        #expect(!desk.panel.isOut)
    }

    @Test("once he has left nothing is animated any more", arguments: [true, false])
    func stillWhenAway(cheering: Bool) {
        let desk = SimulatedDesk()
        ask(desk)
        desk.run(seconds: 5)
        #expect(desk.view.frames.count == 1)            // Nor while he stands there.
        if cheering {
            desk.character.celebrate(message: "Goal hit.", duration: 3.5, then: nil)
        } else {
            desk.character.dismiss()
            #expect(desk.view.frames.count == 8)
        }
        desk.run(seconds: 10)
        #expect(!desk.panel.isOut)
        #expect(desk.view.frames.count == 1)
        #expect(!desk.view.celebrating)
        #expect(!desk.view.showBubble)
    }

    @Test("with Reduce Motion he fades in and out on the spot, and cheers standing still")
    func reduceMotion() {
        let desk = SimulatedDesk()
        desk.reducesMotion = true
        ask(desk)
        #expect(desk.panel.alphaValue == 0)
        #expect(desk.view.frames.count == 1)
        desk.run(seconds: 0.2)
        #expect(desk.panel.alphaValue > 0 && desk.panel.alphaValue < 1)
        var places = desk.track(seconds: 1)
        #expect(desk.panel.alphaValue == 1)
        #expect(desk.view.showBubble)
        #expect(!desk.panel.ignoresMouseEvents)

        desk.character.celebrate(message: "Goal hit.", duration: 3.5, then: nil)
        #expect(desk.view.celebrating && desk.view.still)
        #expect(desk.view.frames.count == 1)
        places += desk.track(seconds: 5)
        #expect(Set(places) == [desk.restingX])
        #expect(!desk.panel.isOut)

        // Switched off again, he walks, and can be seen doing it.
        desk.reducesMotion = false
        ask(desk)
        #expect(desk.panel.alphaValue == 1)
        #expect(desk.view.frames.count == 8)
    }

    @Test("the sparks stay where they are when the view is drawn anew, and each cheer has its own")
    func fireworks() {
        let size = CGSize(width: 560, height: 430)
        let panel = UnseenPanel(size: NSRect(origin: .zero, size: size))
        let host = NSHostingView(rootView: FireworksShow(isOn: true, caption: "").frame(width: 560, height: 430))
        panel.contentView = host

        func sparks() -> Set<Spot> {
            host.layoutSubtreeIfNeeded()
            let picture = host.bitmapImageRepForCachingDisplay(in: host.bounds)!
            host.cacheDisplay(in: host.bounds, to: picture)
            let scale = picture.pixelsWide / 560
            var spots = Set<Spot>()
            for y in stride(from: 0, to: 430, by: 2) {
                for x in stride(from: 0, to: 560, by: 2)
                where (picture.colorAt(x: x * scale, y: y * scale)?.alphaComponent ?? 0) > 0.1 {
                    spots.insert(Spot(x: x, y: y))
                }
            }
            return spots
        }
        func show(_ isOn: Bool, _ caption: String) {
            host.rootView = FireworksShow(isOn: isOn, caption: caption).frame(width: 560, height: 430)
        }
        /// How much of one picture has something close by in the other.
        func overlap(_ a: Set<Spot>, _ b: Set<Spot>) -> Double {
            Double(a.filter { spot in b.contains { abs($0.x - spot.x) < 12 && abs($0.y - spot.y) < 12 } }.count)
                / Double(max(a.count, 1))
        }

        RunLoop.main.run(until: Date().addingTimeInterval(1))
        let before = sparks()
        show(true, "He hops.")
        let after = sparks()
        #expect(!before.isEmpty)
        #expect(overlap(before, after) > 0.8)

        show(false, "")
        _ = sparks()
        show(true, "")
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        let nextTime = sparks()
        #expect(!nextTime.isEmpty)
        #expect(overlap(before, nextTime) < 0.8)
    }
}

private struct Spot: Hashable { let x: Int, y: Int }

/// The fireworks as they sit in his view: there while he cheers, with things
/// around them that change.
private struct FireworksShow: View {
    let isOn: Bool
    let caption: String

    var body: some View {
        ZStack {
            Color.clear.accessibilityLabel(caption)
            if isOn { FireworksView() }
        }
    }
}
