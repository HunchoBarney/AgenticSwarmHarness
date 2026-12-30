import AppKit
import WebKit

// The window owns the server it starts. Pairing links stay in the pipe between
// the two processes and never go through Launch Services or a browser history.
@main
@MainActor
final class Relay: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    static func main() {
        let app = NSApplication.shared
        let delegate = Relay()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private let smoke = CommandLine.arguments.contains("--relay-smoke")
    private let server = Process()
    private var updater: Process?
    private let updateItem = NSMenuItem()
    private var window: NSWindow!
    private var page: WKWebView!
    private var titleTheme: NSKeyValueObservation?
    private let status = NSTextField(labelWithString: "Opening Relay…")
    private var project = ""
    private var detached = false
    private var stopping = false
    private var paired = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenu()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable],
                          backing: .buffered, defer: false)
        window.title = "Relay"
        window.minSize = NSSize(width: 730, height: 500)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        if !smoke { window.setFrameAutosaveName("Relay") }
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "RelayMac/1.0"
        config.userContentController.addScriptMessageHandler(SwarmChatBridge(), contentWorld: .page, name: "relayBoard")
        if smoke { config.websiteDataStore = .nonPersistent() }
        page = WKWebView(frame: .zero, configuration: config)
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = true
        page.isHidden = true
        // T3 writes the active palette's chrome color to the document theme-color.
        // Keep the web view's system color preference independent of the title bar.
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        titleTheme = page.observe(\.themeColor, options: [.initial, .new]) { [weak self] _, _ in
            DispatchQueue.main.async {
                guard let self, let color = self.page.themeColor else { return }
                self.window.backgroundColor = color
                self.page.underPageBackgroundColor = color
            }
        }
        let content = window.contentView!
        for view: NSView in [page, status] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        status.textColor = .secondaryLabelColor
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: content.topAnchor),
            page.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            page.leftAnchor.constraint(equalTo: content.leftAnchor),
            page.rightAnchor.constraint(equalTo: content.rightAnchor),
            status.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: content.centerYAnchor)
        ])
        window.makeKeyAndOrderFront(nil)
        if !smoke { NSApp.activate(ignoringOtherApps: true) }
        let args = CommandLine.arguments
        let installed = args.count == 3 && args[1] == "--installed"
        let home = ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
        project = installed ? args[2] : (smoke ? nil : UserDefaults.standard.string(forKey: "project"))
            ?? home + "/Code/X Style Coding Harness"
        var directory: ObjCBool = false
        if !FileManager.default.fileExists(atPath: project, isDirectory: &directory) || !directory.boolValue {
            if smoke { fail("Test folder missing."); return }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.prompt = "Open in Relay"
            guard panel.runModal() == .OK, let url = panel.url else { NSApp.terminate(nil); return }
            project = url.path
        }
        if !smoke { UserDefaults.standard.set(project, forKey: "project") }
        start(offline: installed || smoke)
        if smoke {
            DispatchQueue.main.asyncAfter(deadline: .now() + 80) { self.fail("Timed out opening the window.") }
        }
    }

    private func makeMenu() {
        let bar = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let item = NSMenuItem()
            bar.addItem(item)
            let sub = NSMenu(title: name)
            item.submenu = sub
            return sub
        }
        let app = menu("Relay")
        app.addItem(withTitle: "About Relay", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        updateItem.title = "Check for Updates…"
        updateItem.action = #selector(checkUpdates)
        updateItem.target = self
        app.addItem(updateItem)
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Relay", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Relay", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu("Edit")
        for (name, action, key) in [("Undo","undo:","z"), ("Redo","redo:","Z"),
                                   ("Cut","cut:","x"), ("Copy","copy:","c"),
                                   ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.addItem(withTitle: name, action: Selector(action), keyEquivalent: key)
        }
        let view = menu("View")
        view.addItem(withTitle: "Back", action: #selector(back), keyEquivalent: "[").target = self
        view.addItem(withTitle: "Forward", action: #selector(forward), keyEquivalent: "]").target = self
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        let windows = menu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    @objc private func checkUpdates() {
        guard !smoke, updater?.isRunning != true,
              let root = Bundle.main.resourceURL,
              let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String else { return }
        let store = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Relay/updates")
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [root.appendingPathComponent("update.sh").path, store.path, build]
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self else { return }
                let version = (try? String(contentsOf: store.appendingPathComponent("current"), encoding: .utf8))?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if let version, (Int(version) ?? 0) > (Int(build) ?? 0) {
                    self.updateItem.title = "Build \(version) ready · Quit and reopen Relay"
                } else {
                    self.updateItem.title = process.terminationStatus == 0
                        ? "Up to date · Check again" : "Update unavailable · Try again"
                }
            }
        }
        updateItem.title = "Checking for updates…"
        updater = task
        do { try task.run() } catch { updateItem.title = "Update unavailable · Try again" }
    }

    @objc private func back() {
        if let item = page.backForwardList.backItem, item.url.path != "/pair" { page.goBack() }
    }
    @objc private func forward() { page.goForward() }
    @objc private func reload() { page.reload() }

    private func start(offline: Bool) {
        guard let root = Bundle.main.resourceURL,
              let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String else {
            fail("Relay is missing its resources."); return
        }
        let pipe = Pipe()
        server.executableURL = URL(fileURLWithPath: "/bin/bash")
        server.arguments = [root.appendingPathComponent("Open Relay.command").path]
            + [offline ? "--installed" : "--offline", project]
        server.currentDirectoryURL = URL(fileURLWithPath: project, isDirectory: true)
        var env = ProcessInfo.processInfo.environment
        env["RELAY_NATIVE_BUILD"] = build
        server.environment = env
        server.standardOutput = pipe
        server.standardError = FileHandle.nullDevice
        do { try server.run() } catch { fail("Could not start the local server."); return }
        DispatchQueue.global(qos: .userInitiated).async {
            var buffer = Data()
            while true {
                let chunk = pipe.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                while let newline = buffer.firstIndex(of: 10) {
                    let line = String(decoding: buffer[..<newline], as: UTF8.self)
                    buffer.removeSubrange(...newline)
                    DispatchQueue.main.async { self.receive(line) }
                }
            }
            DispatchQueue.main.async {
                if !self.detached && !self.stopping {
                    self.fail("The local server stopped. Check that port 39073 is available and reopen Relay.")
                }
            }
        }
    }

    private func receive(_ line: String) {
        guard !paired && !stopping else { return }
        if line.hasPrefix("Checking for Relay") { status.stringValue = "Checking for updates…" }
        if line.hasPrefix("Downloading Relay") { status.stringValue = "Downloading update…" }
        if line.hasPrefix("Opening Relay") { status.stringValue = "Opening workspace…" }
        if line.hasPrefix("Relay upgrade: "), let version = Int(line.dropFirst("Relay upgrade: ".count)) {
            detached = true
            let app = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Application Support/Relay/updates/\(version)/Relay.app")
            let config = NSWorkspace.OpenConfiguration()
            config.createsNewApplicationInstance = true
            config.arguments = ["--installed", project]
            NSWorkspace.shared.openApplication(at: app, configuration: config) { instance, _ in
                DispatchQueue.main.async {
                    if instance == nil { self.fail("Could not open the update. Download the latest Relay for Mac.") }
                    else { NSApp.terminate(nil) }
                }
            }
            return
        }
        let reconnect = line.hasPrefix("Relay reconnect: ")
        guard let range = line.range(of: reconnect ? "Relay reconnect: " : "pairingUrl: ") else { return }
        let text = String(line[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.hasPrefix("http://127.0.0.1:39073/pair#token="),
              let url = URL(string: text), local(url) else {
            fail("Unexpected pairing address."); return
        }
        paired = true
        detached = reconnect
        page.load(URLRequest(url: url))
    }

    private func local(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == 39073
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        // Only a click in our own top-level UI can open this bundled, fixed login action.
        // The renderer never supplies command arguments or receives a device code.
        if url.absoluteString == "relay-mac:github-sign-in" {
            decisionHandler(.cancel)
            guard !smoke, action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
                  let source = action.sourceFrame.request.url, local(source),
                  let login = Bundle.main.url(forResource: "GitHub", withExtension: "command") else { return }
            NSWorkspace.shared.open(login)
            return
        }
        if action.targetFrame?.isMainFrame == false || local(url) {
            if action.targetFrame == nil { webView.load(action.request); decisionHandler(.cancel) }
            else { decisionHandler(.allow) }
            return
        }
        if ["https", "http"].contains(url.scheme), action.navigationType == .linkActivated || action.targetFrame == nil {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { reply in completionHandler(reply == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        status.isHidden = true
        page.isHidden = false
        window.makeFirstResponder(page)
        if smoke { checkRender() } else if updater == nil { checkUpdates() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { fail("Relay could not connect to its local server.") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    private var checkingBoard = false
    private func checkRender() {
        let check = """
        !!document.querySelector('main[aria-label="Relay"]') ||
          (location.pathname === "/welcome" && !!document.querySelector('button'))
        """
        page.evaluateJavaScript(check) { result, _ in
            if result as? Bool == true {
                guard !self.checkingBoard else { return }
                self.checkingBoard = true
                let checkBoard = """
                const request = JSON.stringify({repo: "smoke", op: "read", agents: ["Maya"]});
                const reply = await window.webkit.messageHandlers.relayBoard.postMessage(request);
                if (!Array.isArray(JSON.parse(reply).value.messages)) return false;
                const page = await window.webkit.messageHandlers.relayBoard.postMessage(JSON.stringify({op: "map"}));
                // Verify the packaged UI can run the upstream force-layout worker in WebKit.
                const frame = document.createElement("iframe");
                frame.setAttribute("sandbox", "allow-scripts");
                frame.style.cssText = "position:fixed; inset:0; width:720px; height:480px";
                frame.srcdoc = JSON.parse(page).value;
                return await new Promise(resolve => {
                  const channel = new MessageChannel();
                  const timeout = setTimeout(() => resolve(false), 20000);
                  channel.port1.onmessage = ({data}) => {
                    if (data.kind !== "ready") return;
                    clearTimeout(timeout);
                    channel.port1.close();
                    frame.remove();
                    resolve(data.count === 64 && data.mode === "web");
                  };
                  frame.onload = () => {
                    frame.contentWindow.postMessage(null, "*", [channel.port2]);
                    const people = Array.from({length:64}, (_, i) => ({id:"A"+i, name:"A"+i, fields:{}}));
                    channel.port1.postMessage({people, events:[], appearance:"dark", focus:"", playback:false});
                  };
                  document.body.append(frame);
                });
                """
                self.page.callAsyncJavaScript(checkBoard, arguments: [:], in: nil, in: .page) { result in
                    if case .success(let value) = result, value as? Bool == true {
                        print("Relay rendered in WebKit, connected to SwarmChat and drew the 64-agent map.")
                        NSApp.terminate(nil)
                    } else {
                        self.fail("SwarmChat bridge or map failed.")
                    }
                }
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.checkRender() }
            }
        }
    }

    private func fail(_ message: String) {
        if stopping { return }
        stopping = true
        if smoke {
            print(message)
            if server.isRunning { server.terminate() }
            exit(1)
        }
        let alert = NSAlert()
        alert.messageText = "Relay"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        if server.isRunning && !detached { server.terminate() }
    }
}
