// Legacy Remote.app: a window and a menu bar icon around the Python bridge.
//
// The app starts the bridge (Resources/bridge) with --app and talks to it in JSON lines; see
// bridge/legacy_remote/app_link.py. Running the bridge from here, rather than from Terminal,
// means macOS gives its permissions to Legacy Remote alone.

import AppKit
import ApplicationServices

// MARK: - Finding Python

/// A Python 3 to run the bridge with. /usr/bin/python3 is only a stand-in that offers to install
/// Apple's Command Line Tools until they are there, so check for them first.
func findPython() -> String? {
    let check = Process()
    check.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
    check.arguments = ["-p"]
    check.standardOutput = FileHandle.nullDevice
    check.standardError = FileHandle.nullDevice
    if (try? check.run()) != nil {
        check.waitUntilExit()
        if check.terminationStatus == 0 { return "/usr/bin/python3" }
    }
    return ["/opt/homebrew/bin/python3", "/usr/local/bin/python3",
            "/Library/Frameworks/Python.framework/Versions/Current/bin/python3"]
        .first { FileManager.default.isExecutableFile(atPath: $0) }
}

// MARK: - The bridge process

final class BridgeProcess {
    var onEvent: (([String: Any]) -> Void)?
    var onExit: ((Int32) -> Void)?
    private let process = Process()
    private let input = Pipe()
    private var buffer = Data()

    func start(python: String, arguments: [String]) throws {
        let resources = Bundle.main.resourceURL!
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: python)
        process.arguments = ["-m", "legacy_remote", "--app"] + arguments
        process.currentDirectoryURL = resources.appendingPathComponent("bridge")
        var environment = ProcessInfo.processInfo.environment
        environment["PYTHONDONTWRITEBYTECODE"] = "1"   // new files would break the app's signature
        environment["PYTHONIOENCODING"] = "utf-8"
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = output                 // Python's own errors end up in the log
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
            } else {
                DispatchQueue.main.async { self?.received(data) }
            }
        }
        process.terminationHandler = { [weak self] process in
            let status = process.terminationStatus
            // Let the last lines arrive first.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self?.onExit?(status) }
        }
        try process.run()
    }

    func send(_ message: [String: Any]) {
        guard process.isRunning,
              var data = try? JSONSerialization.data(withJSONObject: message) else { return }
        data.append(0x0A)
        try? input.fileHandleForWriting.write(contentsOf: data)
    }

    /// Closing its input asks the bridge to stop; it releases the MIDI ports on the way out.
    func stop() {
        onExit = nil
        try? input.fileHandleForWriting.close()
        let deadline = Date().addingTimeInterval(2)
        while process.isRunning && Date() < deadline { usleep(20_000) }
        if process.isRunning { process.terminate() }
    }

    private func received(_ data: Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of: 0x0A) {
            let line = Data(buffer[buffer.startIndex..<end])
            buffer = Data(buffer[buffer.index(after: end)...])
            if let event = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] {
                onEvent?(event)
            } else if let text = String(data: line, encoding: .utf8), !text.isEmpty {
                onEvent?(["event": "log", "text": text])
            }
        }
    }
}

// MARK: - Accessibility

/// When the permission is removed, macOS can keep answering "allowed" to a process that had it,
/// and then wouldn't prompt for it either. A new process gets the real answer, so the app runs
/// itself with one of these arguments; macOS counts it as the same app.
enum AccessibilityHelper: String {
    case check = "--check-accessibility"
    case ask = "--ask-accessibility"

    /// In the new process: answer with the exit code.
    static func runIfAsked() {
        guard CommandLine.arguments.count == 2,
              let request = AccessibilityHelper(rawValue: CommandLine.arguments[1]) else { return }
        let allowed = request == .ask ? promptForAccessibility() : AXIsProcessTrusted()
        exit(allowed ? 0 : 1)
    }

    /// In the app: `done` gets the answer on the main thread, or nil if there was none.
    func run(_ done: @escaping (Bool?) -> Void) {
        let process = Process()
        process.executableURL = Bundle.main.executableURL
        process.arguments = [rawValue]
        process.terminationHandler = { process in
            let answer: Bool? = process.terminationReason != .exit ? nil
                : process.terminationStatus == 0 ? true : process.terminationStatus == 1 ? false : nil
            DispatchQueue.main.async { done(answer) }
        }
        do { try process.run() } catch { done(nil) }
    }
}

/// macOS shows its own prompt, with a button to System Settings.
@discardableResult
func promptForAccessibility() -> Bool {
    let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    return AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
}

// MARK: - Light or dark

enum Appearance: String, CaseIterable {
    case system, light, dark

    var title: String {
        switch self {
        case .system: return "Follow System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    static var saved: Appearance {
        get { Appearance(rawValue: UserDefaults.standard.string(forKey: "appearance") ?? "") ?? .system }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "appearance") }
    }

    /// For all of the app's windows. The menu bar icon keeps to the menu bar's own colors.
    func apply() {
        switch self {
        case .system: NSApp.appearance = nil
        case .light: NSApp.appearance = NSAppearance(named: .aqua)
        case .dark: NSApp.appearance = NSAppearance(named: .darkAqua)
        }
    }
}

// MARK: - The colors on the devices

/// For every device's page; the window's own light or dark is Appearance, above.
enum DeviceColors: String, CaseIterable {
    case grey, dark

