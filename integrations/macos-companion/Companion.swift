import AppKit
import Darwin

// Native lifecycle and capabilities only; memory and connection policy live in the runtime.
struct Configuration: Decodable {
    let node: String
    let qmd: String
    let memoryRoot: String
    var runtimeRoot: String
    let supportDirectory: String
    let port: Int
}

// Anonymous child pipes carry native capabilities (folder selection). Remote access
// keys live in the runtime's owner-only ~/.config/jumpybrain/.env, never here.
// Never echo a request: a malformed frame is still treated as private.
final class NativeBridge {
    private let reader: FileHandle
    private let writer: FileHandle
    private let io = DispatchQueue(label: "local.jumpybrain.companion.rpc")
    private var readSource: DispatchSourceRead?
    private var writeSource: DispatchSourceWrite?
    private var input = Data()
    private var output = Data()
    private var pending = Set<String>()
    private var closed = false
    private var writeSuspended = false
    private var panel: NSOpenPanel? // main-thread only
    private let failed: () -> Void

    init(reader: FileHandle, writer: FileHandle, failed: @escaping () -> Void) {
        self.reader = reader
        self.writer = writer
        self.failed = failed
    }

    func start() {
        io.sync {
            for fd in [reader.fileDescriptor, writer.fileDescriptor] {
                let flags = fcntl(fd, F_GETFL)
                guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) >= 0 else { protocolFailure(); return }
            }
            let source = DispatchSource.makeReadSource(fileDescriptor: reader.fileDescriptor, queue: io)
            source.setEventHandler { [weak self] in self?.readFrames() }
            source.setCancelHandler { [reader] in try? reader.close() }
            readSource = source
            source.resume()
        }
    }

    func stop() { io.sync { close() } }

    private func close() {
        guard !closed else { return }
        closed = true
        input.removeAll()
        output.removeAll()
        pending.removeAll()
        if let source = readSource { source.cancel() } else { try? reader.close() }
        readSource = nil
        if let source = writeSource {
            if writeSuspended { source.resume(); writeSuspended = false }
            source.cancel()
            writeSource = nil
        } else { try? writer.close() }
        DispatchQueue.main.async { self.panel?.cancel(nil); self.panel = nil }
    }

    private func protocolFailure(_ reason: String = "invalid_frame") {
        guard !closed else { return }
        // Static reason codes only: frames can contain credentials.
        fputs("Native connection bridge failed: " + reason + "\n", stderr)
        close()
        DispatchQueue.main.async(execute: failed)
    }

    private func readFrames() {
        guard !closed else { return }
        var bytes = [UInt8](repeating: 0, count: 4096)
        // Bound a dispatch turn as well as the line buffer and outstanding work.
        for _ in 0..<16 {
            let count = Darwin.read(reader.fileDescriptor, &bytes, bytes.count)
            if count < 0 {
                if errno == EAGAIN || errno == EINTR { return }
                protocolFailure("read_error"); return
            }
            if count == 0 { protocolFailure("pipe_eof"); return }
            input.append(contentsOf: bytes.prefix(count))
            guard input.count <= 32768 else { protocolFailure(); return }
            while let newline = input.firstIndex(of: 10) {
                let frame = Data(input[..<newline])
                input.removeSubrange(...newline)
                guard frame.count <= 16384,
                      let object = (try? JSONSerialization.jsonObject(with: frame)) as? [String: Any],
                      let id = object["id"],
                      let token = Self.idToken(id), !pending.contains(token), pending.count < 32,
                      let operation = object["operation"] as? String,
                      operation == "select-folder" else {
                    protocolFailure(); return
                }
                pending.insert(token)
                DispatchQueue.main.async { [weak self] in self?.selectFolder(id, token) }
            }
        }
    }

    private static func idToken(_ id: Any) -> String? {
        if let string = id as? String, !string.isEmpty, string.utf8.count <= 128 { return "s:" + string }
        if let number = id as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
           number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
           abs(number.doubleValue) <= 9007199254740991 { return "n:" + number.stringValue }
        return nil
    }

    private func reply(_ id: Any, _ token: String, result: String?) {
        guard !closed, pending.remove(token) != nil else { return }
        let object: [String: Any] = ["id": id, "result": result as Any? ?? NSNull()]
        guard var data = try? JSONSerialization.data(withJSONObject: object), data.count <= 65536,
              output.count + data.count + 1 <= 262144 else { protocolFailure(); return }
        data.append(10)
        output.append(data)
        if writeSource == nil {
            let source = DispatchSource.makeWriteSource(fileDescriptor: writer.fileDescriptor, queue: io)
            source.setEventHandler { [weak self] in self?.flush() }
            source.setCancelHandler { [writer] in try? writer.close() }
            writeSource = source
            source.resume()
        }
        if writeSuspended { writeSource?.resume(); writeSuspended = false }
        flush()
    }

    private func flush() {
        guard !closed else { return }
        while !output.isEmpty {
            let count = output.withUnsafeBytes { Darwin.write(writer.fileDescriptor, $0.baseAddress!, $0.count) }
            if count < 0 {
                if errno == EAGAIN || errno == EINTR { return }
                protocolFailure(); return
            }
            guard count > 0 else { protocolFailure(); return }
            output.removeFirst(count)
        }
        // A write source is level-triggered. Suspend while empty, then resume on
        // the next reply; cancellation must balance that suspension.
        if !writeSuspended { writeSource?.suspend(); writeSuspended = true }
    }

    private func selectFolder(_ id: Any, _ token: String) {
        guard io.sync(execute: { !closed }) else { return }
        guard panel == nil else { io.async { self.reply(id, token, result: nil) }; return }
        let chooser = NSOpenPanel()
        chooser.canChooseFiles = false
        chooser.canChooseDirectories = true
        chooser.allowsMultipleSelection = false
        chooser.canCreateDirectories = false
        chooser.prompt = "Choose Memory Folder"
        panel = chooser
        NSApp.activate(ignoringOtherApps: true)
        chooser.begin { [weak self] response in
            guard let self = self else { return }
            self.panel = nil
            var path: String?
            if response == .OK, let url = chooser.url, url.isFileURL {
                var directory: ObjCBool = false
                if FileManager.default.fileExists(atPath: url.path, isDirectory: &directory), directory.boolValue { path = url.path }
            }
            let selected = path
            self.io.async { self.reply(id, token, result: selected) }
        }
    }
}

