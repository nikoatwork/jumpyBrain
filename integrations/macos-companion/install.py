"""Build the Mac app's internal native host bundle from a compiled runtime.

Never builds the CLI, bundles a runtime snapshot, or edits canonical memory.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import plistlib
import platform
import shutil
import subprocess
import time

from native_artifacts import artifact_fingerprint, load_native_artifact

from lifecycle import LABEL, SafetyError, regular, validate_runtime, read_json


def run(*args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


@contextmanager
def build_timing(stage):
    """Fixed stage names only; captured by the updater's private bounded log."""
    started = time.monotonic()
    outcome = "failed"
    try:
        yield
        outcome = "ok"
    finally:
        print("[build-timing] " + json.dumps(dict(schema=1, stage=stage,
              durationMs=round((time.monotonic() - started) * 1000), outcome=outcome)), flush=True)


NATIVE_BUILD_RECORD = "NativeBuild.json"


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def reuse_native(previous_app, executable, fingerprint):
    """Copy/validate only; any absent, corrupt or unverifiable record is a miss.

    Strip signatures only on the scratch copy. The digest describes unsigned
    code, avoiding a circular digest inside the newly signed bundle's resources.
    """
    if previous_app is None or fingerprint is None:
        return False
    try:
        record = read_json(previous_app / "Contents/Resources" / NATIVE_BUILD_RECORD)
        if (record.get("schemaVersion") != 1 or record.get("artifactFingerprint") != fingerprint
                or not isinstance(record.get("executableDigest"), str)):
            return False
        regular(previous_app / "Contents/MacOS/jumpyBrain")
        run("codesign", "--verify", "--strict", previous_app, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.copy2(previous_app / "Contents/MacOS/jumpyBrain", executable)
        run("codesign", "--remove-signature", executable, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if file_digest(executable) != record["executableDigest"] or not os.access(executable, os.X_OK):
            raise SafetyError("Cached native executable digest/mode mismatch")
        print("Reusing unchanged native companion executable (verified build inputs).", flush=True)
        return True
    except (SafetyError, OSError, ValueError, subprocess.CalledProcessError):
        if executable.exists():
            executable.unlink()
        return False


def build_app(runtime, build, config, previous_app=None, *, native_artifact=None, architecture=None):
    """Build only native assets in caller-owned scratch space; config targets final runtime."""
    package = validate_runtime(runtime)
    source = runtime / "integrations/macos-companion"
    # Keep stable Homebrew symlink paths, not version-specific Cellar targets.
    with build_timing("native-prerequisites"):
        run(config["node"], "--version", stdout=subprocess.DEVNULL)
        # In-app updates keep the CLI's recorded engine; accept the transitional one.
        run(config["node"], runtime / "scripts/qmd-install-check.mjs", "--allow-outdated", config["qmd"])
    if not shutil.which("codesign"):
        raise SafetyError("codesign must be installed before building the companion")
    config = dict(config, revision=package["version"])
    built_app = build / "jumpyBrain.app"
    macos = built_app / "Contents/MacOS"
    resources = built_app / "Contents/Resources"
    macos.mkdir(parents=True)
    resources.mkdir()
    native_source = build / "Companion.swift"
    shutil.copy2(regular(source / "Companion.swift"), native_source)
    executable = macos / "jumpyBrain"
    target_architecture = architecture or platform.machine()
    if target_architecture not in ("arm64", "x86_64"):
        raise SafetyError("Unsupported native helper architecture")
    # An already working signed binary needs no compiler/SDK revalidation.
    # Source, recipe and target architecture govern reuse, like a distributed
    # native artifact. Toolchain updates alone do not require recompilation.
    selected_fingerprint = artifact_fingerprint(source, target_architecture, Path(__file__))
    with build_timing("native-reuse-verify"):
        artifact_reused = reuse_native(previous_app, executable, selected_fingerprint)
    record = read_json(previous_app / "Contents/Resources" / NATIVE_BUILD_RECORD) if artifact_reused else None
    if not artifact_reused and native_artifact:
        with build_timing("native-release-verify"):
            record = load_native_artifact(native_artifact, executable, selected_fingerprint, target_architecture, package["version"])
            artifact_reused = record is not None
        print("Using verified release-native helper." if artifact_reused else "Release-native helper is incompatible; building from source.", flush=True)
    if artifact_reused:
        (resources / NATIVE_BUILD_RECORD).write_text(json.dumps(record, indent=2) + "\n")
    else:
        compiler = Path(subprocess.check_output(["xcrun", "--find", "swiftc"], text=True).strip())
        compiler_options = []
        headers = compiler.parent.parent / "include/swift"
        old_map, new_map = headers / "module.modulemap", headers / "bridging.modulemap"
        if all(p.exists() and "module SwiftBridging" in p.read_text() for p in [old_map, new_map]):
            # Some upgraded CLT installations retain the obsolete map alongside its
            # replacement. Hide it for this invocation only; never edit system tools.
            empty = build / "empty.modulemap"
            empty.write_text("// Obsolete duplicate SwiftBridging map hidden locally.\n")
            overlay = build / "swift-overlay.json"
            overlay.write_text(json.dumps({"version": 0, "case-sensitive": "false", "roots": [{
                "type": "file", "name": str(old_map), "external-contents": str(empty)
            }]}))
            compiler_options += ["-vfsoverlay", str(overlay)]
            print("Using a build-local overlay for duplicate CLT SwiftBridging maps.")
        sdk = subprocess.check_output(["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip()
        options = ["-swift-version", "5", "-O", "-sdk", sdk, "-target", f"{target_architecture}-apple-macos13.0",
                   "-framework", "AppKit"]
        # Make compiler inputs explicit rather than trusting arbitrary shell flags.
        environment = {"PATH": f"{compiler.parent}:/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C",
                       "HOME": str(build), "TMPDIR": str(build)}
        for key in ("DEVELOPER_DIR", "TOOLCHAINS"):
            if key in os.environ:
                environment[key] = os.environ[key]
        # Compile a snapshot, not a source that can change underneath this build.
        print("Compiling native companion (Swift; a fresh module cache can take a while)…", flush=True)
        with build_timing("native-compile"):
            run(compiler, *options, "-module-cache-path", build / "module-cache", *compiler_options,
                native_source, "-o", executable, env=environment)
        # Normalize codesign's Mach-O allocation before recording unsigned bytes.
        # The linker signature has a different __LINKEDIT allocation; simply
        # removing it would make the first subsequent bundle sign a false miss.
        with build_timing("native-normalize-signature"):
            run("codesign", "--force", "--sign", "-", executable)
            run("codesign", "--remove-signature", executable)
        (resources / NATIVE_BUILD_RECORD).write_text(json.dumps({
            "schemaVersion": 1, "fingerprint": None, "artifactFingerprint": selected_fingerprint,
            "executableDigest": file_digest(executable),
        }, indent=2) + "\n")
    (resources / "Configuration.json").write_text(json.dumps(config, indent=2) + "\n")
    info = {
        "CFBundleExecutable": "jumpyBrain", "CFBundleIdentifier": LABEL,
        "CFBundleName": "jumpyBrain", "CFBundleDisplayName": "jumpyBrain",
        "CFBundlePackageType": "APPL", "CFBundleVersion": "1",
        "CFBundleShortVersionString": package["version"], "LSUIElement": True,
        "LSMinimumSystemVersion": "13.0", "NSHighResolutionCapable": True,
    }
    (built_app / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    with build_timing("native-sign"):
        run("codesign", "--force", "--sign", "-", built_app)
    return built_app