    var title: String { self == .grey ? "Grey" : "Dark" }

    static var saved: DeviceColors {
        get { DeviceColors(rawValue: UserDefaults.standard.string(forKey: "deviceColors") ?? "") ?? .grey }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "deviceColors") }
    }
}

// MARK: - New versions

enum Links {
    static let website = URL(string: "https://bsalgueiro.github.io/legacy-remote/")!
    static let guide = URL(string: "https://bsalgueiro.github.io/legacy-remote/guide")!
    static let project = URL(string: "https://github.com/bsalgueiro/legacy-remote")!
    /// The app itself. The release page also lists GitHub's own "Source code" files, easy to take
    /// for the app, so the app only sends people there to read what's new.
    static let download = URL(string: "https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip")!
    static let whatsNew = URL(string: "https://github.com/bsalgueiro/legacy-remote/releases/latest")!
    static let latest = URL(string: "https://api.github.com/repos/bsalgueiro/legacy-remote/releases/latest")!
    /// Beta Features builds are pre-releases tagged "beta-<build>", which "latest" never returns.
    static let releases = URL(string: "https://api.github.com/repos/bsalgueiro/legacy-remote/releases?per_page=30")!
    static func betaRelease(_ build: String) -> URL {
        URL(string: "https://github.com/bsalgueiro/legacy-remote/releases/tag/beta-\(build)")!
    }
}

/// The stable app, or Legacy Remote Beta Features, built from the `next` branch with
/// `macos/build.sh --beta`. The beta has its own bundle id (so its own settings and Accessibility
/// entry), and its bridge its own port, MIDI port names and paired devices, so both can run at once.
enum Edition {
    private static let info = Bundle.main.infoDictionary ?? [:]
    static let isBeta = info["LegacyRemoteBeta"] as? Bool ?? false
    static let name = info["CFBundleName"] as? String ?? "Legacy Remote"
    static let version = info["CFBundleShortVersionString"] as? String ?? "0"
    static let build = info["CFBundleVersion"] as? String ?? "0"
    static let betaPort = "8766"
    static var bridgeArguments: [String] {
        isBeta ? ["--port", betaPort, "--name", name, "--data-folder", name, "--beta"] : []
    }
    /// The amber of the BETA band on its icon and the stamp on its pages.
    static let amber = NSColor(srgbRed: 0xf5 / 255.0, green: 0xa6 / 255.0, blue: 0x23 / 255.0, alpha: 1)

    /// A small amber "BETA" pill, next to the name in the window.
    static func pill() -> NSView {
        let label = NSTextField(labelWithString: "BETA")
        label.font = .systemFont(ofSize: 10, weight: .bold)
        label.textColor = NSColor(white: 0.11, alpha: 1)
        label.translatesAutoresizingMaskIntoConstraints = false
        let pill = NSView()
        pill.wantsLayer = true
        pill.layer?.backgroundColor = amber.cgColor
        pill.layer?.cornerRadius = 4
        pill.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: 6),
            label.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -6),
            label.topAnchor.constraint(equalTo: pill.topAnchor, constant: 2),
            label.bottomAnchor.constraint(equalTo: pill.bottomAnchor, constant: -2)])
        return pill
    }
}

/// Asks GitHub for the number of the latest release. It only looks: the user downloads it.
/// The beta compares build numbers with the newest "beta-<build>" pre-release instead.
enum Updates {
    static let current = Edition.isBeta ? Edition.build : Edition.version
    private static let defaults = UserDefaults.standard

    /// How a version is shown: "0.4.1", or "Build 812" for the beta.
    static func label(_ version: String) -> String { Edition.isBeta ? "Build \(version)" : version }

    static var automatic: Bool {
        get { defaults.object(forKey: "checkForUpdates") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "checkForUpdates") }
    }

    /// Once a day, also when the app is opened more often than that.
    static var isDue: Bool {
        guard automatic else { return false }
        guard let last = defaults.object(forKey: "lastUpdateCheck") as? Date else { return true }
        return abs(last.timeIntervalSinceNow) > 24 * 3600
    }

    /// The newer version found last time, if this isn't it yet.
    static var available: String? {
        guard let latest = defaults.string(forKey: "latestVersion"), isNewer(latest, than: current) else { return nil }
        return latest
    }

    static func isNewer(_ version: String, than other: String) -> Bool {
        version.compare(other, options: .numeric) == .orderedDescending
    }

    /// "v0.3.0" -> "0.3.0"; nil for anything that isn't a version.
    static func version(from data: Data?) -> String? {
        if Edition.isBeta { return betaBuild(from: data) }
        guard let data = data, let release = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let tag = release["tag_name"] as? String,
              tag.range(of: "^v?[0-9]+(\\.[0-9]+){1,3}$", options: .regularExpression) != nil else { return nil }
        return tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
    }

    /// The highest build among the "beta-<build>" releases, as "812" ("0" if there are none yet).
    static func betaBuild(from data: Data?) -> String? {
        guard let data = data, let releases = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
            return nil
        }
        let builds = releases.compactMap { release -> Int? in
            guard let tag = release["tag_name"] as? String, tag.hasPrefix("beta-"),
                  release["draft"] as? Bool != true else { return nil }
            return Int(tag.dropFirst(5))
        }
        return String(builds.max() ?? 0)
    }

    static var download: URL {
        guard Edition.isBeta, let build = available else { return Links.download }
        return Links.betaRelease(build)
    }

    /// `done` gets false on the main thread if GitHub couldn't be reached.
    static func check(_ done: @escaping (Bool) -> Void) {
        let url = Edition.isBeta ? Links.releases : Links.latest
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        URLSession.shared.dataTask(with: request) { data, _, _ in
            let latest = version(from: data)
            DispatchQueue.main.async {
                if let latest = latest {
                    defaults.set(latest, forKey: "latestVersion")
                    defaults.set(Date(), forKey: "lastUpdateCheck")
                }
                done(latest != nil)
            }
        }.resume()
    }
}

