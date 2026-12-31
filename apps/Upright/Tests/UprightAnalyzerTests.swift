import Foundation
import Testing
@testable import Upright

/// A head reporting its pitch to an analyzer 16 times a second. A sixteenth is
/// exact in binary, so durations come out exact and can be compared with `==`.
private final class Head {
    static let frame = 1.0 / 16

    let analyzer = UprightAnalyzer()
    private var now = Date(timeIntervalSinceReferenceDate: 0)

    static func calibrated(at pitch: Double = 0) -> Head {
        let head = Head()
        head.hold(pitch, for: 2)
        head.analyzer.calibrate()
        return head
    }

    /// Hold a pose, in degrees; negative is down. Returns every verdict on the way.
    @discardableResult
    func hold(_ pitch: Double, for seconds: Double) -> Set<UprightState> {
        var verdicts: Set<UprightState> = []
        for _ in 0..<Int(seconds / Head.frame) {
            now += Head.frame
            verdicts.insert(analyzer.update(pitchDegrees: pitch, now: now))
        }
        return verdicts
    }

    /// Time passes without readings, and the analyzer is told to skip it.
    func skip(_ gap: Double) {
        now += gap
        analyzer.skip(gap: gap)
    }

    /// Hold a pose until something is true of the analyzer. Returns how long that
    /// took, or nil if it still wasn't after a minute.
    func hold(_ pitch: Double, until reached: (UprightAnalyzer) -> Bool) -> Double? {
        let start = now
        while now.timeIntervalSince(start) < 60 {
            hold(pitch, for: Head.frame)
            if reached(analyzer) { return now.timeIntervalSince(start) }
        }
        return nil
    }
}

@Suite("UprightAnalyzer")
struct UprightAnalyzerTests {

    // MARK: Calibration

    @Test("reports unknown until it has been calibrated")
    func unknownBeforeCalibration() {
        let head = Head()
        #expect(head.hold(-40, for: 10) == [.unknown])
        #expect(!head.analyzer.isCalibrated)
    }

    @Test("cannot be calibrated before a first reading has arrived")
    func calibrationNeedsData() {
        let analyzer = UprightAnalyzer()
        #expect(!analyzer.calibrate())
        #expect(!analyzer.isCalibrated)
        #expect(analyzer.state == .unknown)
    }

    @Test("calibrating makes the current pose the upright one")
    func calibrationTakesCurrentPose() {
        let head = Head()
        head.hold(-20, for: 2)
        #expect(head.analyzer.calibrate())
        #expect(head.analyzer.baselinePitch == -20)
        #expect(head.analyzer.state == .good)
        #expect(head.hold(-20, for: 10) == [.good])
    }

    @Test("the drop is measured from the calibrated pose, whatever that was", arguments: [-20.0, 0, 35])
    func dropIsRelative(upright: Double) {
        let head = Head.calibrated(at: upright)
        #expect(head.hold(upright - 10, for: 10) == [.good])
        head.hold(upright - 30, for: 10)
        #expect(head.analyzer.state == .bad)
        #expect(abs(head.analyzer.drop - 30) < 0.001)
    }

    @Test("calibrating again while slouched makes that the new upright pose")
    func recalibrateWhileSlouched() {
        let head = Head.calibrated()
        head.hold(-30, for: 10)
        #expect(head.analyzer.state == .bad)
        head.analyzer.calibrate()
        #expect(head.analyzer.state == .good)
        #expect(head.hold(-30, for: 10) == [.good])
    }

    @Test("a reset forgets the baseline, the filter and the verdict")
    func reset() {
        let head = Head.calibrated()
        head.hold(-30, for: 10)
        head.analyzer.reset()
        #expect(head.analyzer.state == .unknown)
        #expect(!head.analyzer.isCalibrated)
        #expect(head.analyzer.drop == 0)
        head.hold(12, for: Head.frame)
        #expect(head.analyzer.smoothedPitch == 12)
    }

    // MARK: Low-pass filter

    @Test("the first reading is taken as it is, and each later one moves the filter a fifth of the way")
    func lowPassFilter() throws {
        let head = Head()
        for (reading, filtered) in [(-10.0, -10.0), (90, 10), (90, 26), (90, 38.8), (0, 31.04)] {
            head.hold(reading, for: Head.frame)
            let pitch = try #require(head.analyzer.smoothedPitch)
            #expect(abs(pitch - filtered) < 1e-9)
        }
    }

    @Test("a single wild reading is not a slouch, even with no hold time")
    func spikeIsFiltered() {
        let head = Head.calibrated()
        head.analyzer.holdSeconds = 0
        #expect(head.hold(-70, for: Head.frame) == [.good])
        #expect(head.hold(0, for: 5) == [.good])
    }

