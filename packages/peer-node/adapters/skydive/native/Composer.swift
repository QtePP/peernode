import Cocoa

struct BridgeError: Error, Codable {
    let code: String
    let message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
}

let appID = "com.openai.sky.dive"
let permissionOwner = "the MCP host"
let home = FileManager.default.homeDirectoryForCurrentUser
let locations = [
    home.appending(path: ".codex/skydive/Skydive.app"),
    URL(filePath: "/Applications/ChatGPT.app/Contents/Resources/Skydive.app"),
    URL(filePath: "/Applications/Codex.app/Contents/Resources/Skydive.app"),
    URL(filePath: "/Applications/Skydive.app")
]

private func app() -> NSRunningApplication? {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: appID).filter { !$0.isTerminated }
    return apps.count == 1 ? apps.first : nil
}

func value<T>(_ element: AXUIElement, _ key: String) -> T? {
    var ref: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &ref) == .success else { return nil }
    return ref as? T
}

private func children(_ element: AXUIElement) -> [AXUIElement] {
    value(element, "AXChildren") ?? []
}

func walk(_ element: AXUIElement, depth: Int = 10) -> [AXUIElement] {
    if depth == 0 { return [element] }
    return [element] + children(element).flatMap { walk($0, depth: depth - 1) }
}

func press(_ element: AXUIElement?) throws {
    guard let element, value(element, "AXEnabled") != false,
          AXUIElementPerformAction(element, "AXPress" as CFString) == .success else {
        throw BridgeError("control_unavailable", "Skydive did not accept the menu or button press.")
    }
}

// The launcher is a nonactivating panel. Even when another app is frontmost,
// deliver only to Skydive's PID, and never fall back to system-wide keystrokes.
private enum Key: CGKeyCode { case space = 49, delete = 51, enter = 36 }

private func send(_ key: Key, to process: NSRunningApplication) throws {
    guard !process.isTerminated, process.bundleIdentifier == appID,
          let source = CGEventSource(stateID: .privateState),
          let down = CGEvent(keyboardEventSource: source, virtualKey: key.rawValue, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: key.rawValue, keyDown: false) else {
        throw BridgeError("input_unavailable", "Could not create a Skydive keyboard event.")
    }
    down.flags = []
    up.flags = []
    down.postToPid(process.processIdentifier)
    usleep(25000)
    up.postToPid(process.processIdentifier)
}

struct State: Codable {
    let installed: Bool
    let version: String?
    let running: Bool
    let accessibility: Bool
    let screenRecording: Bool
    let locked: Bool
    let composer: String
    let activity: String
    let hasDraft: Bool
    let focused: Bool
}

struct Composer {
    let process: NSRunningApplication?
    let state: State
    let editor: AXUIElement?
    let stop: AXUIElement?
    let session: [AXUIElement]
    let draft: String?
    let placeholderVisible: Bool

