"""Offline failure injection for kylin-profile.py. All paths are disposable."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "kylin-profile.py"
spec = importlib.util.spec_from_file_location("profile_backup", SCRIPT)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


class ColdProfile(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        home = self.root / "home"
        env = patch.dict(os.environ, HOME=str(home), XDG_CONFIG_HOME=str(home / ".config"),
                         PI_DESKTOP_DATA_DIR="", PI_DESKTOP_AGENTS_DIR=str(home / ".agents"))
        env.start()
        self.addCleanup(env.stop)
        self.paths = tool.profile(None)
        self.data = self.paths["data"]
        self.anchor = self.paths["anchor"]
        self.data.mkdir(parents=True)
        self.anchor.mkdir(parents=True)
        self.backup = self.root / "backup"
        self.db = self.data / "pi.sqlite"
        connection = sqlite3.connect(self.db)
        connection.execute("PRAGMA user_version=34")
        connection.close()
        self.file = self.anchor / "settings"
        self.file.write_bytes(b"original")
        self.file.chmod(0o600)
        (self.anchor / "link").symlink_to("settings")

    def save(self):
        tool.validate_paths(self.paths, self.backup)
        with contextlib.redirect_stdout(io.StringIO()) as output:
            tool.snapshot(self.paths, self.backup)
        return output.getvalue().strip()

    def test_no_overlay_and_interrupted_restore_retries(self):
        checksum = self.save()
        before = tool.verify(self.paths, self.backup, checksum)
        self.file.write_bytes(b"newer")
        (self.data / "new-only").write_bytes(b"retained")
        self.paths["skills"].mkdir(parents=True)
        (self.paths["skills"] / "new-skill").write_bytes(b"later")
        rename = Path.rename

        def interrupt(path, target):
            if target == self.anchor:
                raise InterruptedError()
            return rename(path, target)

        with contextlib.redirect_stdout(io.StringIO()):
            with patch.object(Path, "rename", interrupt), self.assertRaises(InterruptedError):
                tool.restore(self.paths, self.backup, before)
            self.assertFalse(self.anchor.exists())
            tool.restore(self.paths, self.backup, tool.verify(self.paths, self.backup, checksum))
        self.assertEqual(tool.inventory(self.paths), before)
        self.assertEqual(self.file.read_bytes(), b"original")
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertTrue((self.anchor / "link").is_symlink())
        self.assertFalse((self.data / "new-only").exists())
        for name, expected in [("new-only", b"retained"), ("settings", b"newer"), ("new-skill", b"later")]:
            saved = list(self.root.glob("**/.pie-recovery-*/previous/" + name))
            self.assertIn(expected, [path.read_bytes() for path in saved])

    def test_wrong_digest_modified_backup_and_reuse_fail_closed(self):
        checksum = self.save()
        with self.assertRaises(FileExistsError):
            self.save()
        with self.assertRaises(ValueError):
            tool.verify(self.paths, self.backup, "0" * 64)
        (self.backup / "anchor/settings").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            tool.verify(self.paths, self.backup, checksum)
        self.assertEqual(self.file.read_bytes(), b"original")

    def test_failed_copy_cannot_publish_a_manifest_or_move_live_data(self):
        with patch.object(tool.shutil, "copytree", side_effect=OSError("out of space")):
            with self.assertRaises(OSError):
                self.save()
        self.assertFalse((self.backup / "manifest.json").exists())
        self.backup = self.root / "retry"
        checksum = self.save()
        self.file.write_bytes(b"changed")
        before = tool.inventory(self.paths)
        with patch.object(tool.shutil, "copytree", side_effect=OSError("out of space")):
            with self.assertRaises(OSError):
                tool.restore(self.paths, self.backup, tool.verify(self.paths, self.backup, checksum))
        self.assertEqual(tool.inventory(self.paths), before)

    def test_invalid_source_is_never_published(self):
        for relative in ["SingletonLock", "storage-location.json"]:
            path = self.anchor / relative
            path.write_text(json.dumps({"version": 1, "roots": {"data": "/", "browser": "/"}}))
            with self.assertRaises(ValueError):
                self.save()
            path.unlink()
        wal = self.data / "pi.sqlite-wal"
        wal.write_bytes(b"pending")
        with self.assertRaises(ValueError):
            self.save()
        wal.unlink()
        connection = sqlite3.connect(self.db)
        connection.execute("PRAGMA user_version=35")
        connection.close()
        with self.assertRaises(ValueError):
            self.save()
        self.assertFalse(self.backup.exists())

    def test_overlapping_and_symlink_roots_rejected(self):
        alias = self.root / "alias"
        alias.symlink_to(self.data)
        for path in (self.root, alias, self.data, self.data / "unsafe", alias / "unsafe"):
            with self.assertRaises(ValueError):
                tool.validate_paths(self.paths, path)

    def test_unfinished_migration_requires_recovery_first(self):
        roots = {"browser": str(self.anchor), "data": str(self.data)}
        (self.anchor / "storage-location.json").write_text(json.dumps({
            "version": 1, "roots": roots, "pending": {"kind": "migrate"},
        }))
        with self.assertRaises(ValueError):
            self.save()
        self.assertFalse(self.backup.exists())


if __name__ == "__main__":
    unittest.main()
