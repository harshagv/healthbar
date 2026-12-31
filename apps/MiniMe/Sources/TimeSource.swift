import Foundation

/// Where MiniMe gets the time and its timers from.
///
/// The app only ever uses the defaults, which are the system's. It exists so
/// the tests can run a whole working day in an instant: nearly every promise
/// MiniMe makes is about *when*, and nobody sits through fourteen hours to
/// check one.
struct TimeSource {

    var now: () -> Date = { Date() }

    var makeTimer: (TimeInterval, Bool, @escaping (Timer) -> Void) -> Timer = {
        Timer.scheduledTimer(withTimeInterval: $0, repeats: $1, block: $2)
    }

    func scheduledTimer(withTimeInterval interval: TimeInterval, repeats: Bool,
                        block: @escaping (Timer) -> Void) -> Timer {
        makeTimer(interval, repeats, block)
    }
}