    init(metadataOnly: Bool = false) {
        let proc = app()
        process = proc
        let bundle = (proc?.bundleURL.map { [$0] } ?? locations)
            .compactMap { Bundle(url: $0) }.first { $0.bundleIdentifier == appID }
        let ax = AXIsProcessTrusted()
        let screen = CGPreflightScreenCaptureAccess()
        let locked = (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true
        var nodes: [AXUIElement] = []
        var menu: [AXUIElement] = []
        var mode = proc == nil ? "not_running" : "hidden"
        if let proc, ax {
            let root = AXUIElementCreateApplication(proc.processIdentifier)
            AXUIElementSetMessagingTimeout(root, 1.5)
            let windows: [AXUIElement]? = value(root, "AXWindows")
            if windows == nil { mode = "unavailable" }
            let panels = windows?.filter { value($0, "AXTitle") == "Skydive Launcher" } ?? []
            if !panels.isEmpty {
                mode = "unrecognized"
                if panels.count == 1 { nodes = walk(panels[0]) }
            }
            if let bar: AXUIElement = value(root, "AXMenuBar"),
               let item = children(bar).first(where: { value($0, "AXTitle") == "Session" }) {
                menu = walk(item, depth: 2)
            }
        } else if !ax { mode = "permission_required" }
        session = menu
        var fields: [AXUIElement] = []
        var buttons: [(name: String, node: AXUIElement)] = []
        var working = false
        var usagePause = false
        var placeholder = false
        for node in nodes {
            let role: String = value(node, "AXRole") ?? ""
            let label: String = value(node, "AXDescription") ?? ""
            if role == "AXTextArea", label == "Instructions" { fields.append(node) }
            if role == "AXButton", !label.isEmpty { buttons.append((label, node)) }
            if label == "Working" { working = true }
            if label == "Usage", let text: String = value(node, "AXValue"),
               text.localizedCaseInsensitiveContains("paused") { usagePause = true }
            if metadataOnly { continue }
            if role == "AXStaticText", value(node, "AXValue") == "Control computer" { placeholder = true }
        }
        let field = fields.count == 1 ? fields.first : nil
        let names = buttons.map(\.name)
        if field != nil { mode = "text" }
        if names.contains(where: { $0.localizedCaseInsensitiveContains("voice input") ||
            $0.localizedCaseInsensitiveContains("stop listening") || $0 == "Stop Voice" }) {
            mode = "voice"
        }
        // On build 1002518 the stop button also exists when idle, under the mic.
        // During work it moves after the mic in the AX tree. "Working" can blink.
        let stopIndex = names.firstIndex(of: "Stop Skydive")
        let speakIndex = names.firstIndex(of: "Speak to Skydive")
        var activity = "unknown"
        if let stopIndex, let speakIndex, mode == "text" {
            activity = speakIndex < stopIndex ? "working" : "idle"
        }
        if working { activity = "working" }
        // During a usage pause the mic/stop order looks idle, even though
        // the same task is still live. Never press Continue automatically.
        if usagePause || names.contains("Continue") { activity = "usage_paused" }
        stop = stopIndex.map { buttons[$0].node }
        editor = field
        placeholderVisible = placeholder
        draft = metadataOnly ? nil : field.flatMap { value($0, "AXValue") }
        let length: Int? = field.flatMap { value($0, "AXNumberOfCharacters") }
        // An unreadable field is not evidence of an empty composer.
        let hasDraft = field != nil && (metadataOnly ? length != 0 : draft != "")
        state = State(installed: bundle != nil, version: bundle?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            running: proc != nil, accessibility: ax, screenRecording: screen, locked: locked,
            composer: mode, activity: activity, hasDraft: hasDraft,
            focused: field.flatMap { value($0, "AXFocused") } ?? false)
    }

    func menuItem(_ title: String) -> AXUIElement? {
        session.first { value($0, "AXTitle") == title }
    }

    func preflight() throws {
        guard state.installed else {
            throw BridgeError("not_installed", "Install ChatGPT for Mac and complete Skydive setup.")
        }
        guard state.accessibility else {
            throw BridgeError("accessibility_required", "Allow \(permissionOwner) in macOS Accessibility, then reconnect the MCP client.")
        }
        guard !state.locked else { throw BridgeError("locked", "Unlock the Mac to use Skydive.") }
        guard state.composer != "voice" else {
            throw BridgeError("voice_active", "Switch Skydive to text mode first. The bridge leaves voice sessions alone.")
        }
        guard state.activity != "usage_paused" else {
            throw BridgeError("usage_paused", "Skydive is waiting for a usage decision on this Mac. Leave the current task intact.")
        }
        guard !state.hasDraft else {
            throw BridgeError("draft_present", "The Skydive composer already contains a draft. It was left intact.")
        }
    }

    // Local variant: never launch Skydive, unhide a panel, or change input mode.
    static func open() throws -> Composer {
        let current = Composer()
        try current.preflight()
        guard current.state.composer == "text", current.editor != nil else {
            throw BridgeError("text_mode_required", "Keep Skydive's text composer open and empty. Nothing was launched.")
        }
        guard current.state.screenRecording else {
            throw BridgeError("screen_recording_required", "Reply OCR is unavailable. No task was sent.")
        }
        return current
    }

    func ready(steer: Bool) throws {
        try preflight()
        guard state.composer == "text", draft == "", state.activity != "unknown" else {
            throw BridgeError("unknown_state", "Could not verify an empty Skydive text composer and its controls.")
        }
        guard !steer || state.activity == "working" else {
            throw BridgeError("not_working", "Skydive is no longer working. Do not send a follow-up.")
        }
        guard steer || state.activity != "working" else {
            throw BridgeError("busy", "Skydive is working. Wait, or use node_cua_steer to give it a follow-up.")
        }
    }

    // AXFocused can lag behind the app's first responder. A different window
    // or control always wins over a stale positive flag on the text area.
    private func targetsEditor() -> Bool {
        guard let process, !process.isTerminated, let editor,
              let panel: AXUIElement = value(editor, "AXWindow"),
              value(panel, "AXTitle") == "Skydive Launcher" else { return false }
        let app = AXUIElementCreateApplication(process.processIdentifier)
        let window: AXUIElement? = value(app, "AXFocusedWindow")
        let field: AXUIElement? = value(app, "AXFocusedUIElement")
        return InputCheck.focused(flag: state.focused,
                                  matchingWindow: window.map { CFEqual($0, panel) },
                                  matchingField: field.map { CFEqual($0, editor) })
    }

    private func sameEditor(as other: Composer) -> Bool {
        guard let process, !process.isTerminated, let editor, let field = other.editor else { return false }
        return process.processIdentifier == other.process?.processIdentifier && CFEqual(editor, field)
    }

    private func refresh(steer: Bool) throws -> Composer {
        let current = Composer()
        try current.ready(steer: steer)
        guard sameEditor(as: current), current.state.activity == state.activity else { throw InputCheck.changed }
        return current
    }

    // Only retry while the field is positively empty. After a key is posted
    // the only permitted follow-up key here is Delete for our observed space.
    private func probe(_ interaction: Interaction) throws -> Composer {
        guard let process else { throw InputCheck.changed }
        return try InputCheck.probe(
            sendSpace: { try interaction.check(self); try send(.space, to: process) },
            observe: {
                let snapshot = Composer()
                let valid = sameEditor(as: snapshot) && snapshot.state.activity == state.activity
                    && snapshot.state.composer == "text" && !snapshot.state.locked && snapshot.targetsEditor()
                return (snapshot, valid ? snapshot.draft : nil, snapshot.placeholderVisible)
            },
            deleteSpace: { try interaction.check(self); try send(.delete, to: process) },
            wait: { Thread.sleep(forTimeInterval: 0.06) }
        )
    }

    // Do not raise a window, create a focus-restoration panel or repeat
    // a key event. A single request is limited to the pinned text field.
    @MainActor func prepareInput(steer: Bool, interaction: Interaction) throws -> Composer {
        try ready(steer: steer)
        try interaction.check(self)
        guard let field = editor, CGPreflightPostEventAccess() else {
            throw BridgeError("input_permission", "Check macOS Accessibility for this host.")
        }
        if !targetsEditor() {
            try interaction.check(self)
            guard AXUIElementSetAttributeValue(field, "AXFocused" as CFString, kCFBooleanTrue) == .success else {
                throw InputCheck.changed
            }
        }
        for poll in 0..<8 {
            if poll > 0 { try pause(0.08) }
            let current = try refresh(steer: steer)
            try interaction.check(current)
            if current.targetsEditor(), current.placeholderVisible {
                let verified = try current.probe(interaction)
                let cleared = try verified.refresh(steer: steer)
                guard cleared.placeholderVisible, cleared.targetsEditor() else { throw InputCheck.changed }
                try interaction.check(cleared)
                return cleared
            }
        }
        throw InputCheck.changed
    }

    @MainActor static func submit(_ instruction: String, steer: Bool, session: SessionLock) throws -> State {
        let current = try open().prepareInput(steer: steer, interaction: session.interaction)
        guard let editor = current.editor, let proc = current.process,
              value(editor, "AXValue") == "" else { throw InputCheck.changed }
        try Task.checkCancellation()
        try session.interaction.check(current)
        guard AXUIElementSetAttributeValue(editor, "AXValue" as CFString, instruction as CFString) == .success else {
            throw BridgeError("write_failed", "Skydive rejected text input. No Return key was sent.")
        }
        try pause(0.24)
        let filled = Composer()
        guard filled.draft == instruction, !filled.placeholderVisible, filled.state.composer == "text",
              !filled.state.locked, current.sameEditor(as: filled), filled.targetsEditor(),
              filled.state.activity == current.state.activity else {
            throw BridgeError("draft_changed", "The field or activity changed before submission. No Return key was sent. Inspect the composer.")
        }
        try Task.checkCancellation()
        try session.submitting()
        try session.interaction.check(filled)
        try send(.enter, to: proc)
        for _ in 0..<28 {
            try pause(0.10)
            let after = Composer()
            try session.interaction.check(after)
            if after.process?.processIdentifier == proc.processIdentifier, after.draft == "",
               after.state.composer == "text", after.state.activity == "working" {
                return after.state
            }
        }
        // Never retry Return, clear a changed draft or imply that the task succeeded.
        throw BridgeError("unconfirmed", "Skydive did not confirm submission. Check its composer and the target manually. Do not resend. A draft may remain.")
    }

    func cancel(session: SessionLock) throws -> State {
        try preflight()
        guard state.composer != "voice" else {
            throw BridgeError("voice_active", "Use Skydive's waveform to end a voice session.")
        }
        if state.activity == "idle" || state.composer == "hidden" || process == nil { return state }
        guard state.activity == "working" else {
            throw BridgeError("unknown_state", "Cannot identify the active Skydive stop control. Use Esc twice on the Mac.")
        }
        try session.interaction.check(self)
        try press(stop)
        for _ in 0..<20 {
            try pause(0.1)
            let after = Composer(metadataOnly: true)
            try session.interaction.check(after)
            if after.state.activity == "idle" { return after.state }
        }
        throw BridgeError("stop_unconfirmed", "Stop was pressed. Verify Skydive or press Esc twice on the Mac.")
    }
}

func pause(_ seconds: Double) throws {
    try Task.checkCancellation()
    Thread.sleep(forTimeInterval: seconds)
}
