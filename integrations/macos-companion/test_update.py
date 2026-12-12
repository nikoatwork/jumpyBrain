#!/usr/bin/env python3
"""Disposable filesystem/mock-native coverage: no installed app, launchd or memory."""
from contextlib import redirect_stdout, redirect_stderr
import fcntl
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install
import update
import uninstall


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="jumpybrain-update-test-")
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.home = self.base / "home"
        self.root = self.home / ".jumpybrain"
        self.root.mkdir(parents=True)
        self.runtime = self.root / "app"
        self.stage = self.root / "app.installing"
        self.make_runtime(self.runtime, "old")
        self.make_runtime(self.stage, "new")
        self.manifest = {"version": 1, "installer": "jumpybrain-installer",
                         "installRoot": str(self.root), "appDir": str(self.runtime),
                         "binDir": str(self.root / "bin"), "cliPath": str(self.root / "bin/jumpybrain"),
                         "memoryRoot": str(self.base / "default-memory")}
        (self.root / "install-manifest.json").write_text(json.dumps(self.manifest))
        self.memory = self.base / "custom-memory"
        self.memory.mkdir()
        (self.memory / "jumpybrain.json").write_text('{"custom":true}\n')
        (self.memory / "notes.md").write_text("Canonical fixture content\n")
        self.support = self.base / "custom-support"
        self.support.mkdir()
        (self.support / "api-key").write_text("a" * 64 + "\n")
        (self.support / "companion.lock").touch()
        self.agent = self.home / "Library/LaunchAgents/local.jumpybrain.companion.plist"
        self.app = update.app_path(self.home)
        self.config = {"node": "/fixture/node", "qmd": "/fixture/qmd", "memoryRoot": str(self.memory),
                       "supportDirectory": str(self.support), "launchAgent": str(self.agent),
                       "runtimeRoot": str(self.runtime), "label": update.LABEL, "port": 4891,
                       "revision": "old", "futureSetting": {"preserve": True}}
        self.make_app(self.app, self.config)
        self.agent.parent.mkdir(parents=True)
        self.agent.write_bytes(plistlib.dumps(install.agent_plist(self.app, self.support)))
        (self.root / "cli-config.json").write_text('{"preserve":"remote policy"}\n')

    def make_runtime(self, path, version):
        (path / "dist").mkdir(parents=True)
        (path / "dist/cli.js").write_text(f"// {version}\n")
        (path / "package.json").write_text(json.dumps({"name": "jumpybrain", "version": version}))
        source = path / "integrations/macos-companion"
        source.mkdir(parents=True)
        (source / "Companion.swift").write_text(f"// {version} source\n")
        for helper in ("gateway.mjs", "extensions-gateway.mjs", "connections.mjs", "switch-coordinator.mjs", "menu-update.mjs",
                       "update-check.mjs", "install.py", "update.py", "uninstall.py", "lifecycle.py"):
            (source / helper).write_text(f"// {version} {helper}\n")

    def test_replacement_retains_legacy_and_live_backend_runtime_backups(self):
        backend = self.runtime / 'dist/adapters/backend-host'
        backend.mkdir(parents=True)
        (backend / 'runtime-pins.js').write_text('retention fixture')
        pins = self.runtime / '.backend-pins'
        pins.mkdir()
        (pins / 'live.json').write_text(json.dumps({'pid': os.getpid()}))
        built = self.base / 'built.app'
        self.make_app(built, self.config)
        update.replace_pair(self.stage, built, self.root, self.home)
        retained = list(self.root.glob('.companion-runtime-*/old/.backend-pins/live.json'))
        self.assertEqual(len(retained), 1)
        self.assertEqual(json.loads(retained[0].read_text())['pid'], os.getpid())
        self.assertTrue((self.runtime / 'dist/cli.js').exists())
        self.assertEqual((self.memory / 'notes.md').read_text(), 'Canonical fixture content\n')

    def make_app(self, path, config):
        (path / "Contents/Resources").mkdir(parents=True)
        (path / "Contents/MacOS").mkdir()
        (path / "Contents/MacOS/jumpyBrain").write_text("fixture executable\n")
        (path / "Contents/Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": update.LABEL,
                                                               "CFBundleExecutable": "jumpyBrain"}))
        (path / "Contents/Resources/Configuration.json").write_text(json.dumps(config))

    def write_config(self):
        (self.app / "Contents/Resources/Configuration.json").write_text(json.dumps(self.config))

    def fake_build(self, runtime, build, config, previous_app=None):
        self.assertEqual(previous_app, self.app)
        self.assertEqual(runtime, self.stage)
        self.assertEqual(config["runtimeRoot"], str(self.runtime))
        self.assert_locked()
        app = build / "jumpyBrain.app"
        self.make_app(app, dict(config, revision="new"))
        return app

    def assert_locked(self):
        with (self.support / "companion.lock").open() as lock:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def snapshot(self, root=None):
        root = root or self.base
        return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}

    def helper(self, mode):
        with patch.object(sys, "argv", ["update.py", mode, "--install-root", str(self.root), "--home", str(self.home)]):
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                return update.main()


