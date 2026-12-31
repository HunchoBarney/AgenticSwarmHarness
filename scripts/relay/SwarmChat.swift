import Foundation
import WebKit

// Serialize request/reply traffic on a background queue. The channel host
// exits on EOF even if the window process dies without a normal termination.
private final class BoardPipe: @unchecked Sendable {
    private var host: Process?
    private var input: FileHandle?
    private var output: FileHandle?
    private var events: Pipe?
    var onChange: (@MainActor @Sendable () -> Void)?
    enum Failure: Error { case unavailable }

    func call(_ text: String) throws -> String {
        if host?.isRunning != true {
            guard let root = Bundle.main.resourceURL else { throw Failure.unavailable }
            let base = root.appendingPathComponent("Runtime/SwarmChat")
            let process = Process()
            process.executableURL = base.appendingPathComponent("python/bin/python3")
            process.arguments = ["-I", "-B", base.appendingPathComponent("swarm.py").path, "--events"]
            process.currentDirectoryURL = base
            let request = Pipe()
            let response = Pipe()
            process.standardInput = request
            process.standardOutput = response
            let signals = Pipe()
            signals.fileHandleForReading.readabilityHandler = { [weak self] handle in
                if handle.availableData.isEmpty {
                    handle.readabilityHandler = nil
                    return
                }
                DispatchQueue.main.async { [weak self] in self?.onChange?() }
            }
            events = signals
            process.standardError = signals
            try process.run()
            host = process
            input = request.fileHandleForWriting
            output = response.fileHandleForReading
        }
        guard let input, let output, !text.contains("\n"), text.utf8.count < 40_000_000 else {
            throw Failure.unavailable
        }
        try input.write(contentsOf: Data((text + "\n").utf8))
        var result = Data()
        while result.count < 48_000_000 {
            let part = output.availableData
            if part.isEmpty { throw Failure.unavailable }
            result.append(part)
            if result.last == 10 { return String(decoding: result, as: UTF8.self) }
        }
        host?.terminate()
        throw Failure.unavailable
    }
}

@MainActor
final class SwarmChatBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let queue = DispatchQueue(label: "com.hunchobarney.relay.board")
    private let pipe = BoardPipe()

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http",
              origin.host == "127.0.0.1", origin.port == 39073,
              let text = message.body as? String else {
            replyHandler(nil, "Unavailable")
            return
        }
        pipe.onChange = { [weak webView = message.webView] in
            webView?.evaluateJavaScript("window.dispatchEvent(new Event('relay-board-event')); void 0")
        }
        queue.async { [pipe] in
            let result = try? pipe.call(text)
            DispatchQueue.main.async {
                replyHandler(result, result == nil ? "SwarmChat unavailable" : nil)
            }
        }
    }
}
