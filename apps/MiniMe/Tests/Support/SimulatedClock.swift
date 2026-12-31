import Foundation
@testable import MiniMe

/// Time that moves only when a test says so.
///
/// Hands out real `Timer`s that are never put on a run loop, and fires them
/// itself, in the order a run loop would: earliest first, and the older of two
/// that fall due together.
final class SimulatedClock {

    private struct Pending {
        let timer: Timer
        let interval: Int
        let repeats: Bool
        /// Counted in time awake, not wall-clock time: run-loop timers stand
        /// still while a Mac sleeps.
        var due: Int
    }

    private let start: Date
    // Whole milliseconds, so 120 half-minute steps and a single hour land on
    // exactly the same instant.
    private var elapsed = 0
    private var awake = 0
    private var pending: [Pending] = []

    init(startingAt start: Date) {
        self.start = start
    }

    var now: Date { start.addingTimeInterval(Double(elapsed) / 1000) }

    /// What the app is given in place of the system's clock.
    var source: TimeSource {
        TimeSource(now: { [unowned self] in now },
                   makeTimer: { [unowned self] in schedule($0, repeats: $1, $2) })
    }

    @discardableResult
    func after(_ seconds: TimeInterval, _ action: @escaping () -> Void) -> Timer {
        schedule(seconds, repeats: false) { _ in action() }
    }

    func run(until end: Date) {
        let target = awake + milliseconds(until: end)
        while let index = nextDue(by: target) {
            let next = pending[index]
            advance(to: next.due)
            if next.repeats {
                pending[index].due += next.interval
            } else {
                pending.remove(at: index)
            }
            next.timer.fire()
        }
        advance(to: target)
    }

    /// The lid is shut: the wall clock moves on and nothing fires.
    func sleep(until end: Date) {
        elapsed += milliseconds(until: end)
    }

    /// Someone corrects a clock that was running ahead. Timers don't notice.
    func setBack(minutes: Int) {
        elapsed -= minutes * 60_000
    }

    func cancelEverything() {
        pending.forEach { $0.timer.invalidate() }
        pending = []
    }

    private func schedule(_ interval: TimeInterval, repeats: Bool,
                          _ block: @escaping (Timer) -> Void) -> Timer {
        let timer = Timer(timeInterval: interval, repeats: repeats, block: block)
        let length = Int((interval * 1000).rounded())
        pending.append(Pending(timer: timer, interval: length, repeats: repeats, due: awake + length))
        return timer
    }

    private func nextDue(by target: Int) -> Int? {
        pending.removeAll { !$0.timer.isValid }
        guard let index = pending.indices.min(by: { pending[$0].due < pending[$1].due }),
              pending[index].due <= target else { return nil }
        return index
    }

    private func advance(to target: Int) {
        elapsed += target - awake
        awake = target
    }

    private func milliseconds(until end: Date) -> Int {
        let distance = Int((end.timeIntervalSince(now) * 1000).rounded())
        precondition(distance >= 0, "simulated time only runs forwards")
        return distance
    }
}
