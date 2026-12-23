// The program that people start on macOS: it runs the app with the Node.js that comes with it, and is in the Dock for as long as the app runs.
// The page is in the browser, so there is no window here. A click in the Dock opens the page, and Quit ends the app. When the app cannot
// start, this shows what it said, because there is no terminal to read it in.
import AppKit

// Work for the main thread, also while macOS waits for the app to finish. What the main queue gets then is not started before that wait ends.
func onMain(_ work: @escaping () -> Void) {
    RunLoop.main.perform(inModes: [.common, .modalPanel], block: work)
    CFRunLoopWakeUp(CFRunLoopGetMain())
}

final class Launcher: NSObject, NSApplicationDelegate {
    private let app = Process()
    private var said = Data()
    private var page: URL?
    private var isQuitting = false

    func applicationDidFinishLaunching(_: Notification) {
        guard let files = Bundle.main.resourceURL else { return end(because: "The files of the app are missing.") }
        let output = Pipe()
        app.executableURL = files.appendingPathComponent("runtime/node")
        app.arguments = ["--disable-warning=ExperimentalWarning", files.appendingPathComponent("app/server.ts").path] + CommandLine.arguments.dropFirst()
        app.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        app.standardInput = FileHandle.nullDevice
        app.standardOutput = output
        app.standardError = output
        output.fileHandleForReading.readabilityHandler = { handle in
            let part = handle.availableData
            if part.isEmpty { handle.readabilityHandler = nil } else { onMain { self.hear(part) } }
        }
        app.terminationHandler = { ended in
            // What the app said last arrives a moment after its end.
            Thread.sleep(forTimeInterval: 0.3)
            onMain { self.hasEnded(with: ended.terminationStatus) }
        }
        do { try app.run() } catch { end(because: error.localizedDescription) }
    }

    // Also passed on, for somebody who starts this program from a terminal.
    private func hear(_ part: Data) {
        FileHandle.standardOutput.write(part)
        said = (said + part).suffix(8000)
        let text = String(decoding: said, as: UTF8.self)
        if let found = text.range(of: #"(ready|running) at http://127\.0\.0\.1:\d+"#, options: .regularExpression), let address = text[found].split(separator: " ").last {
            page = URL(string: String(address))
        }
    }

    private func hasEnded(with status: Int32) {
        if isQuitting { return NSApp.reply(toApplicationShouldTerminate: true) }
        // Another copy of the app was running already, and its page is open now.
        if status == 0 { return NSApp.terminate(nil) }
        end(because: String(decoding: said, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
    }
    private func end(because reason: String) {
        // For packaging/check.ts, which has nobody to press the button.
        if ProcessInfo.processInfo.environment["MY_AI_TOKENS_NO_DIALOG"] != nil { exit(1) }
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = page == nil ? "My AI Tokens could not start" : "My AI Tokens has stopped"
        alert.informativeText = reason.isEmpty ? "It did not say why." : reason
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        exit(1)
    }

    // The app saves its work first. It gets ten seconds, which is far more than it needs.
    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
        guard app.isRunning else { return .terminateNow }
        isQuitting = true
        app.terminate()
        DispatchQueue.global().asyncAfter(deadline: .now() + 10) { [app] in if app.isRunning { kill(app.processIdentifier, SIGKILL) } }
        return .terminateLater
    }

    func quit() { if !isQuitting { NSApp.terminate(nil) } }

    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool { openPage(); return false }
    func applicationDockMenu(_: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: "Open the page", action: #selector(openPage), keyEquivalent: "").target = self
        return menu
    }
    @objc func openPage() { if let page { NSWorkspace.shared.open(page) } }
}

let application = NSApplication.shared
let launcher = Launcher()
application.delegate = launcher
application.setActivationPolicy(.regular)

let bar = NSMenu()
let menu = NSMenu()
let name = "My AI Tokens"
menu.addItem(withTitle: "About \(name)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
menu.addItem(.separator())
menu.addItem(withTitle: "Open the page", action: #selector(Launcher.openPage), keyEquivalent: "o").target = launcher
menu.addItem(.separator())
menu.addItem(withTitle: "Hide \(name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
menu.addItem(withTitle: "Quit \(name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = menu
application.mainMenu = bar

// The system, or a terminal that is closed, asks with a signal. The app should save its work then too.
let signals = [SIGTERM, SIGINT, SIGHUP].map { number in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
    source.setEventHandler { onMain(launcher.quit) }
    source.resume()
    return source
}
application.run()