// MARK: - QR code

/// A QR code that opens the page on a device and pairs it. Drawn on this Mac, by macOS: the
/// address and the pairing code aren't sent anywhere.
enum QRCode {
    /// What the code holds. The numeric address, because older Android can't open ".local" names.
    /// The pairing code goes after "#", a part of the address that browsers never send (web/pair.js).
    static func link(addresses: [String], code: String?) -> String? {
        let numeric = addresses.first { URL(string: $0)?.host?.allSatisfy { $0.isNumber || $0 == "." } == true }
        guard let address = numeric ?? addresses.first else { return nil }
        return address + "/" + (code.map { "#pair=" + $0.filter { $0.isNumber } } ?? "")
    }

    /// Black on white, also in dark mode, with the empty margin that scanners need.
    static func image(_ text: String, side: CGFloat) -> NSImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage,
              let squares = CIContext().createCGImage(output, from: output.extent) else { return nil }
        // Core Image leaves a margin of one square; scanners want four.
        let margin = side * 3 / (output.extent.width + 6)
        return NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            NSColor.white.setFill()
            NSBezierPath(roundedRect: rect, xRadius: 8, yRadius: 8).fill()
            let context = NSGraphicsContext.current
            context?.imageInterpolation = .none
            context?.cgContext.draw(squares, in: rect.insetBy(dx: margin, dy: margin))
            return true
        }
    }
}