class PreflightTests(Fixture):
    def test_check_is_read_only(self):
        before = self.snapshot()
        lock_stat = (self.support / "companion.lock").stat()
        self.assertEqual(self.helper("--detect"), 0)
        self.assertEqual(self.helper("--check"), 0)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual((self.support / "companion.lock").stat().st_ino, lock_stat.st_ino)

    def test_running_app_rejected_with_save_then_quit_message(self):
        with update.companion_lock(self.support):
            with self.assertRaisesRegex(update.SafetyError, "Saved.*Quit jumpyBrain"):
                with update.companion_lock(self.support):
                    pass
            self.assertEqual(self.helper("--check"), 1)
            # Ownership alone does not require the app to be stopped.
            self.assertEqual(self.helper("--detect"), 0)

class UninstallTests(Fixture):
    def remove(self):
        absent = subprocess.CompletedProcess([], 113, "", f'Could not find service "{update.LABEL}"')
        with patch.object(uninstall.subprocess, "run", return_value=absent) as run:
            uninstall.remove_companion(self.root, self.home)
            run.assert_called_once()

    def test_custom_paths_and_broken_runtime_key_preserve_all_data(self):
        self.agent.unlink()
        self.agent = self.base / "custom-agent.plist"
        self.config["launchAgent"] = str(self.agent)
        self.write_config()
        self.agent.write_bytes(plistlib.dumps(install.agent_plist(self.app, self.support)))
        (self.support / "api-key").write_text("broken key")
        (self.support / "connections.json").write_text('{"activeId":"preserve"}')
        (self.support / "companion.log").write_text("preserve diagnostics")
        (self.memory / "index.sqlite").write_bytes(b"preserve derived state")
        (self.runtime / "dist/cli.js").unlink()
        before = {p: self.snapshot(p) for p in (self.memory, self.runtime, self.support)}
        self.remove()
        self.assertFalse(self.app.exists())
        self.assertFalse(self.agent.exists())
        for path, content in before.items():
            self.assertEqual(self.snapshot(path), content)

    def test_owned_loaded_job_is_unloaded_before_deletion(self):
        output = f"job = {{\n\tpath = {self.agent}\n\tprogram = {self.app / 'Contents/MacOS/jumpyBrain'}\n\ttype = LaunchAgent\n}}"
        results = [subprocess.CompletedProcess([], 0, output, ""), subprocess.CompletedProcess([], 0)]
        with patch.object(uninstall.subprocess, "run", side_effect=results) as run:
            uninstall.remove_companion(self.root, self.home)
            self.assertEqual([call.args[0][1] for call in run.call_args_list], ["print", "bootout"])
        self.assertFalse(self.app.exists())

class TransactionTests(Fixture):
    def test_pair_commit_preserves_settings_key_login_memory_remote_and_lock(self):
        connections = self.support / "connections.json"
        connections.write_text('{"version":1,"credentialRef":"opaque-keychain-reference","activeId":"selected"}\n')
        connections.chmod(0o600)
        preserved = {p: p.read_bytes() for p in (connections, self.agent, self.support / "api-key", self.memory / "notes.md",
                                                self.memory / "jumpybrain.json", self.root / "cli-config.json",
                                                self.root / "install-manifest.json")}
        ino = (self.support / "companion.lock").stat().st_ino
        rename = os.rename

        def locked_rename(source, target):
            self.assert_locked()
            return rename(source, target)

        with patch.object(install, "build_app", side_effect=self.fake_build), patch.object(update.os, "rename", side_effect=locked_rename):
            update.commit(self.stage, self.root, self.home)
        config = update.inspect_companion(self.root, self.home)
        self.assertEqual(config, dict(self.config, revision="new"))
        self.assertEqual((self.runtime / "dist/cli.js").read_text(), "// new\n")
        self.assertFalse(self.stage.exists())
        for path, value in preserved.items():
            self.assertEqual(path.read_bytes(), value, path)
        self.assertEqual((self.support / "companion.lock").stat().st_ino, ino)
        with update.companion_lock(self.support):
            pass
        backups = list(self.root.glob(".companion-runtime-*/old/dist/cli.js"))
        self.assertEqual(len(backups), 1, "unproven legacy runtime remains available for inspection")
        self.assertEqual(backups[0].read_text(), "// old\n")
        self.assertFalse(list(self.app.parent.glob(".companion-*")))

    def test_rollback_at_every_swap_boundary(self):
        for failure in range(1, 5):
            with self.subTest(failure=failure):
                before = self.snapshot()
                rename = os.rename
                calls = 0

                def fail_once(source, target):
                    nonlocal calls
                    self.assert_locked()
                    calls += 1
                    if calls == failure:
                        raise OSError("injected rename failure")
                    return rename(source, target)

                with patch.object(install, "build_app", side_effect=self.fake_build), patch.object(update.os, "rename", side_effect=fail_once):
                    with self.assertRaisesRegex(OSError, "injected"):
                        update.commit(self.stage, self.root, self.home)
                self.assertEqual(before, self.snapshot())
                self.assertFalse(list(self.root.glob(".companion-*")))
                self.assertFalse(list(self.app.parent.glob(".companion-*")))

