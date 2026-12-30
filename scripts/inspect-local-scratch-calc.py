"""Inspect or stage the pinned calculator without executing plugin code."""

import hashlib
import io
import json
from pathlib import Path
import re
import sys
import zipfile


# Published by both the marketplace and AIUO-Net distribution catalogs.
SIZE = 444471
SHA256 = "21c759a0caf1f776a77342ae5aa8b20dfed4418ed18b484dbe184e2ef04effb6"


def inspect(path, destination=None):
    with open(path, "rb") as source:
        data = source.read(SIZE + 1)
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        raise SystemExit("SHA-256 mismatch: expected pi.scratch-calc 0.3.4")

    # Parse the pinned bytes only. No archive-supplied output paths.
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        if any(item.compress_type != zipfile.ZIP_STORED for item in package.infolist()):
            raise SystemExit("Expected a store-only piplug")
        if package.testzip() is not None:
            raise SystemExit("Invalid plugin CRC")
        manifest = json.loads(package.read("manifest.json"))
        panel = package.read(manifest["ui"]["panel"]).decode("utf-8")

        manifest["enabledByDefault"] = False
        if destination is not None:
            root = Path(destination)
            root.mkdir()
            (root / "renderer").mkdir()
            for name in ("main.js", "renderer/appearance-boot.js", "renderer/appearance.js",
                         "renderer/capsule-retint.js", "renderer/index.html",
                         "renderer/lucide.min.js", "renderer/panel-polish.css"):
                (root / name).write_bytes(package.read(name))
            notice = Path(__file__).with_name("scratch-calc-NOTICE.txt")
            (root / "NOTICE.txt").write_bytes(notice.read_bytes())
            (root / "manifest.json").write_bytes(json.dumps(
                manifest, ensure_ascii=False, indent=2).encode("utf-8"))

    # Only the initial discovery default changes. Existing choices belong to Host.
    return {
        "sha256": SHA256,
        "redistribution": "user-confirmed-bundling-only",
        "manifest": manifest,
        "storageKeys": re.findall(r'const \w+_KEY = "(scratch-calc-[^"]+)";', panel),
    }


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit("Usage: python3 inspect-local-scratch-calc.py ARCHIVE [NEW_DIRECTORY]")
    print(json.dumps(inspect(*sys.argv[1:]), ensure_ascii=False, indent=2))