// MARK: - The app

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let bridge = BridgeProcess()
    private var window: NSWindow!
    private var logWindow: NSWindow?
    private let logView = NSTextView()
    private var logText = ""
    private var statusItem: NSStatusItem!
    private var activity: NSObjectProtocol?
    private var trusted: Bool?
    private var checkAfresh: Date?      // ask AccessibilityHelper, at least until then
    private var checking = false
    private var status: [String: Any] = [:]
    private var failed = false

    private let stateLabel = NSTextField(labelWithString: "Starting…")
    private let pauseButton = NSButton(title: "Pause Devices", target: nil, action: nil)
    private var pauseItems: [NSMenuItem] = []
    private let addressStack = NSStackView()
    private let codeLabel = NSTextField(labelWithString: "–")
    private lazy var codeWidth = codeLabel.widthAnchor.constraint(equalToConstant: 0)
    private let codeButton = NSButton(title: "", target: nil, action: nil)
    private let newCodeButton = NSButton(title: "New Code…", target: nil, action: nil)
    private var codeHidden = UserDefaults.standard.bool(forKey: "hidePairingCode")
    private let codeNote = NSTextField(labelWithString: "Only needed the first time on each device.")
    private let devicesLabel = NSTextField(labelWithString: "")
    private let qrView = NSImageView()
    private let qrNote = NSTextField(labelWithString: "")
    private let qrStack = NSStackView()
    private var qrLink: String?
    private let colorsLabel = NSTextField(labelWithString: "Theme on the devices:")
    private let colorsControl = NSSegmentedControl(labels: DeviceColors.allCases.map { $0.title },
                                                   trackingMode: .selectOne, target: nil, action: nil)
    private let permissionLabel = NSTextField(wrappingLabelWithString: "")
    private let permissionButton = NSButton(title: "Allow…", target: nil, action: nil)
    private let removeButton = NSButton(title: "Remove in Settings…", target: nil, action: nil)
    private let versionLabel = NSTextField(labelWithString: "")
    private let updateButton = NSButton(title: "", target: nil, action: nil)
    private var automaticItem: NSMenuItem!
    private let appearanceMenu = NSMenu(title: "Appearance")
    private let menuState = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private let menuCode = NSMenuItem(title: "", action: nil, keyEquivalent: "")

    func applicationDidFinishLaunching(_ notification: Notification) {
        Appearance.saved.apply()
        buildMenus()
        buildWindow()
        #if SCREENSHOT
        drawForDocs()
        #endif
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        // Faders must stay quick while the app is in the background.
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "Controlling Logic from your devices")
        startBridge()
        checkPermission()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.checkPermission() }
        checkForUpdatesIfDue()
        Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { [weak self] _ in self?.checkForUpdatesIfDue() }
    }

    func applicationWillTerminate(_ notification: Notification) { bridge.stop() }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showWindow()
        return true
    }

    // MARK: Bridge

    private func startBridge() {
        guard let python = findPython() else {
            fail("Python 3 is needed", "\(Edition.name) runs on Python 3, which comes with Apple's free "
                + "Command Line Tools. Install them, then open \(Edition.name) again.", install: true)
            return
        }
        bridge.onEvent = { [weak self] in self?.handle($0) }
        bridge.onExit = { [weak self] code in
            guard let self = self, !self.failed else { return }
            self.fail("The bridge stopped", "It ended unexpectedly (code \(code)). Choose Window → Log "
                + "for details, or quit and open \(Edition.name) again.")
        }
        // "open 'Legacy Remote.app' --args --extenders 15" works as on the command line.
        let extra = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-psn") }
        do {
            try bridge.start(python: python, arguments: Edition.bridgeArguments + ["--theme", DeviceColors.saved.rawValue]
                + (UserDefaults.standard.bool(forKey: "devicesPaused") ? ["--paused"] : []) + extra)
        } catch {
            fail("The bridge couldn't start", error.localizedDescription)
        }
    }

    private func handle(_ event: [String: Any]) {
        switch event["event"] as? String {
        case "status":
            status = event
            showStatus()
        case "log":
            log(event["text"] as? String ?? "")
        case "permission":
            askPermission()
        case "error":
            if event["in_use"] as? Bool == true {
                fail("\(Edition.name) is already running", "Its network port is taken. If you started the "
                    + "bridge in Terminal, stop it there (Ctrl+C), then open \(Edition.name) again.")
            } else {
                fail("The bridge couldn't start", event["text"] as? String ?? "")
            }
        default:
            break
        }
    }

    private func fail(_ title: String, _ text: String, install: Bool = false) {
        failed = true
        stateLabel.stringValue = title
        stateLabel.textColor = .systemRed
        menuState.title = title
        log("\(title). \(text)")
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: install ? "Install…" : "OK")
        if install { alert.addButton(withTitle: "Not Now") }
        if alert.runModal() == .alertFirstButtonReturn && install {
            _ = try? Process.run(URL(fileURLWithPath: "/usr/bin/xcode-select"), arguments: ["--install"])
        }
    }

    private func showStatus() {
        let connected = status["connected"] as? Int ?? 0
        let paired = status["paired"] as? Int ?? 0
        let code = status["code"] as? String
        let paused = status["paused"] as? Bool ?? false
        let devices = connected == 0 ? "no device connected"
            : connected == 1 ? "1 device connected" : "\(connected) devices connected"
        let state = paused ? "Paused, " + devices : connected == 0 ? "Running, " + devices : devices
        stateLabel.stringValue = state
        stateLabel.textColor = paused ? .systemOrange : connected > 0 ? .systemGreen : .secondaryLabelColor
        showPause(paused)
        menuState.title = state
        codeNote.stringValue = code == nil ? "Any device on your network can use the surface."
            : "Only needed the first time on each device."
        showCode()
        devicesLabel.stringValue = paired == 1 ? "1 paired device" : "\(paired) paired devices"
        showAddresses()
        showQRCode()
        fitWindow()
    }

    private func showPause(_ paused: Bool) {
        let action = paused ? "Resume Devices" : "Pause Devices"
        pauseButton.title = action
        pauseButton.image = NSImage(systemSymbolName: paused ? "play.fill" : "pause.fill",
                                    accessibilityDescription: nil)
        pauseButton.toolTip = paused ? "Let the devices control Logic again"
            : "Keep the devices from controlling Logic until you resume them. They stay paired."
        pauseButton.isEnabled = !status.isEmpty
        pauseItems.forEach { $0.title = action }
        statusItem?.button?.appearsDisabled = paused
    }

    /// Remembered, so that paused devices stay paused when the app opens again.
    @objc private func togglePause() {
        guard !status.isEmpty else { return }
        let pause = !(status["paused"] as? Bool ?? false)
        UserDefaults.standard.set(pause, forKey: "devicesPaused")
        bridge.send(["cmd": "pause", "on": pause])
    }

    /// The addresses, or as many dots when hidden, so that the window keeps its size.
    private func showAddresses() {
        addressStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let addresses = status["addresses"] as? [String] ?? []
        let hidden = codeHidden && status["code"] as? String != nil
        for address in addresses {
            let start = "http://"
            let field = NSTextField(labelWithString: hidden
                ? start + String(repeating: "•", count: max(0, address.count - start.count)) : address)
            field.isSelectable = !hidden
            if hidden { field.setAccessibilityLabel("Address, hidden") }
            field.font = .monospacedSystemFont(ofSize: 13, weight: .medium)
            addressStack.addArrangedSubview(field)
        }
        if addresses.isEmpty {
            addressStack.addArrangedSubview(NSTextField(labelWithString: "Not connected to a network"))
        }
    }

    /// The code, or dots when hidden (for screen sharing, or a screen others can see).
    private func showCode() {
        let code = status["code"] as? String
        let dots = code.map { String($0.map { $0.isNumber ? "•" : $0 }) }
        // As wide as the wider of the two, so that hiding the code doesn't move the buttons.
        codeWidth.constant = [code, dots].compactMap { $0 }.map { text -> CGFloat in
            codeLabel.stringValue = text
            return ceil(codeLabel.intrinsicContentSize.width)
        }.max() ?? 0
        codeWidth.isActive = code != nil
        codeLabel.stringValue = (codeHidden ? dots : code) ?? (status.isEmpty ? "–" : "Off")
        codeLabel.isSelectable = !codeHidden
        codeButton.isHidden = code == nil
        newCodeButton.isHidden = code == nil
        let action = (codeHidden ? "Show" : "Hide") + " the QR code, addresses and pairing code"
        codeButton.image = NSImage(systemSymbolName: codeHidden ? "eye" : "eye.slash",
                                   accessibilityDescription: action)
        codeButton.toolTip = action
        menuCode.title = code == nil ? "Pairing is off" : "Pairing code: " + (codeHidden ? "hidden" : code!)
    }

    /// The QR code holds the pairing code, so it hides with it.
    private func showQRCode() {
        let code = status["code"] as? String
        let link = QRCode.link(addresses: status["addresses"] as? [String] ?? [], code: code)
        let hidden = codeHidden && code != nil
        qrNote.stringValue = link == nil ? (status.isEmpty ? "" : "Needs a network connection")
            : hidden ? "QR code hidden" : "Scan with your device’s camera"
        let shown = hidden ? nil : link
        guard shown != qrLink || qrView.image == nil else { return }
        qrLink = shown
        qrView.image = shown.flatMap { QRCode.image($0, side: 176) }
            ?? NSImage(systemSymbolName: "qrcode", accessibilityDescription: nil)
        qrView.setAccessibilityLabel(hidden ? "QR code, hidden"
            : link == nil ? "No QR code" : "QR code that opens \(Edition.name) on a device")
    }

    @objc private func toggleCode() {
        codeHidden.toggle()
        UserDefaults.standard.set(codeHidden, forKey: "hidePairingCode")
        showCode()
        showAddresses()
        showQRCode()
    }

    @objc private func chooseAppearance(_ sender: NSMenuItem) {
        Appearance.saved = Appearance.allCases[sender.tag]
        Appearance.saved.apply()
        checkAppearance()
    }

    @objc private func chooseColors() {
        DeviceColors.saved = DeviceColors.allCases[colorsControl.selectedSegment]
        bridge.send(["cmd": "theme", "name": DeviceColors.saved.rawValue])
    }

    private func checkAppearance() {
        for item in appearanceMenu.items {
            item.state = Appearance.allCases[item.tag] == Appearance.saved ? .on : .off
        }
    }

    // MARK: Permission

    private func checkPermission() {
        guard let until = checkAfresh else {
            permissionIs(AXIsProcessTrusted())
            return
        }
        guard !checking else { return }
        checking = true
        AccessibilityHelper.check.run { [weak self] allowed in
            guard let self = self else { return }
            self.checking = false
            guard let allowed = allowed else { return }
            self.permissionIs(allowed)
            // Once macOS tells the app the same, there's no need for the helper.
            if Date() > until && allowed == AXIsProcessTrusted() { self.checkAfresh = nil }
        }
    }

    private func permissionIs(_ now: Bool) {
        guard now != trusted else { return }
        trusted = now
        bridge.send(["cmd": "accessibility", "allowed": now])
        showPermission(now)
    }

    private func showPermission(_ allowed: Bool) {
        permissionLabel.stringValue = allowed ? "Low Latency Mode and Tempo: Allowed"
            : "Low Latency Mode and Tempo: Need your permission. Everything else works without it."
        permissionButton.isHidden = allowed
        removeButton.isHidden = !allowed
        fitWindow()
    }

    @objc private func askPermission() {
        guard AXIsProcessTrusted() else {
            promptForAccessibility()
            return
        }
        // Allowed a moment ago, and the bridge only has to know; or removed, and macOS didn't say.
        AccessibilityHelper.ask.run { [weak self] allowed in
            guard let self = self, let allowed = allowed else { return }
            if allowed {
                self.bridge.send(["cmd": "accessibility", "allowed": true])
            } else {
                self.checkAfresh = Date()
                self.permissionIs(false)
            }
        }
    }

    /// Only the user can turn the permission off, in System Settings. The timer sees it.
    @objc private func openPermissionSettings() {
        checkAfresh = Date().addingTimeInterval(600)
        NSWorkspace.shared.open(URL(string:
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    }

    // MARK: Actions

    @objc private func showWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func newCode() {
        let paired = status["paired"] as? Int ?? 0
        let alert = NSAlert()
        alert.messageText = "Create a new pairing code?"
        alert.informativeText = paired == 0 ? "The current code stops working."
            : "The current code stops working, and "
                + (paired == 1 ? "your paired device is" : "all \(paired) paired devices are")
                + " disconnected. To use \(Edition.name) again, a device needs the new code."
        alert.addButton(withTitle: "New Code")
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn { bridge.send(["cmd": "new_code"]) }
    }

    @objc private func openGuide() { NSWorkspace.shared.open(Links.guide) }
    @objc private func openWebsite() { NSWorkspace.shared.open(Links.website) }
    @objc private func openProject() { NSWorkspace.shared.open(Links.project) }
    @objc private func openDownload() { NSWorkspace.shared.open(Updates.download) }
    @objc private func openWhatsNew() { NSWorkspace.shared.open(Links.whatsNew) }

    @objc private func showAbout() {
        let centered = NSMutableParagraphStyle()
        centered.alignment = .center
        centered.paragraphSpacing = 6
        let plain: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 11),
                                                    .foregroundColor: NSColor.labelColor, .paragraphStyle: centered]
        let credits = NSMutableAttributedString(string: "Control Logic Pro from the browser of an old iPad, tablet, "
            + "phone or PC. Free and open source, under the MIT license.\n", attributes: plain)
        for (index, link) in [("Website", Links.website), ("Project on GitHub", Links.project)].enumerated() {
            if index > 0 { credits.append(NSAttributedString(string: "   ·   ", attributes: plain)) }
            credits.append(NSAttributedString(string: link.0, attributes: plain.merging([.link: link.1]) { $1 }))
        }
        credits.append(NSAttributedString(string: "\nNot affiliated with Apple. Logic Pro is a trademark of Apple Inc.",
                                          attributes: plain))
        NSApp.activate(ignoringOtherApps: true)
        // An empty .version: macOS would show the same number twice.
        NSApp.orderFrontStandardAboutPanel(options: [.credits: credits, .version: ""])
    }

    // MARK: New versions

    private func showVersion() {
        versionLabel.stringValue = "Version \(Edition.version)" + (Edition.isBeta ? " (Build \(Edition.build))" : "")
        updateButton.isHidden = Updates.available == nil
        if let newer = Updates.available { asLink(updateButton, "\(Updates.label(newer)) is available…") }
        fitWindow()
    }

    private func checkForUpdatesIfDue() {
        if Updates.isDue { Updates.check { [weak self] _ in self?.showVersion() } }
    }

    @objc private func toggleAutomaticUpdates() {
        Updates.automatic.toggle()
        automaticItem.state = Updates.automatic ? .on : .off
        checkForUpdatesIfDue()
    }

    @objc private func checkForUpdates() {
        Updates.check { [weak self] reached in
            self?.showVersion()
            let alert = NSAlert()
            if !reached {
                alert.messageText = "Couldn't check for updates"
                alert.informativeText = "GitHub, where new versions are published, didn't answer. Check the Mac's "
                    + "internet connection and try again."
            } else if Updates.available != nil {
                self?.offerUpdate()
                return
            } else {
                alert.messageText = "\(Edition.name) is up to date"
                alert.informativeText = "\(Updates.label(Updates.current)) is the latest version."
            }
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
        }
    }

    /// Download gets the app's ZIP itself; What's New opens the release page to read.
    @objc private func offerUpdate() {
        guard let newer = Updates.available else { return }
        let alert = NSAlert()
        alert.messageText = "\(Edition.name) \(Updates.label(newer)) is available"
        // The beta's Download opens its pre-release page, where what's new is too.
        alert.informativeText = "You have \(Updates.label(Updates.current)). "
            + (Edition.isBeta ? "Download opens its page on GitHub."
                              : "Download saves the new version as a ZIP in your Downloads folder.")
            + " Quit this version before you open the new one."
        alert.addButton(withTitle: "Download")
        if !Edition.isBeta { alert.addButton(withTitle: "What's New") }
        alert.addButton(withTitle: "Later")
        NSApp.activate(ignoringOtherApps: true)
        switch alert.runModal() {
        case .alertFirstButtonReturn: openDownload()
        case .alertSecondButtonReturn where !Edition.isBeta: openWhatsNew()
        default: break
        }
    }

    private func log(_ text: String) {
        let time = DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .medium)
        logText += "\(time)  \(text)\n"
        if logText.count > 200_000 { logText = String(logText.suffix(100_000)) }
        logView.string = logText
        logView.scrollToEndOfDocument(nil)
    }

    @objc private func showLog() {
        if logWindow == nil {
            let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 640, height: 360))
            scroll.hasVerticalScroller = true
            logView.frame = scroll.bounds
            logView.autoresizingMask = [.width]
            logView.isEditable = false
            logView.textColor = .textColor           // follows light and dark
            logView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
            logView.textContainerInset = NSSize(width: 8, height: 8)
            scroll.documentView = logView
            let log = NSWindow(contentRect: scroll.frame, styleMask: [.titled, .closable, .resizable],
                               backing: .buffered, defer: false)
            log.title = "\(Edition.name) Log"
            log.contentView = scroll
            log.isReleasedWhenClosed = false
            log.center()
            logWindow = log
        }
        logWindow?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: Window and menus

    private func heading(_ text: String) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.font = .systemFont(ofSize: 12, weight: .semibold)
        label.textColor = .secondaryLabelColor
        return label
    }

    private func asLink(_ button: NSButton, _ title: String) {
        button.isBordered = false
        button.attributedTitle = NSAttributedString(string: title, attributes: [
            .font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.linkColor])
    }

    private func buildWindow() {
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.widthAnchor.constraint(equalToConstant: 56).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 56).isActive = true
        let title = NSTextField(labelWithString: Edition.name)
        title.font = .systemFont(ofSize: 20, weight: .bold)
        // The beta shows its name and an amber BETA pill, so it can't be taken for the stable app.
        let nameRow = NSStackView(views: Edition.isBeta ? [title, Edition.pill()] : [title])
        nameRow.spacing = 8
        nameRow.alignment = .centerY
        let titles = NSStackView(views: [nameRow, stateLabel])
        titles.orientation = .vertical
        titles.alignment = .leading
        titles.spacing = 2
        pauseButton.target = self
        pauseButton.action = #selector(togglePause)
        pauseButton.imagePosition = .imageLeading
        showPause(false)
        let space = NSView()
        space.setContentHuggingPriority(.init(1), for: .horizontal)
        let header = NSStackView(views: [icon, titles, space, pauseButton])
        header.spacing = 12

        addressStack.orientation = .vertical
        addressStack.alignment = .leading
        addressStack.spacing = 4
        codeLabel.font = .monospacedDigitSystemFont(ofSize: 30, weight: .semibold)
        codeButton.target = self
        codeButton.action = #selector(toggleCode)
        codeButton.isBordered = false
        codeButton.imagePosition = .imageOnly
        codeButton.contentTintColor = .secondaryLabelColor
        codeButton.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 16, weight: .regular)
        newCodeButton.target = self
        newCodeButton.action = #selector(newCode)
        let codeRow = NSStackView(views: [codeLabel, newCodeButton])
        codeRow.spacing = 20
        showCode()
        for label in [codeNote, devicesLabel, qrNote, colorsLabel, permissionLabel] {
            label.font = .systemFont(ofSize: 12)
            label.textColor = .secondaryLabelColor
        }
        colorsControl.target = self
        colorsControl.action = #selector(chooseColors)
        colorsControl.selectedSegment = DeviceColors.allCases.firstIndex(of: DeviceColors.saved)!
        let colors = NSStackView(views: [colorsLabel, colorsControl])
        colors.spacing = 12
        permissionLabel.preferredMaxLayoutWidth = 260
        permissionButton.target = self
        permissionButton.action = #selector(askPermission)
        permissionButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        removeButton.target = self
        removeButton.action = #selector(openPermissionSettings)
        asLink(removeButton, removeButton.title)
        removeButton.toolTip = "Opens System Settings → Privacy & Security → Accessibility, where you can turn \(Edition.name) off"
        removeButton.isHidden = true
        let permission = NSStackView(views: [permissionLabel, permissionButton, removeButton])
        permission.spacing = 12

        versionLabel.font = .systemFont(ofSize: 11)
        versionLabel.textColor = .tertiaryLabelColor
        updateButton.target = self
        updateButton.action = #selector(offerUpdate)
        updateButton.toolTip = "Download the new version, or see what's new"
        let version = NSStackView(views: [versionLabel, updateButton])
        version.spacing = 12

        qrView.widthAnchor.constraint(equalToConstant: 176).isActive = true
        qrView.heightAnchor.constraint(equalToConstant: 176).isActive = true
        qrView.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 56, weight: .ultraLight)
        qrView.contentTintColor = .tertiaryLabelColor
        qrStack.orientation = .vertical
        qrStack.spacing = 6
        qrStack.addArrangedSubview(qrView)
        qrStack.addArrangedSubview(qrNote)
        showQRCode()
        let manual = NSTextField(wrappingLabelWithString:
            "If your device can’t read the QR code, pair it manually:")
        manual.font = .systemFont(ofSize: 12)
        manual.textColor = .secondaryLabelColor
        manual.preferredMaxLayoutWidth = 270
        let typed = NSStackView(views: [
            manual, heading("Open one of these addresses on your device"), addressStack,
            heading("Pairing code"), codeRow, codeNote, devicesLabel])
        typed.orientation = .vertical
        typed.alignment = .leading
        typed.spacing = 8
        typed.setCustomSpacing(16, after: manual)
        typed.setCustomSpacing(20, after: addressStack)
        typed.setCustomSpacing(2, after: codeRow)
        // One panel, in two halves: scanning on the left, typing on the right. The
        // button that hides both sides sits on the line between them.
        let divider = NSBox(), dividerBelow = NSBox()
        divider.boxType = .separator
        dividerBelow.boxType = .separator
        let panel = NSBox()
        panel.titlePosition = .noTitle
        panel.contentViewMargins = .zero
        let halves = NSView()
        for view in [qrStack, divider, codeButton, dividerBelow, typed] {
            view.translatesAutoresizingMaskIntoConstraints = false
            halves.addSubview(view)
        }
        halves.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView!.addSubview(halves)
        let inside = panel.contentView!
        NSLayoutConstraint.activate([
            halves.leadingAnchor.constraint(equalTo: inside.leadingAnchor),
            halves.trailingAnchor.constraint(equalTo: inside.trailingAnchor),
            halves.topAnchor.constraint(equalTo: inside.topAnchor),
            halves.bottomAnchor.constraint(equalTo: inside.bottomAnchor),
            divider.centerXAnchor.constraint(equalTo: halves.centerXAnchor),
            divider.widthAnchor.constraint(equalToConstant: 1),
            divider.topAnchor.constraint(equalTo: halves.topAnchor, constant: 16),
            divider.bottomAnchor.constraint(equalTo: codeButton.topAnchor, constant: -8),
            codeButton.centerXAnchor.constraint(equalTo: halves.centerXAnchor),
            codeButton.centerYAnchor.constraint(equalTo: halves.centerYAnchor),
            dividerBelow.centerXAnchor.constraint(equalTo: halves.centerXAnchor),
            dividerBelow.widthAnchor.constraint(equalToConstant: 1),
            dividerBelow.topAnchor.constraint(equalTo: codeButton.bottomAnchor, constant: 8),
            dividerBelow.bottomAnchor.constraint(equalTo: halves.bottomAnchor, constant: -16),
            typed.leadingAnchor.constraint(equalTo: divider.trailingAnchor, constant: 26),
            typed.trailingAnchor.constraint(lessThanOrEqualTo: halves.trailingAnchor, constant: -18),
            typed.centerYAnchor.constraint(equalTo: halves.centerYAnchor),
            typed.topAnchor.constraint(greaterThanOrEqualTo: halves.topAnchor, constant: 18),
            NSLayoutConstraint(item: qrStack, attribute: .centerX, relatedBy: .equal,
                               toItem: halves, attribute: .centerX, multiplier: 0.5, constant: 0),
            qrStack.centerYAnchor.constraint(equalTo: halves.centerYAnchor),
            qrStack.topAnchor.constraint(greaterThanOrEqualTo: halves.topAnchor, constant: 18)])

        let stack = NSStackView(views: [header, panel, colors, permission, version])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.setCustomSpacing(20, after: header)
        stack.setCustomSpacing(18, after: panel)
        stack.setCustomSpacing(16, after: permission)
        stack.edgeInsets = NSEdgeInsets(top: 20, left: 24, bottom: 22, right: 24)
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.widthAnchor.constraint(greaterThanOrEqualToConstant: 400).isActive = true
        panel.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -48).isActive = true
        header.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 380),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = Edition.name
        window.contentView = stack
        window.isReleasedWhenClosed = false     // closing it leaves the bridge and the menu bar icon
        showVersion()
        window.center()
    }

    private func fitWindow() {
        guard let window = window, let content = window.contentView else { return }
        content.layoutSubtreeIfNeeded()
        let top = window.frame.maxY
        window.setContentSize(content.fittingSize)
        window.setFrameTopLeftPoint(NSPoint(x: window.frame.minX, y: top))
    }

    private func item(_ title: String, _ action: Selector?, _ key: String = "", target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target
        return item
    }

    private func buildMenus() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem()
            holder.submenu = menu
            main.addItem(holder)
        }
        pauseItems = (0..<2).map { _ in item("Pause Devices", #selector(togglePause), target: self) }
        automaticItem = item("Check Automatically", #selector(toggleAutomaticUpdates), target: self)
        automaticItem.state = Updates.automatic ? .on : .off
        add(Edition.name, [
            item("About \(Edition.name)", #selector(showAbout), target: self),
            item("Check for Updates…", #selector(checkForUpdates), target: self),
            automaticItem,
            .separator(),
            pauseItems[0],
            item("New Pairing Code…", #selector(newCode), target: self),
            .separator(),
            item("Hide \(Edition.name)", #selector(NSApplication.hide(_:)), "h"),
            item("Quit \(Edition.name)", #selector(NSApplication.terminate(_:)), "q")])
        for (index, choice) in Appearance.allCases.enumerated() {
            let entry = item(choice.title, #selector(chooseAppearance(_:)), target: self)
            entry.tag = index
            appearanceMenu.addItem(entry)
        }
        checkAppearance()
        let appearance = item("Appearance", nil)
        appearance.submenu = appearanceMenu
        add("Edit", [item("Copy", #selector(NSText.copy(_:)), "c"),
                     item("Select All", #selector(NSText.selectAll(_:)), "a"),
                     .separator(), appearance])
        add("Window", [item(Edition.name, #selector(showWindow), "1", target: self),
                       item("Log", #selector(showLog), "l", target: self),
                       item("Close", #selector(NSWindow.performClose(_:)), "w")])
        add("Help", [item("Legacy Remote Guide", #selector(openGuide), target: self),
                     item("Legacy Remote Website", #selector(openWebsite), target: self),
                     item("Project on GitHub", #selector(openProject), target: self),
                     .separator(),
                     item("Check for Updates…", #selector(checkForUpdates), target: self),
                     item("About \(Edition.name)", #selector(showAbout), target: self)])
        NSApp.mainMenu = main

        statusItem = NSStatusBar.system.statusItem(
            withLength: Edition.isBeta ? NSStatusItem.variableLength : NSStatusItem.squareLength)
        let image = NSImage(systemSymbolName: "slider.vertical.3", accessibilityDescription: Edition.name)
        image?.isTemplate = true
        statusItem.button?.image = image
        if Edition.isBeta {
            // "β" next to the faders: two icons in the menu bar when both apps run.
            statusItem.button?.imagePosition = .imageLeading
            statusItem.button?.title = "β"
        }
        let menu = NSMenu()
        for entry in [menuState, menuCode, .separator(), pauseItems[1], .separator(),
                      item("Show \(Edition.name)", #selector(showWindow), target: self),
                      item("Check for Updates…", #selector(checkForUpdates), target: self), .separator(),
                      item("Quit \(Edition.name)", #selector(NSApplication.terminate(_:)))] {
            menu.addItem(entry)
        }
        statusItem.menu = menu
    }
}

#if SCREENSHOT
extension AppDelegate {
    /// Draws the window with example values to a PNG, without starting the bridge.
    /// See tools/make_app_screenshot.sh: arguments are the icon, the file to write and the version.
    private func drawForDocs() {
        NSApp.applicationIconImage = NSImage(contentsOfFile: CommandLine.arguments[1])
        NSApp.appearance = NSAppearance(named: .darkAqua)
        buildWindow()
        handle(["event": "status", "code": "482 913", "paired": 2, "connected": 1,
                "addresses": ["http://Your-Mac.local:8765", "http://192.168.1.20:8765"]])
        versionLabel.stringValue = "Version \(CommandLine.arguments[3])"
        updateButton.isHidden = true
        showPermission(true)
        let view = window.contentView!
        let size = view.bounds.size
        let image = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width) * 2, pixelsHigh: Int(size.height) * 2,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        image.size = size
        view.cacheDisplay(in: view.bounds, to: image)
        try! image.representation(using: .png, properties: [:])!
            .write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
        exit(0)
    }
}
#endif

AccessibilityHelper.runIfAsked()
signal(SIGPIPE, SIG_IGN)        // writing to a bridge that just stopped must not end the app
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