private struct BrainProfile: Decodable {
    let name: String
}

private struct CompanionState: Decodable {
    let phase: String
    let health: String
    let active: BrainProfile?
}

// Internal host of the Electron app: Electron owns the menu bar, updates and login.
final class Companion: NSObject, NSApplicationDelegate {
    private let desktopParent = getppid()
    private var parentTimer: Timer?
    private var config: Configuration!
    private var status = "Starting…"
    private var connectionState: CompanionState?
    private var nativeBridge: NativeBridge?
    private var server: Process?
    private var output: FileHandle?
    private var errorPipe: Pipe?
    private let logLock = NSLock()
    private var healthTimer: Timer?
    private var signals: [DispatchSourceSignal] = []
    private var healthInFlight = false
    private var stopping = false
    private var quitting = false
    private var lockFD: Int32 = -1
    private var ownsLock = false
    private var apiKey = ""
    private var startupTime = Date()
    private var baseURL: String { "http://127.0.0.1:\(config.port)" }
    private var logURL: URL { URL(fileURLWithPath: config.supportDirectory).appendingPathComponent("server.log") }
    private let diagnosticSession = "d_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()

    // Separate, content-free lifecycle evidence. Raw stderr/configuration and
    // credential frames never enter this snapshot or the support attachment.
    private func recordNativeDiagnostic(_ operation: String, _ code: String, exitCode: Int32? = nil) {
        guard config != nil else { return }
        let operations = ["startup", "shutdown", "bridge", "connection"]
        let codes = ["none", "native_start_failed", "child_terminated", "bridge_lost", "unavailable", "normal"]
        guard operations.contains(operation), codes.contains(code) else { return }
        let fm = FileManager.default, directory = URL(fileURLWithPath: config.supportDirectory)
        var parent = stat()
        guard lstat(directory.path, &parent) == 0, parent.st_mode & S_IFMT == S_IFDIR, parent.st_uid == getuid(), parent.st_mode & 0o077 == 0 else { return }
        let url = directory.appendingPathComponent("native-diagnostics.json")
        var events = [[String: Any]]()
        var dropped = 0
        let fd = Darwin.open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        if fd >= 0 {
            var info = stat()
            guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1, info.st_uid == getuid(), info.st_size <= 65536, info.st_mode & 0o077 == 0 else { Darwin.close(fd); return }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
            if let data = try? handle.read(upToCount: 65536), let packet = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let stored = packet["events"] as? [[String: Any]] {
                dropped = min(1_000_000_000, max(0, packet["dropped"] as? Int ?? 0))
                let formatter = ISO8601DateFormatter()
                for item in stored.suffix(64) {
                    guard let at = item["at"] as? String, let date = formatter.date(from: at), Date().timeIntervalSince(date) < 7 * 86400, date.timeIntervalSinceNow < 60,
                          let op = item["operation"] as? String, operations.contains(op), let kind = item["code"] as? String, codes.contains(kind),
                          let session = item["session"] as? String, session.range(of: "^d_[a-f0-9]{32}$", options: .regularExpression) != nil else { continue }
                    var clean: [String: Any] = ["schema": 1, "component": "native", "at": at, "operation": op, "code": kind, "session": session, "severity": ["none", "normal"].contains(kind) ? "info" : "warn", "outcome": ["none", "normal"].contains(kind) ? "ok" : "failed"]
                    if let number = item["exitCode"] as? Int, number >= -65535, number <= 65535 { clean["exitCode"] = number }
                    events.append(clean)
                }
            }
            Darwin.close(fd)
        } else if errno != ENOENT { return }
        var event: [String: Any] = ["schema": 1, "component": "native", "at": Date().ISO8601Format(), "operation": operation, "code": code, "session": diagnosticSession, "severity": ["none", "normal"].contains(code) ? "info" : "warn", "outcome": ["none", "normal"].contains(code) ? "ok" : "failed"]
        if let value = exitCode { event["exitCode"] = Int(value) }
        events.append(event)
        if events.count > 64 {
            let ordinary = events.firstIndex { ($0["outcome"] as? String) == "ok" }
            events.remove(at: ordinary ?? 0)
            dropped = min(1_000_000_000, dropped + 1)
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: ["schema": 1, "events": Array(events.suffix(64)), "dropped": dropped])
            guard data.count <= 65536 else { return }
            try data.write(to: url, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        } catch { /* Diagnostic failure must not interfere with native lifecycle. */ }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let url = Bundle.main.url(forResource: "Configuration", withExtension: "json")!
            config = try JSONDecoder().decode(Configuration.self, from: Data(contentsOf: url))
            // The nested helper and runtime move with the enclosing app.
            let resources = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
            config.runtimeRoot = resources.appendingPathComponent("runtime").path
            guard ProcessInfo.processInfo.arguments.contains("--desktop-host"), desktopParent > 1 else {
                throw NSError(domain: "Companion", code: 3)
            }
            parentTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                if getppid() != self.desktopParent { RunLoop.main.perform { NSApp.terminate(nil) } }
            }
            // Lock is NOT inherited by Node. A second app must never adopt/kill another server.
            lockFD = Darwin.open(config.supportDirectory + "/companion.lock", O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard lockFD >= 0, flock(lockFD, LOCK_EX | LOCK_NB) == 0 else {
                NSApp.terminate(nil)
                return
            }
            ownsLock = true
            recordNativeDiagnostic("startup", "none")
            guard config.runtimeRoot.hasPrefix("/"),
                  FileManager.default.fileExists(atPath: config.runtimeRoot + "/dist/cli.js") else {
                throw NSError(domain: "Companion", code: 2, userInfo: [NSLocalizedDescriptionKey: "Installed runtime is missing. Repair the managed CLI installation before reopening jumpyBrain."])
            }
            apiKey = try String(contentsOfFile: config.supportDirectory + "/api-key", encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard apiKey.count == 64, apiKey.allSatisfy({ $0.isHexDigit }) else {
                throw NSError(domain: "Companion", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing/invalid local key."])
            }
            signal(SIGPIPE, SIG_IGN) // A closing child pipe must not terminate the app.
            prepareLog()
            for sig in [SIGTERM, SIGINT] {
                signal(sig, SIG_IGN)
                let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
                source.setEventHandler {
                    // terminateLater may enter a nested AppKit loop. Don't call it
                    // inside a main-queue block that would starve shutdown callbacks.
                    RunLoop.main.perform { NSApp.terminate(nil) }
                }
                source.resume()
                signals.append(source)
            }
            startServer()
            healthTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.checkHealth() }
        } catch {
            reportFailure()
            NSApp.terminate(nil)
        }
    }

