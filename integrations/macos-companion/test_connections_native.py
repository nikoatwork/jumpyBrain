#!/usr/bin/env python3
"""Disposable macOS native connection regressions; no app install or login changes.

Compile a COPY of Companion.swift, replacing only its top-level app entrypoint.
Production bridge, diagnostics and log methods remain intact. A cold Swift module cache can
take minutes. Remote access keys live in the runtime's ~/.config/jumpybrain/.env
(see test/env-file-credentials.test.js); the native host must hold no Keychain code
and must reject the removed get/set/delete bridge operations.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import selectors
import shutil
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent

HARNESS = r'''
extension Companion {
    func fixtureHost(_ directory: String) {
        config = Configuration(node: "/unused", qmd: "/unused", memoryRoot: directory,
            runtimeRoot: directory, supportDirectory: directory, port: 3787)
        func check(_ value: Bool, _ message: String) {
            if !value { fputs("Host assertion: " + message + "\n", stderr); exit(1) }
        }
        recordNativeDiagnostic("startup", "none")
        recordNativeDiagnostic("bridge", "bridge_lost")
        for _ in 0..<70 { recordNativeDiagnostic("connection", "none") }
        let diagnosticURL = URL(fileURLWithPath: directory).appendingPathComponent("native-diagnostics.json")
        let data = try! Data(contentsOf: diagnosticURL)
        let packet = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
        let events = packet["events"] as! [[String: Any]]
        check(events.count == 64 && (packet["dropped"] as? Int ?? 0) > 0, "native diagnostic bounds/omissions")
        check(events.contains { ($0["code"] as? String) == "bridge_lost" }, "polling preserves native failures")
        check(!String(data: data, encoding: .utf8)!.contains(directory), "native diagnostics omit local paths")
        var info = stat()
        check(lstat(diagnosticURL.path, &info) == 0 && info.st_mode & 0o777 == 0o600, "private diagnostic snapshot")
        print("PASS diagnostics: private bounded native lifecycle history, failure priority, omissions, safe snapshot")
        stopping = true
        recordChildExit(status: 0, reason: .exit)
        recordChildExit(status: SIGTERM, reason: .uncaughtSignal)
        recordChildExit(status: SIGKILL, reason: .uncaughtSignal)
        recordChildExit(status: 1, reason: .exit)
        stopping = false
        recordChildExit(status: 0, reason: .exit)
        let finalPacket = try! JSONSerialization.jsonObject(with: Data(contentsOf: diagnosticURL)) as! [String: Any]
        let finalEvents = Array((finalPacket["events"] as! [[String: Any]]).suffix(5))
        check(finalEvents.map { $0["code"] as! String } == ["normal", "normal", "child_terminated", "child_terminated", "child_terminated"], "expected vs failing shutdown")
        check(finalEvents.map { $0["outcome"] as! String } == ["ok", "ok", "failed", "failed", "failed"], "shutdown outcomes survive snapshot normalization")
        prepareLog()
        for _ in 0..<100 { appendPrivateLog(Data(repeating: 65, count: 65536)) }
        let logInfo = try! FileManager.default.attributesOfItem(atPath: logURL.path)
        check((logInfo[.size] as! NSNumber).intValue <= 262144, "continuous stderr bound")
        output = nil
        let entry = { (days: Double, text: String) in Date().addingTimeInterval(-days * 86400).ISO8601Format() + " companion: " + text + "\n" }
        try! Data((entry(40, "old") + "undated old detail\n" + entry(8, "older") + entry(2, "recent") + "undated recent detail\n").utf8).write(to: logURL)
        prepareLog(); appendPrivateLog(Data("new\n".utf8))
        let keptLog = try! String(contentsOf: logURL, encoding: .utf8)
        check(!keptLog.contains("old") && keptLog.contains("recent\nundated recent detail\nnew\n"), "log entries expire after seven days")
        output = nil
        try! Data((entry(8, "old") + "undated").utf8).write(to: logURL)
        prepareLog()
        check(try! Data(contentsOf: logURL).isEmpty, "a wholly expired log is cleared")
        output = nil
        try! Data("undated only\n".utf8).write(to: logURL)
        prepareLog()
        check(try! String(contentsOf: logURL, encoding: .utf8) == "undated only\n", "recent undated output stays")
        output = nil
        try! FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-8 * 86400)], ofItemAtPath: logURL.path)
        prepareLog()
        check(try! Data(contentsOf: logURL).isEmpty, "undated output expires seven days after the last write")
        output = nil
        try! FileManager.default.removeItem(at: logURL)
        let foreign = directory + "/foreign-log"
        try! Data("preserved".utf8).write(to: URL(fileURLWithPath: foreign))
        try! FileManager.default.createSymbolicLink(atPath: logURL.path, withDestinationPath: foreign)
        prepareLog(); appendPrivateLog(Data("must not write".utf8))
        check(String(data: try! Data(contentsOf: URL(fileURLWithPath: foreign)), encoding: .utf8) == "preserved", "linked log never changed")
        print("PASS runtime hygiene: expected/failing native shutdown, continuous 256 KiB log ceiling, seven-day entry expiry, foreign symlink preserved")
    }
}

signal(SIGPIPE, SIG_IGN)
let mode = CommandLine.arguments[1]
if mode == "--host" {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    let fixture = Companion()
    fixture.fixtureHost(CommandLine.arguments[2])
    exit(0)
} else {
    let bridge = NativeBridge(reader: .standardInput, writer: .standardOutput) { exit(70) }
    bridge.start()
    dispatchMain()
}
'''


def build(directory):
    source = (HERE / "Companion.swift").read_text()
    for obsolete in ("profilesItem", "switchBrain", "switchInFlight", "indexItem", "indexer", "refreshIndex",
                     '"/companion/switch"', '"/memories/all/index"', '"X-Companion-Generation"'):
        assert obsolete not in source, "Obsolete native action/state remains: " + obsolete
    for keychain in ("import Security", "import LocalAuthentication", "SecItem", "SecKeychain", "kSecClass", "LAContext"):
        assert keychain not in source, "Keychain code must not return to the native host: " + keychain
    entry = "let app = NSApplication.shared\n"
    assert source.count(entry) == 1, "Production anchors changed; review extraction"
    source = source.split(entry)[0] + HARNESS
    swift = directory / "Fixture.swift"
    swift.write_text(source)
    compiler = Path(subprocess.check_output(["xcrun", "--find", "swiftc"], text=True).strip())
    headers = compiler.parent.parent / "include/swift"
    old, new = headers / "module.modulemap", headers / "bridging.modulemap"
    options = []
    if all(p.exists() and "module SwiftBridging" in p.read_text() for p in (old, new)):
        empty = directory / "empty.modulemap"
        empty.write_text("// Hide obsolete duplicate locally.\n")
        overlay = directory / "overlay.json"
        overlay.write_text(json.dumps({"version": 0, "case-sensitive": "false", "roots": [
            {"type": "file", "name": str(old), "external-contents": str(empty)}]}))
        options = ["-vfsoverlay", str(overlay)]
    sdk = subprocess.check_output(["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip()
    binary = directory / "native-fixture"
    print("Compiling disposable native fixture (cold Swift cache can take minutes)...", flush=True)
    subprocess.run([str(compiler), "-swift-version", "5", "-O", "-sdk", sdk,
        "-target", platform.machine() + "-apple-macos13.0", "-module-cache-path", str(directory / "cache"),
        *options, "-framework", "AppKit",
        str(swift), "-o", str(binary)], check=True, timeout=600)
    subprocess.run(["codesign", "--force", "--sign", "-", str(binary)], check=True, capture_output=True)
    return binary


class RPC:
    def __init__(self, binary):
        self.process = subprocess.Popen([str(binary), "--rpc"], stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.buffer = b""

    def send(self, packet):
        data = json.dumps(packet).encode() + b"\n"
        self.process.stdin.write(data)
        self.process.stdin.flush()

    def receive(self):
        deadline = time.monotonic() + 15
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while b"\n" not in self.buffer:
                assert selector.select(max(0, deadline - time.monotonic())), "Native reply timed out (prompts must stay disabled)"
                data = os.read(self.process.stdout.fileno(), 65536)
                assert data, "Native bridge closed unexpectedly"
                self.buffer += data
        line, self.buffer = self.buffer.split(b"\n", 1)
        return json.loads(line)

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            stream.close()


def malformed(binary):
    def frame(**fields):
        return json.dumps(dict(id="a", operation="select-folder") | fields).encode() + b"\n"
    cases = {
        "invalid JSON": b"not-json-fixture-secret\n",
        "non-object": b"[]\n",
        "boolean id": frame(id=True),
        "empty id": frame(id=""),
        "overlong id": frame(id="i" * 129),
        "fractional id": frame(id=1.5),
        "unsafe integer": frame(id=9007199254740992),
        "unknown operation": frame(operation="invalid"),
        "removed Keychain get": frame(operation="get", reference="fixture-only"),
        "removed Keychain set": frame(operation="set", reference="fixture-only", key="fixture-secret"),
        "removed Keychain delete": frame(operation="delete", reference="fixture-only"),
        "overlong frame": b'{"id":"a","operation":"select-folder","pad":"' + b"r" * 16400 + b'"}\n',
        "bounded unfinished input": b"x" * 32769,
        "duplicate pending id": frame() + frame(),
        "pending-work limit": b"".join(frame(id=str(i)) for i in range(33)),
        "EOF": b"",
    }
    for name, data in cases.items():
        process = subprocess.Popen([str(binary), "--rpc"], stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            # Keep stdin open: malformed input must close promptly without waiting for EOF.
            if data:
                process.stdin.write(data)
                process.stdin.flush()
            else:
                process.stdin.close()
            assert process.wait(timeout=5) == 70, "Expected protocol failure: " + name
            assert process.stdout.read() == b"", "Malformed request produced output: " + name
            diagnostics = process.stderr.read()
            allowed = {b"Native connection bridge failed: invalid_frame", b"Native connection bridge failed: read_error", b"Native connection bridge failed: pipe_eof"}
            assert all(line in allowed for line in diagnostics.splitlines()), "Malformed request leaked non-static diagnostics: " + name
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
    print("PASS RPC: " + str(len(cases)) + " malformed/EOF cases fail closed within 5s with static reason codes only")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    if sys.platform != "darwin" or not shutil.which("xcrun"):
        parser.error("Requires macOS 13+ and Xcode command-line tools")
    with tempfile.TemporaryDirectory(prefix="jumpybrain-native-connections-") as scratch:
        directory = Path(scratch)
        binary = build(directory)
        malformed(binary)
        subprocess.run([str(binary), "--host", str(directory)], check=True, timeout=30)
    print("PASS disposable native regressions; temporary build removed")


if __name__ == "__main__":
    main()
