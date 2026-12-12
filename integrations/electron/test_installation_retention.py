"""Cheap repeated software cycles and adversarial ownership fixtures; no user home."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('software_retention', Path(__file__).with_name('installation-retention.py'))
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)


class SoftwareRetention(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.root = self.home / '.jumpybrain'; self.root.mkdir()
        self.store = r.Store(self.root, self.home)
        self.memory = self.home / 'brain'; self.memory.mkdir()
        (self.memory / 'keep.md').write_bytes(b'canonical\x00fixture\n')
        (self.root / 'install-manifest.json').write_text(json.dumps(dict(memoryRoot=str(self.memory))))

    def runtime(self, file):
        backend = file / 'dist/adapters/backend-host'; backend.mkdir(parents=True)
        (backend / 'runtime-pins.js').write_text('export const BUNDLE_PIN_PROTOCOL = 1;')
        (file / 'package.json').write_text('{"name":"jumpybrain","version":"0.3.19"}')
        (file / 'dist/cli.js').write_text('console.log("0.3.19")')
        (file / 'payload').write_bytes(b'x' * 16384)
        return file

    def generation(self, producer='source-cli', number=0, components=('cli',), terminal=True):
        base, prefix = {
            'source-cli': (self.root, 'app.previous-'),
            'updater': (self.home / 'Library/Application Support/jumpyBrain Updates', 'update-'),
            'dogfood': (self.root / 'dogfood', 'candidate-'),
        }[producer]
        base.mkdir(parents=True, exist_ok=True)
        directory = base / (prefix + str(number)); directory.mkdir()
        relative = 'app' if producer == 'source-cli' else 'unpacked/package'
        runtime = self.runtime(directory / relative)
        with self.store.locked():
            key = self.store.begin(producer, [self.store.payload(directory, runtimes=[relative])], components)
            if terminal: self.store.finish(key)
        return key, directory, runtime

    def apply(self):
        with self.store.locked(): return self.store.cleanup(True)

    def test_twenty_cycles_for_each_producer_and_mixed_entry_points_plateau(self):
        measurements = {}
        for producer in ['source-cli', 'updater', 'dogfood', 'mixed']:
            sizes = []
            for i in range(20):
                actual = ['source-cli', 'updater', 'dogfood'][i % 3] if producer == 'mixed' else producer
                self.generation(actual, f'{producer}-{i}', ('cli', 'desktop'))
                report = self.apply()
                self.assertEqual(len(self.store.load()['records']), 1)
                self.assertEqual(len(set(report['rollback'].values())), 1)
                sizes.append(report['ownedLogicalBytes'])
            if producer == 'mixed': self.assertEqual(sizes[3:], sizes[:-3], (producer, sizes))
            else: self.assertEqual(len(set(sizes[2:])), 1, (producer, sizes))
            # A separate unpruned control measures the same 20 synthetic trees.
            for i in range(20):
                actual = ['source-cli', 'updater', 'dogfood'][i % 3] if producer == 'mixed' else producer
                self.generation(actual, f'control-{producer}-{i}', ('cli', 'desktop'))
                if i == 0: self.apply()
            before = self.store.cleanup()['ownedLogicalBytes']
            self.assertEqual(len(self.store.load()['records']), 20)
            after = self.apply()['ownedLogicalBytes']
            self.assertEqual(len(self.store.load()['records']), 1)
            measurements[producer] = dict(cycles=20, retainedGenerations=1, logicalBytes=after, unprunedControlBytes=before)
        self.assertLessEqual(len(self.store.load()['history']), r.HISTORY)
        self.assertEqual((self.memory / 'keep.md').read_bytes(), b'canonical\x00fixture\n')
        print('Repeated software fixture:', json.dumps(measurements, sort_keys=True))

    def test_preview_does_not_write_any_file_or_retirement_state(self):
        self.generation(number=0); self.generation(number=1)
        before = {str(p): p.read_bytes() for p in self.home.rglob('*') if p.is_file()}
        report = self.store.cleanup()
        self.assertGreater(report['eligibleBytes'], 0)
        self.assertEqual(before, {str(p): p.read_bytes() for p in self.home.rglob('*') if p.is_file()})
        self.assertFalse((self.home / '.jumpybrain-runtime-pins').exists())
        empty = self.home / 'empty'; empty.mkdir()
        self.assertEqual(r.Store(empty, self.home).cleanup()['entries'], [])
        self.assertEqual(list(empty.iterdir()), [])

    def test_incomplete_journal_worker_child_and_uncertain_pid_protect(self):
        _, unfinished, _ = self.generation(number=0, terminal=False)
        _, journal, _ = self.generation(number=1)
        (journal / 'transaction.json').write_text('{"phase":"publishing"}')
        _, worker, _ = self.generation(number=2)
        (worker / 'state.json').write_text(json.dumps(dict(pid=os.getpid())))
        _, child, _ = self.generation(number=3)
        (child / 'child.json').write_text(json.dumps(dict(pid=os.getpid())))
        _, uncertain, runtime = self.generation(number=4)
        pins = runtime / '.backend-pins'; pins.mkdir(mode=0o700)
        (pins / 'unknown').write_text('{"pid":null}')
        self.generation(number=5); self.apply()
        for file in [unfinished, journal, worker, child, uncertain]: self.assertTrue(file.exists())
        self.assertIn('Unknown process owner', [e['reason'] for e in self.store.cleanup()['entries']])

    def test_custom_installation_is_independent_of_default_rollback(self):
        original, _, _ = self.generation()
        root = self.home / 'custom-cli'; root.mkdir()
        custom = r.Store(root, self.home)
        copies = []
        for i in range(2):
            directory = root / f'app.previous-{i}'; directory.mkdir(); self.runtime(directory / 'app')
            with custom.locked():
                key = custom.begin('source-cli', [custom.payload(directory, runtimes=['app'])], ['cli'])
                custom.finish(key)
            copies.append(directory)
        self.apply(); self.assertTrue(all(p.exists() for p in copies))
        with custom.locked(): custom.cleanup(True)
        self.assertFalse(copies[0].exists()); self.assertTrue(copies[1].exists())
        self.assertEqual(self.store.load()['rollback'], dict(cli=original))


class DirectDesktopCycles(unittest.TestCase):
    def test_twenty_actual_desktop_install_calls_keep_one_archive_and_usable_rollback(self):
        spec = importlib.util.spec_from_file_location('desktop_cycle', Path(__file__).with_name('desktop-install.py'))
        desktop = importlib.util.module_from_spec(spec); spec.loader.exec_module(desktop)
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary); root = home / '.jumpybrain'; root.mkdir()
            memory = home / 'brain'; memory.mkdir(); (memory / 'keep.md').write_text('unchanged')
            support = home / 'support'
            config = dict(memoryRoot=str(memory), supportDirectory=str(support), port=3787,
                          launchAgent=str(home / 'Library/LaunchAgents/local.jumpybrain.desktop.plist'),
                          legacyLaunchAgent=str(home / 'Library/LaunchAgents/local.jumpybrain.companion.plist'))
            (root / 'install-manifest.json').write_text(json.dumps(config))
            built = home / 'built.app'
            (built / 'Contents/Resources').mkdir(parents=True); (built / 'Contents/MacOS').mkdir()
            (built / 'Contents/MacOS/jumpyBrain').write_text('working executable')
            (built / 'Contents/Resources/desktop.json').write_text(json.dumps(config))
            (built / 'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=desktop.DESKTOP, CFBundleShortVersionString='0.3.19')))
            sizes = []
            with patch.object(desktop, 'configuration', return_value=config), patch.object(desktop.subprocess, 'run'), redirect_stdout(io.StringIO()):
                for i in range(20):
                    desktop.install_bundle(built, home, inspect_running=lambda apps: False, unload_legacy=False)
                    archives = list((home / 'Library/Application Support/jumpyBrain Backups').glob('before-*.tar.gz'))
                    self.assertEqual(len(archives), 0 if i == 0 else 1)
                    self.assertEqual(list((home / 'Applications').glob('.jumpybrain-install-*')), [])
                    sizes.append(sum(p.stat().st_size for p in archives))
            self.assertLess(max(sizes[2:]) - min(sizes[2:]), 100, sizes)
            import tarfile
            with tarfile.open(archives[0]) as archive:
                self.assertEqual(archive.extractfile('previous-installation/jumpyBrain.app/Contents/MacOS/jumpyBrain').read(), b'working executable')
            self.assertEqual((memory / 'keep.md').read_text(), 'unchanged')
            print('Direct desktop fixture:', json.dumps(dict(cycles=20, retainedArchives=len(archives), compressedBytes=sizes[-1])))


if __name__ == '__main__': unittest.main()