    private func setStatus(_ text: String) {
        if status != text && connectionState == nil {
            if let line = "\(Date().ISO8601Format()) companion: \(text)\n".data(using: .utf8) { appendPrivateLog(line) }
        }
        status = text
    }

    private func prepareLog() {
        let fd = Darwin.open(logURL.path, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == getuid(), info.st_nlink == 1 else { Darwin.close(fd); return }
        _ = fchmod(fd, 0o600)
        let idle = Date().timeIntervalSince1970 - Double(info.st_mtimespec.tv_sec)
        if info.st_size > 262144 || idle > 7 * 86400 { _ = ftruncate(fd, 0) } else { expireLogLines(fd) }
        output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    // This log is bounded by size, but short entries could otherwise stay for years.
    // Keep everything from the first entry of the last seven days; lines without a
    // date belong to the entry before them. Runs before the log has other writers.
    private func expireLogLines(_ fd: Int32) {
        var data = Data(count: 262144)
        let size = data.withUnsafeMutableBytes { Darwin.pread(fd, $0.baseAddress, $0.count, 0) }
        guard size > 0 else { return }
        data = data.prefix(size)
        let formatter = ISO8601DateFormatter(), cutoff = Date().addingTimeInterval(-7 * 86400)
        var start = data.startIndex, expired = false
        while start < data.endIndex {
            let end = data[start...].firstIndex(of: 10) ?? data.endIndex
            if let stamp = String(data: data[start..<min(end, start + 20)], encoding: .utf8), let date = formatter.date(from: stamp) {
                if date >= cutoff { break }
                expired = true
            }
            start = end < data.endIndex ? data.index(after: end) : data.endIndex
        }
        guard expired, ftruncate(fd, 0) == 0, start < data.endIndex else { return }
        let kept = Data(data[start...])
        _ = kept.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, kept.count) }
    }

