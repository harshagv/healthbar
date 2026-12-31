import Foundation
import CoreAudio

/// Reports whether AirPods / headphones are the current audio output — so the
/// UI can show "connected" even when upright monitoring is stopped (the motion
/// stream only reports connection while it's actively running).
final class AudioDeviceMonitor: ObservableObject {

    @Published private(set) var headphonesConnected = false
    @Published private(set) var deviceName = ""

    private let currentOutput: () -> (name: String, transport: UInt32)?

    /// `currentOutput` is there for the tests, which can't plug anything in.
    init(currentOutput: @escaping () -> (name: String, transport: UInt32)? = AudioDeviceMonitor.defaultOutput) {
        self.currentOutput = currentOutput
        refresh()
        addListener()
    }

    func refresh() {
        guard let (name, transport) = currentOutput() else {
            headphonesConnected = false
            deviceName = ""
            return
        }
        let lower = name.lowercased()

        deviceName = name
        headphonesConnected =
            lower.contains("airpods") ||
            lower.contains("beats") ||
            lower.contains("headphone") ||
            transport == kAudioDeviceTransportTypeBluetooth ||
            transport == kAudioDeviceTransportTypeBluetoothLE
    }

    // MARK: CoreAudio plumbing

    static func defaultOutput() -> (name: String, transport: UInt32)? {
        defaultOutputDevice().map { (name(of: $0), transportType(of: $0)) }
    }

    private static func defaultOutputDevice() -> AudioDeviceID? {
        var deviceID = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        let status = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
        return status == noErr ? deviceID : nil
    }

    private static func name(of device: AudioDeviceID) -> String {
        var cfName: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceNameCFString,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        let status = AudioObjectGetPropertyData(device, &address, 0, nil, &size, &cfName)
        guard status == noErr, let cfName else { return "" }
        return cfName.takeRetainedValue() as String
    }

    private static func transportType(of device: AudioDeviceID) -> UInt32 {
        var transport = UInt32(0)
        var size = UInt32(MemoryLayout<UInt32>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyTransportType,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        _ = AudioObjectGetPropertyData(device, &address, 0, nil, &size, &transport)
        return transport
    }

    private func addListener() {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(
            AudioObjectID(kAudioObjectSystemObject), &address, DispatchQueue.main
        ) { [weak self] _, _ in
            self?.refresh()
        }
    }
}
