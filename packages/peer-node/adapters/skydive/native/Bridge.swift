import Cocoa

struct Request: Decodable {
    let action: String
    let instruction: String?
}

struct Result: Encodable {
    var state: State?
    var reservation: Reservation?
    var outcome: String?
    var overlays: [Overlay]?
    var error: BridgeError?
}

#if !PEERNODE_LOCK_TEST
@main
#endif
struct Bridge {
    static func sharedStatus() throws -> Result {
        var state = Composer(metadataOnly: true).state
        var snapshot = try SessionLock.inspect()
        // AX can briefly lose the nonactivating panel during transitions.
        // Retry the observation only. Keep unknown if evidence is missing.
        for _ in 0..<2 {
            guard snapshot.marked, state.running, state.accessibility, !state.locked,
                  state.activity == "unknown", state.composer != "voice" else { break }
            try pause(0.09)
            state = Composer(metadataOnly: true).state
            snapshot = try SessionLock.inspect()
        }
        return Result(state: state, reservation: Reservation(snapshot, activity: state.activity))
    }

    @MainActor static func handle(_ input: Request, session: SessionLock) async throws -> Result {
        let current = Composer(metadataOnly: true)
        try session.interaction.check(current)
        switch input.action {
        case "status":
            return Result(state: current.state)
        case "read":
            guard !current.state.hasDraft, ["idle", "working"].contains(current.state.activity) else { throw Interaction.interrupted }
            guard current.state.screenRecording else {
                throw BridgeError("screen_recording_required", "Allow \(permissionOwner) in Screen & System Audio Recording to read Skydive replies.")
            }
            guard !current.state.locked else { throw BridgeError("locked", "Unlock the Mac first.") }
            guard let pid = current.process?.processIdentifier else { return Result(overlays: []) }
            let overlays = try await readOverlays(pid: pid)
            let after = Composer(metadataOnly: true)
            try session.interaction.check(after)
            guard !after.state.hasDraft, after.state.activity == current.state.activity else { throw Interaction.interrupted }
            return Result(overlays: overlays)
        case "run", "steer":
            guard let text = input.instruction, text.utf16.count <= 8000,
                !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !text.contains("\0") else {
                throw BridgeError("invalid_instruction", "Provide 1–8000 characters of nonblank text.")
            }
            return Result(state: try Composer.submit(text, steer: input.action == "steer", session: session))
        case "stop":
            let control = Composer()
            try session.interaction.check(control)
            return Result(state: try control.cancel(session: session))
        default:
            throw BridgeError("unsupported", "Unknown Skydive command.")
        }
    }

    private static func write(_ result: Result) {
        if var data = try? JSONEncoder().encode(result) {
            data.append(10)
            FileHandle.standardOutput.write(data)
        }
    }

    @MainActor private static func respond(_ data: Data, _ session: SessionLock) async {
        do {
            let input = try JSONDecoder().decode(Request.self, from: data)
            write(try await handle(input, session: session))
        } catch let error as BridgeError { write(Result(error: error)) }
        catch { write(Result(error: BridgeError("native_error", error.localizedDescription))) }
    }

    @MainActor static func main() async {
        _ = NSScreen.screens
        do {
            if CommandLine.arguments.dropFirst().first == "--status" {
                write(try sharedStatus())
                return
            }
            guard CommandLine.arguments.dropFirst().first == "--session" else {
                throw BridgeError("unsupported", "Use --status or the MCP server.")
            }
            let session = try SessionLock()
            defer { withExtendedLifetime(session) {} }
            // Reuse this helper until completion. Unexpected EOF leaves the lock marker.
            write(Result(outcome: "guarded_v2"))
            while let line = readLine() {
                if line == "finish" { session.finish(); return }
                await respond(Data(line.utf8), session)
            }
        } catch let error as BridgeError { write(Result(error: error)) }
        catch { write(Result(error: BridgeError("lock", "Cannot reserve Skydive."))) }
    }
}
