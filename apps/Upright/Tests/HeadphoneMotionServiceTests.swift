import Foundation
import Testing
@testable import Upright

@Suite("HeadphoneMotionService")
@MainActor
struct HeadphoneMotionServiceTests {
    private let airPods = FakeAirPods()
    private let service: HeadphoneMotionService

    init() {
        let airPods = airPods
        service = HeadphoneMotionService(makeManager: { airPods })
    }

    @Test("passes on every reading, in degrees")
    func degrees() {
        var readings: [Double] = []
        service.onMotion = { readings.append($0) }
        service.start()
        airPods.read(pitch: -30)
        airPods.read(pitch: 12.5)
        #expect(readings.map { ($0 * 1000).rounded() / 1000 } == [-30, 12.5])
    }

    @Test("only claims to have data between the first reading and being stopped")
    func hasData() {
        #expect(!service.hasData)
        service.start()
        #expect(!service.hasData)
        airPods.read(pitch: 0)
        #expect(service.hasData)
        service.stop()
        #expect(!service.hasData)
        #expect(!airPods.isStreaming)
    }

    @Test("a reading that was already on its way when it was stopped does not count as data")
    func lateReading() {
        service.start()
        airPods.read(pitch: 0)
        service.stop()
        airPods.readLate(pitch: 0)
        #expect(!service.hasData)
    }

    @Test("listens again after being stopped, and only once however often it is started")
    func restart() {
        service.start()
        service.start()
        #expect(airPods.timesStarted == 1)
        service.stop()
        service.start()
        #expect(airPods.timesStarted == 2)
        airPods.read(pitch: 0)
        #expect(service.hasData)
    }

    @Test("losing the AirPods means no data, until they are back")
    func disconnect() async {
        service.start()
        airPods.read(pitch: 0)
        airPods.disconnect()
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
        #expect(!service.hasData)
        airPods.read(pitch: 0)
        #expect(service.hasData)
    }

    @Test("says so when headphone motion is not available, and recovers once it is")
    func unavailable() {
        airPods.available = false
        service.start()
        #expect(service.lastError != nil)
        #expect(!airPods.isStreaming)

        airPods.available = true
        service.start()
        #expect(service.lastError == nil)
        #expect(airPods.isStreaming)
    }

    @Test("stopping puts an error away, whether from the sensor or for want of one", arguments: [true, false])
    func errorEndsWithStop(available: Bool) {
        airPods.available = available
        service.start()
        airPods.fail(CocoaError(.featureUnsupported))
        #expect(service.lastError != nil)
        service.stop()
        #expect(service.lastError == nil)
    }

    @Test("a sensor error is shown, then goes away with the next good reading")
    func sensorError() {
        service.start()
        airPods.fail(CocoaError(.featureUnsupported))
        #expect(service.lastError != nil)
        airPods.read(pitch: 0)
        #expect(service.lastError == nil)
    }
}