class NativeBuildTests(Fixture):
    def setUp(self):
        super().setUp()
        self.tools = self.base / "toolchain/usr"
        self.compiler = self.tools / "bin/swiftc"
        self.compiler.parent.mkdir(parents=True)
        self.compiler.write_text("fixture compiler")
        self.sdk = self.base / "sdk"
        self.sdk.mkdir()
        (self.sdk / "AppKit.tbd").write_text("fixture sdk")
        self.recipe = self.base / "install-recipe.py"
        self.recipe.write_text("fixture build recipe")
        for runtime in (self.runtime, self.stage):
            source = runtime / "integrations/macos-companion"
            for helper in ("menu-update.mjs", "update-check.mjs"):
                (source / helper).write_text(runtime.name + helper)
        self.commands = []
        self.verify_fails = False
        self.patches = [patch.object(install, "run", side_effect=self.native_run),
                        patch.object(install.subprocess, "check_output", side_effect=self.native_output),
                        patch.object(install.shutil, "which", return_value="/fixture/codesign"),
                        patch.object(install, "__file__", str(self.recipe))]
        for mock in self.patches:
            mock.start()
            self.addCleanup(mock.stop)

    def native_output(self, command, **kwargs):
        if "--find" in command:
            return str(self.compiler) + "\n"
        if "--show-sdk-path" in command:
            return str(self.sdk) + "\n"
        if "--version" in command:
            return "fixture Swift 5\n"
        raise AssertionError(command)

    def native_run(self, *args, **kwargs):
        self.commands.append(tuple(str(a) for a in args))
        if str(args[0]) == str(self.compiler):
            target = Path(args[args.index("-o") + 1])
            source = Path(args[args.index("-o") - 1])
            target.write_bytes(b"fixture native code:" + source.read_bytes())
            target.chmod(0o755)
            # Compiler gets only explicitly controlled variables.
            self.assertEqual(set(kwargs["env"]) - {"DEVELOPER_DIR", "TOOLCHAINS"},
                             {"PATH", "LANG", "HOME", "TMPDIR"})
        if "--verify" in args and self.verify_fails:
            raise subprocess.CalledProcessError(1, "codesign")

    def build(self, runtime=None, previous=None, *, reuse_artifact=False, native_artifact=None):
        scratch = Path(tempfile.mkdtemp(prefix="native-build-", dir=self.base))
        with redirect_stdout(io.StringIO()):
            return install.build_app(runtime or self.runtime, scratch, self.config, previous_app=previous, reuse_artifact=reuse_artifact, native_artifact=native_artifact)

    def compilations(self):
        return sum(command[0] == str(self.compiler) for command in self.commands)

    def seed(self):
        built = self.build()
        shutil.rmtree(self.app)
        shutil.copytree(built, self.app)
        # Only the native source is unchanged; runtime, package and helpers differ.
        shutil.copy2(self.runtime / "integrations/macos-companion/Companion.swift",
                     self.stage / "integrations/macos-companion/Companion.swift")
        self.commands.clear()

    def test_verified_release_native_bytes_avoid_compiler_and_sdk_probes(self):
        import base64
        import hashlib
        code = b"\xcf\xfa\xed\xfe" + b"fixture native executable"
        artifact = self.base / "release-native.json"
        fingerprint = install.artifact_fingerprint(self.runtime / "integrations/macos-companion", install.platform.machine(), self.recipe)
        artifact.write_text(json.dumps(dict(schemaVersion=1, version=json.loads((self.runtime / "package.json").read_text())["version"],
            architecture=install.platform.machine(), artifactFingerprint=fingerprint,
            executableDigest=hashlib.sha256(code).hexdigest(), executableBase64=base64.b64encode(code).decode())))
        with patch("native_artifacts.subprocess.run"), patch.object(install.subprocess, "check_output", side_effect=AssertionError("Release bytes need no compiler or SDK")):
            built = self.build(reuse_artifact=True, native_artifact=artifact)
        self.assertEqual((built / "Contents/MacOS/jumpyBrain").read_bytes(), code)
        self.assertEqual(self.compilations(), 0)

    def test_desktop_reuses_verified_artifact_without_inspecting_toolchain(self):
        with patch.object(install, "native_fingerprint", side_effect=AssertionError("SDK must not be hashed")):
            first = self.build(reuse_artifact=True)
        self.commands.clear()
        with patch.object(install, "native_fingerprint", side_effect=AssertionError("SDK must not be hashed")), \
                patch.object(install.subprocess, "check_output", side_effect=AssertionError("compiler must not be queried")):
            second = self.build(previous=first, reuse_artifact=True)
        self.assertEqual(self.compilations(), 0)
        self.assertEqual((first / "Contents/MacOS/jumpyBrain").read_bytes(),
                         (second / "Contents/MacOS/jumpyBrain").read_bytes())
        self.assertTrue(any("--verify" in command for command in self.commands))
        self.assertTrue(any("--sign" in command for command in self.commands))

    def test_reused_commit_refreshes_all_resources_revision_and_signature(self):
        self.seed()
        ino = (self.support / "companion.lock").stat().st_ino
        key = (self.support / "api-key").read_bytes()
        memory = self.snapshot(self.memory)
        update.commit(self.stage, self.root, self.home)
        self.assertEqual(self.compilations(), 0)
        self.assertEqual(update.inspect_companion(self.root, self.home), dict(self.config, revision="new"))
        self.assertEqual(plistlib.loads((self.app / "Contents/Info.plist").read_bytes())["CFBundleShortVersionString"], "new")
        for helper in ("menu-update.mjs", "update-check.mjs"):
            self.assertEqual((self.app / "Contents/Resources" / helper).read_bytes(),
                             (self.runtime / "integrations/macos-companion" / helper).read_bytes())
        self.assertTrue(any("--sign" in command and command[-1].endswith("jumpyBrain.app") for command in self.commands))
        self.assertEqual(key, (self.support / "api-key").read_bytes())
        self.assertEqual(memory, self.snapshot(self.memory))
        self.assertEqual(ino, (self.support / "companion.lock").stat().st_ino)