    private func appendPrivateLog(_ data: Data) {
        logLock.lock(); defer { logLock.unlock() }
        guard let output = output else { return }
        let bounded = Data(data.suffix(65536))
        var info = stat()
        guard fstat(output.fileDescriptor, &info) == 0 else { return }
        if info.st_size + Int64(bounded.count) > 262144 { _ = ftruncate(output.fileDescriptor, 0) }
        try? output.write(contentsOf: bounded)
    }

    private func makeProcess(_ arguments: [String]) -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: config.node)
        p.arguments = arguments
        p.currentDirectoryURL = URL(fileURLWithPath: config.supportDirectory)
        // Do not inherit remote credentials or rely on interactive shell startup.
        p.environment = [
            "HOME": FileManager.default.homeDirectoryForCurrentUser.path,
            "PATH": "\(URL(fileURLWithPath: config.node).deletingLastPathComponent().path):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            "LANG": "en_US.UTF-8",
            "JUMPYBRAIN_QMD_BIN": config.qmd,
            "JUMPYBRAIN_SERVER_API_KEYS": apiKey,
            "JUMPYBRAIN_NO_UPDATE_CHECK": "1"
        ]
        for key in ["JUMPYBRAIN_INDEX_TIMEOUT_MS", "JUMPYBRAIN_MODEL_DIRECTORY"] {
            if let value = ProcessInfo.processInfo.environment[key] { p.environment?[key] = value }
        }
        if let instance = ProcessInfo.processInfo.environment["JUMPYBRAIN_DESKTOP_INSTANCE"] {
            p.environment?["JUMPYBRAIN_DESKTOP_INSTANCE"] = instance
        }
        if ProcessInfo.processInfo.environment["JUMPYBRAIN_READINESS_ONLY"] == "1" {
            p.environment?["JUMPYBRAIN_READINESS_ONLY"] = "1"
        }
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = output ?? FileHandle.nullDevice
        p.standardError = output ?? FileHandle.nullDevice
        return p
    }

    private func recordChildExit(status: Int32, reason: Process.TerminationReason) {
        let expected = stopping && ((reason == .exit && status == 0) || (reason == .uncaughtSignal && status == SIGTERM))
        recordNativeDiagnostic("shutdown", expected ? "normal" : "child_terminated", exitCode: status)
    }

    private func startServer() {
        guard !quitting, server == nil else { return }
        stopping = false
        setStatus("Starting…")
        // A bind probe catches normal conflicts; successful authenticated health below
        // still requires our child to be alive. Never attach to an existing service.
        guard portIsAvailable() else {
            setStatus("Port \(config.port) is busy — stop jbl-serve first")
            return
        }
        let gateway = config.runtimeRoot + "/integrations/macos-companion/gateway.mjs"
        let p = makeProcess([gateway, config.runtimeRoot, config.supportDirectory, config.memoryRoot, String(config.port)])
        let requests = Pipe()
        let responses = Pipe()
        let errors = Pipe()
        errorPipe = errors
        errors.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil }
            else { self?.appendPrivateLog(data) }
        }
        p.standardError = errors
        p.standardOutput = requests // stdout is exclusively newline-delimited RPC.
        p.standardInput = responses
        let bridge = NativeBridge(reader: requests.fileHandleForReading, writer: responses.fileHandleForWriting) { [weak self, weak p] in
            guard let self = self, let p = p, self.server === p else { return }
            if !self.stopping { self.recordNativeDiagnostic("bridge", "bridge_lost") }
            if p.isRunning { p.terminate() }
            self.setStatus("Native connection service unavailable — restart server")
        }
        nativeBridge = bridge
        p.terminationHandler = { [weak self] child in
            DispatchQueue.main.async {
                guard let self = self, self.server === child else { return }
                self.recordChildExit(status: child.terminationStatus, reason: child.terminationReason)
                self.errorPipe?.fileHandleForReading.readabilityHandler = nil
                self.errorPipe = nil
                self.nativeBridge?.stop()
                self.nativeBridge = nil
                self.connectionState = nil
                self.server = nil
                if !self.stopping { self.setStatus("Server stopped (\(child.terminationStatus)) — see logs") }
            }
        }
        do {
            server = p
            startupTime = Date()
            try p.run()
            // Process owns/closes the child pipe ends; closing their stale
            // FileHandles again can close a descriptor already reused by AppKit.
            bridge.start()
            checkHealth()
        } catch {
            errors.fileHandleForReading.readabilityHandler = nil
            errorPipe = nil
            bridge.stop()
            recordNativeDiagnostic("startup", "native_start_failed")
            nativeBridge = nil
            server = nil
            setStatus("Could not start server — see logs")
            reportFailure()
        }
    }

    private func portIsAvailable() -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout.size(ofValue: reuse)))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = UInt16(config.port).bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
    }

    private func checkHealth() {
        guard !quitting, !stopping, !healthInFlight, let child = server, child.isRunning else { return }
        healthInFlight = true
        // Control availability is independent of the selected target's health.
        var request = controlRequest("/companion/state", timeout: 4)
        request.httpMethod = "GET"
        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            let state = data.flatMap { try? JSONDecoder().decode(CompanionState.self, from: $0) }
            let ok = error == nil && (response as? HTTPURLResponse)?.statusCode == 200 && state != nil
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.healthInFlight = false
                guard self.server === child, child.isRunning, !self.stopping, !self.quitting else { return }
                if ok, let state = state {
                    self.present(state)
                } else if Date().timeIntervalSince(self.startupTime) > 15 {
                    self.setStatus("Server not responding — see logs")
                }
            }
        }.resume()
    }

    private func controlRequest(_ path: String, timeout: TimeInterval) -> URLRequest {
        var request = URLRequest(url: URL(string: baseURL + path)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func present(_ state: CompanionState) {
        connectionState = state
        let suffix = state.health == "connected" ? "Connected" : state.health == "credential_unavailable" ? "Access key unavailable" : "Offline"
        // Profile names are untrusted display text, not log messages.
        let label = state.active?.name.replacingOccurrences(of: "\n", with: " ") ?? "Selected brain"
        let text = "\(label) · \(suffix)" + (state.phase == "preparing" ? " · Switching…" : "")
        setStatus(text)
    }

    // Stop only Process instances we created; never kill by port/name/stale PID.
    private func stopServer(_ completion: @escaping () -> Void) {
        stopping = true
        setStatus("Stopping…")
        nativeBridge?.stop()
        nativeBridge = nil
        let children = [server].compactMap { $0 }.filter { $0.isRunning }
        children.forEach { $0.terminate() }
        let deadline = Date().addingTimeInterval(8)
        func wait() {
            let alive = children.filter { $0.isRunning }
            if alive.isEmpty { DispatchQueue.main.async(execute: completion); return }
            if Date() >= deadline { alive.forEach { Darwin.kill($0.processIdentifier, SIGKILL) } }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { wait() }
        }
        wait()
    }

    private func reportFailure() {
        fputs("jumpyBrain internal host failed; see private diagnostics.\n", stderr)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if !ownsLock || config == nil { return .terminateNow }
        if quitting { return .terminateLater }
        quitting = true
        parentTimer?.invalidate()
        healthTimer?.invalidate()
        stopServer { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let companion = Companion()
app.delegate = companion
app.run()
