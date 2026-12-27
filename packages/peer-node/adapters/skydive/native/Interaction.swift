import Cocoa

// The OS supplies aggregate event counters. Never install an event tap or
// collect key codes, mouse coordinates, audio, window contents or app history.
struct InputEpoch: Equatable {
    let counts: [UInt32]
    static func sample() -> InputEpoch {
        let types: [CGEventType] = [.keyDown, .flagsChanged, .mouseMoved, .leftMouseDown,
            .rightMouseDown, .otherMouseDown, .scrollWheel, .leftMouseDragged,
            .rightMouseDragged, .otherMouseDragged]
        return InputEpoch(counts: types.map {
            CGEventSource.counterForEventType(.hidSystemState, eventType: $0)
        })
    }
    static var humanBusy: Bool {
        let types: [CGEventType] = [.mouseMoved, .keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel]
        return types.contains {
            CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < 0.35
        } || CGEventSource.buttonState(.hidSystemState, button: .left)
          || CGEventSource.buttonState(.hidSystemState, button: .right)
    }
}

// One instance lives exactly as long as the native lock. Never reattach
// an in-flight operation to a reopened app or another launcher window.
final class Interaction {
    static let interrupted = BridgeError("interrupted", "User activity or a changed panel. Verify the task manually. No automatic resume.")
    private let initial = InputEpoch.sample()
    private let busy = InputEpoch.humanBusy
    private var original: NSRunningApplication?
    private var panel: AXUIElement?
    private var detached = false

    func checkInput() throws {
        try Task.checkCancellation()
        guard !detached, !busy, initial == InputEpoch.sample() else {
            detached = true
            throw Self.interrupted
        }
    }

    func check(_ composer: Composer) throws {
        try checkInput()
        guard let app = composer.process, !app.isTerminated, app.bundleIdentifier == appID,
              composer.state.composer == "text", !composer.state.locked,
              composer.state.accessibility, composer.state.screenRecording,
              let editor = composer.editor, let window: AXUIElement = value(editor, "AXWindow"),
              value(window, "AXTitle") == "Skydive Launcher" else {
            detached = true
            throw Self.interrupted
        }
        if let original, let panel {
            guard !original.isTerminated, original.isEqual(app), CFEqual(panel, window) else {
                detached = true
                throw Self.interrupted
            }
        } else {
            original = app
            panel = window
        }
    }
}