class StandaloneTests(Fixture):
    def run_install(self, extra=()):
        argv = ["install.py", "--home", str(self.home), "--install-root", str(self.root), *extra]
        with patch.object(sys, "argv", argv), patch.object(sys, "platform", "darwin"), redirect_stdout(io.StringIO()):
            return install.main()

    def standalone_build(self, runtime, build, config, previous_app=None):
        self.assertEqual(previous_app, self.app if self.app.exists() else None)
        self.assertEqual(runtime, self.runtime)
        self.assert_locked()
        app = build / "jumpyBrain.app"
        self.make_app(app, dict(config, revision="new"))
        return app

    def test_reinstall_uses_managed_runtime_preserves_config_and_never_starts(self):
        self.agent.unlink()
        original_runtime = self.snapshot(self.runtime)
        with patch.object(install, "build_app", side_effect=self.standalone_build), patch.object(install, "run") as run:
            self.assertEqual(self.run_install(), 0)
            run.assert_not_called()
        self.assertEqual(update.inspect_companion(self.root, self.home), dict(self.config, revision="new"))
        self.assertFalse(self.agent.exists())
        self.assertEqual(original_runtime, self.snapshot(self.runtime))

    def test_fresh_no_start_uses_managed_memory_and_creates_only_native_settings(self):
        shutil.rmtree(self.app)
        self.agent.unlink()
        self.manifest["memoryRoot"] = str(self.memory)
        (self.root / "install-manifest.json").write_text(json.dumps(self.manifest))
        self.support = self.home / "Library/Application Support/jumpyBrain Companion"
        before_memory, before_runtime = self.snapshot(self.memory), self.snapshot(self.runtime)
        with patch.object(install, "build_app", side_effect=self.standalone_build), patch.object(install.shutil, "which", return_value="/fixture/tool"), patch.object(install, "run") as run:
            self.run_install(["--no-start"])
            run.assert_not_called()
        config = update.inspect_companion(self.root, self.home)
        self.assertEqual(config["memoryRoot"], str(self.memory))
        self.assertEqual(config["runtimeRoot"], str(self.runtime))
        self.assertEqual(config["port"], 3787)
        self.assertTrue(self.agent.is_file())
        update.validate_key(self.support)
        self.assertEqual((self.support / "api-key").stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.snapshot(self.memory), before_memory)
        self.assertEqual(self.snapshot(self.runtime), before_runtime)

if __name__ == "__main__":
    unittest.main()