    @Test("a head that nods quickly either side of upright is not slouching")
    func jitterIsFiltered() {
        let head = Head.calibrated()
        var verdicts: Set<UprightState> = []
        for _ in 0..<500 {
            verdicts.formUnion(head.hold(-40, for: Head.frame))
            verdicts.formUnion(head.hold(40, for: Head.frame))
        }
        #expect(verdicts == [.good])
    }

    // MARK: Threshold and hold

    @Test("a slouch is flagged when it has lasted the hold time, and not before", arguments: [1.0, 3, 10])
    func holdTime(hold: Double) throws {
        let head = Head.calibrated()
        head.analyzer.holdSeconds = hold
        _ = try #require(head.hold(-30, until: { $0.drop >= 15 }))
        #expect(head.analyzer.state == .good)
        #expect(head.hold(-30, until: { $0.state == .bad }) == hold)
    }

    @Test("a drop smaller than the threshold is never flagged, however long it lasts",
          arguments: [5.0, 15, 30])
    func belowThreshold(threshold: Double) {
        let head = Head.calibrated()
        head.analyzer.thresholdDegrees = threshold
        #expect(head.hold(-(threshold - 0.1), for: 600) == [.good])
        head.hold(-(threshold + 0.1), for: 60)
        #expect(head.analyzer.state == .bad)
    }

    @Test("a drop of exactly the threshold counts")
    func thresholdIsInclusive() {
        let head = Head.calibrated()
        head.analyzer.thresholdDegrees = 10
        head.analyzer.holdSeconds = 0
        head.hold(-50, for: Head.frame)
        #expect(head.analyzer.drop == 10)
        #expect(head.analyzer.state == .bad)
    }

    @Test("sitting up part way through the hold starts it again")
    func interruptedHold() throws {
        let head = Head.calibrated()
        for _ in 0..<5 {
            _ = try #require(head.hold(-30, until: { $0.drop >= 15 }))
            #expect(head.hold(-30, for: 2.5) == [.good])
            _ = try #require(head.hold(0, until: { $0.drop < 15 }))
        }
        _ = try #require(head.hold(-30, until: { $0.drop >= 15 }))
        #expect(head.hold(-30, until: { $0.state == .bad }) == 3)
    }

    // MARK: Recovery

    @Test("a slouch clears after a second and a half of sitting up, and not before")
    func recoveryTime() throws {
        let head = Head.calibrated()
        head.hold(-30, for: 10)
        _ = try #require(head.hold(0, until: { $0.drop < 15 }))
        #expect(head.analyzer.state == .bad)
        #expect(head.hold(0, until: { $0.state == .good }) == 1.5)
    }

    @Test("bobbing up for a moment does not clear a slouch")
    func interruptedRecovery() throws {
        let head = Head.calibrated()
        head.hold(-30, for: 10)
        for _ in 0..<5 {
            _ = try #require(head.hold(0, until: { $0.drop < 15 }))
            #expect(head.hold(0, for: 1) == [.bad])
            _ = try #require(head.hold(-30, until: { $0.drop >= 15 }))
        }
        _ = try #require(head.hold(0, until: { $0.drop < 15 }))
        #expect(head.hold(0, until: { $0.state == .good }) == 1.5)
    }

    // MARK: Gaps

    @Test("a gap that is skipped adds nothing to the hold and takes nothing from it")
    func skippedGapInHold() throws {
        let head = Head.calibrated()
        _ = try #require(head.hold(-30, until: { $0.drop >= 15 }))
        head.hold(-30, for: 2)
        head.skip(5)
        #expect(head.hold(-30, until: { $0.state == .bad }) == 1)
    }

    @Test("a gap that is skipped adds nothing to the recovery and takes nothing from it")
    func skippedGapInRecovery() throws {
        let head = Head.calibrated()
        head.hold(-30, for: 10)
        _ = try #require(head.hold(0, until: { $0.drop < 15 }))
        head.hold(0, for: 1)
        head.skip(5)
        #expect(head.analyzer.state == .bad)
        #expect(head.hold(0, until: { $0.state == .good }) == 0.5)
    }

    // MARK: Direction

    @Test("tipping the head back is not a slouch")
    func lookingUp() {
        let head = Head.calibrated()
        #expect(head.hold(40, for: 60) == [.good])
        #expect(head.analyzer.drop < 0)
    }

    @Test("reverse detection flags a rising pitch, and no longer a falling one")
    func invert() {
        let head = Head.calibrated()
        head.analyzer.invert = true
        #expect(head.hold(-30, for: 60) == [.good])
        head.hold(30, for: 10)
        #expect(head.analyzer.state == .bad)
        #expect(abs(head.analyzer.drop - 30) < 0.001)
    }
}
