#if PEERNODE_LOCK_TEST
import Foundation

// Temporary directory only. Exercise the same file lock from two processes.
// No live client, desktop calls, or test-only action in the shipped helper.
@main enum LockTest {
    static func main() throws {
        if CommandLine.arguments.count == 2 {
            do {
                let lock = try SessionLock()
                withExtendedLifetime(lock) { print("acquired") }
            } catch let e as BridgeError { print(e.code) }
            return
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("cua-lock-\(ProcessInfo.processInfo.processIdentifier)")
        guard !FileManager.default.fileExists(atPath: root.path) else { exit(3) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        func contender() throws -> String {
            let child = Process()
            child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
            child.arguments = [root.path]
            let out = Pipe()
            child.standardOutput = out
            try child.run()
            let response = out.fileHandleForReading.readDataToEndOfFile()
            child.waitUntilExit()
            guard child.terminationStatus == 0 else { throw SessionLock.busy }
            return String(decoding: response, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        SessionLock.testRoot = root.path
        do {
            let first = try SessionLock()
            try withExtendedLifetime(first) {
                guard try contender() == "busy" else { throw SessionLock.busy }
            }
        }
        guard try contender() == "acquired" else { throw SessionLock.busy }
        print("PASS native lock: separate process refused during ownership and admitted after release")
    }
}
#endif
