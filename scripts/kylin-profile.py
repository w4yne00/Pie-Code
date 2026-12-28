"""Cold backup and recovery for a local Pie Code 0.25.0 profile (Python 3.8+)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def fingerprint(root):
    result = hashlib.sha256()

    def visit(path):
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            value = os.readlink(path)
        elif stat.S_ISREG(info.st_mode):
            value = digest(path)
        elif stat.S_ISDIR(info.st_mode):
            value = None
        else:
            raise ValueError("Special file found. Check that all writers have stopped.")
        entry = [str(path.relative_to(root)), info.st_mode, value]
        result.update(json.dumps(entry).encode() + b"\n")
        if stat.S_ISDIR(info.st_mode):
            for child in sorted(path.iterdir()):
                visit(child)

    visit(root)
    return result.hexdigest()


def profile(relocated):
    home = Path.home().resolve()
    require(not os.environ.get("PI_DESKTOP_DATA_DIR") and
            os.environ.get("PI_DESKTOP_AGENTS_DIR", str(home / ".agents")) == str(home / ".agents"),
            "Custom environment overrides require a separate backup plan.")
    anchor = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config") / "Pie Code"
    paths = {"data": home / ".pie-code"}
    if relocated:
        paths.update(data=relocated / "data", browser=relocated / "browser")
    paths.update(modes=home / ".pi/modes", skills=home / ".agents/skills", anchor=anchor)
    return paths


def validate_paths(paths, backup):
    if Path("/proc/self").is_dir():
        for proc in Path("/proc").glob("[0-9]*"):
            try:
                if proc.stat().st_uid == os.getuid():
                    require((proc / "comm").read_text(errors="replace").strip() not in
                            {"pie-code", "pi-desktop-host", "pi-desktop-host-core"},
                            "Exit Pie Code and its Host before continuing.")
            except FileNotFoundError:
                continue  # A process ended while enumerating /proc.
    roots = [*paths.values(), backup]
    for path in roots:
        require(path.is_absolute() and path.resolve() == path and not path.is_symlink(),
                "Use canonical absolute paths without symlinked roots.")
        require(roots.count(path) == 1 and not any(p in path.parents for p in roots),
                "Profile and backup paths must be disjoint.")
        require(not path.exists() or path.is_dir(), "Expected a directory.")
    for key in ("anchor", "browser"):
        if key in paths:
            require(not os.path.lexists(paths[key] / "SingletonLock"), "Desktop lock found.")


def check_source(paths):
    pointer = paths["anchor"] / "storage-location.json"
    require(not pointer.is_symlink(), "Unexpected storage pointer symlink.")
    if pointer.exists():
        state = json.loads(pointer.read_text())
        expected = {"data": str(paths["data"]), "browser": str(paths.get("browser", paths["anchor"]))}
        require(state["version"] == 1 and state["roots"] == expected and
                not state.get("pending") and not state.get("failedMigration"),
                "Unexpected storage location or unfinished migration.")
    else:
        require("browser" not in paths, "Missing relocation pointer.")
    db = paths["data"] / "pi.sqlite"
    require(db.is_file() and not db.is_symlink(), "Missing local database.")
    for suffix in ("-wal", "-journal"):
        sidecar = db.with_name(db.name + suffix)
        require(not sidecar.is_symlink() and (not sidecar.exists() or not sidecar.stat().st_size),
                "Database is not checkpointed. Close the old application cleanly.")
    # Read only SQLite's fixed header. Kylin's system SQLite need not support
    # the bundled Host's FTS5 tokenizer. Never open the live DB for writing.
    with db.open("rb") as stream:
        header = stream.read(100)
    require(len(header) == 100 and header.startswith(b"SQLite format 3\x00") and
            int.from_bytes(header[60:64], "big") == 34, "Expected a checkpointed v34 database.")


def inventory(paths):
    return {name: fingerprint(path) if path.exists() else None for name, path in paths.items()}


def snapshot(paths, backup):
    check_source(paths)
    for key in ("data", "anchor", "browser"):
        if key in paths:
            require(paths[key].is_dir(), "Missing profile root.")
    before = inventory(paths)
    backup.mkdir(mode=0o700)
    for name, path in paths.items():
        if before[name] is not None:
            shutil.copytree(path, backup / name, symlinks=True)
    validate_paths(paths, backup)
    require(inventory(paths) == before, "Profile changed during backup.")
    require(inventory({k: backup / k for k in paths}) == before, "Incomplete copy.")
    manifest = backup / "manifest.json"
    manifest.write_text(json.dumps({"paths": {k: str(v) for k, v in paths.items()},
                                    "sha256": before}, sort_keys=True))
    print(digest(manifest))


def verify(paths, backup, checksum):
    manifest = backup / "manifest.json"
    require(not manifest.is_symlink() and manifest.is_file(), "Missing backup manifest.")
    raw = manifest.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == checksum, "Wrong manifest digest.")
    saved = json.loads(raw)
    require(saved["paths"] == {k: str(v) for k, v in paths.items()}, "Wrong profile.")
    copies = {k: backup / k for k in paths}
    require(all(not p.is_symlink() for p in copies.values()) and
            inventory(copies) == saved["sha256"], "Damaged or incomplete backup.")
    return saved["sha256"]


def restore(paths, backup, hashes):
    # Stage every copy first. Never merge trees or discard post-upgrade files.
    staged = {}
    for name, path in paths.items():
        current = fingerprint(path) if path.exists() else None
        if hashes[name] == current:
            continue
        require(path.parent.is_dir(), "Reconnect the original storage volume.")
        slot = Path(tempfile.mkdtemp(dir=path.parent, prefix=".pie-recovery-"))
        staged[name] = slot
        if hashes[name] is not None:
            shutil.copytree(backup / name, slot / "saved", symlinks=True)
            require(fingerprint(slot / "saved") == hashes[name], "Damaged staged copy.")
    validate_paths(paths, backup)
    for name, slot in staged.items():
        path = paths[name]
        if path.exists():
            path.rename(slot / "previous")
            print("Retained:", slot / "previous", flush=True)
        if hashes[name] is not None:
            (slot / "saved").rename(path)
    require(inventory(paths) == hashes, "Restore incomplete. Keep Pie Code stopped and retry.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "verify", "restore"))
    parser.add_argument("backup", type=Path)
    parser.add_argument("--relocated", type=Path, help="Parent of migrated data/ and browser/")
    parser.add_argument("--stopped", required=True, action="store_true",
                        help="Confirm Desktop, Host, plugins and other writers are stopped")
    parser.add_argument("--sha256", help="Independently saved manifest digest")
    args = parser.parse_args()
    os.umask(0o077)
    paths = profile(args.relocated)
    validate_paths(paths, args.backup)
    if args.action == "backup":
        snapshot(paths, args.backup)
    else:
        hashes = verify(paths, args.backup, args.sha256)
        if args.action == "restore":
            restore(paths, args.backup, hashes)


if __name__ == "__main__":
    main()
