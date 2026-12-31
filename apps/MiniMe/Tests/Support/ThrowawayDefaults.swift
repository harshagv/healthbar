import Foundation

/// A real `UserDefaults` domain that exists for the length of one test.
///
/// Named by a path in the temporary directory rather than by a plain suite
/// name, because removing a plain one still leaves an empty plist behind in
/// ~/Library/Preferences, one more for every test ever run.
final class ThrowawayDefaults {

    let values: UserDefaults
    private let folder: URL
    private let domain: String

    init() {
        folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("MiniMeTests-\(UUID().uuidString)")
        domain = folder.appendingPathComponent("defaults").path
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            preconditionFailure("no temporary directory to test in: \(error)")
        }
        values = UserDefaults(suiteName: domain)!
    }

    deinit {
        values.removePersistentDomain(forName: domain)
        try? FileManager.default.removeItem(at: folder)
    }
}
