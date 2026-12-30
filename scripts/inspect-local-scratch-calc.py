"""Preview the reviewed calculator manifest without installing or loading code."""

import hashlib
import io
import json
import re
import sys
import zipfile


# Published by both the marketplace and AIUO-Net distribution catalogs.
SIZE = 444471
SHA256 = "21c759a0caf1f776a77342ae5aa8b20dfed4418ed18b484dbe184e2ef04effb6"


def inspect(path):
    with open(path, "rb") as source:
        data = source.read(SIZE + 1)
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        raise SystemExit("SHA-256 mismatch: expected pi.scratch-calc 0.3.4")

    # Parse the pinned bytes only. No extraction, imports or runtime profile.
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        if any(item.compress_type != zipfile.ZIP_STORED for item in package.infolist()):
            raise SystemExit("Expected a store-only piplug")
        if package.testzip() is not None:
            raise SystemExit("Invalid plugin CRC")
        manifest = json.loads(package.read("manifest.json"))
        panel = package.read(manifest["ui"]["panel"]).decode("utf-8")

    # Only the initial discovery default changes. Existing choices belong to Host.
    return {
        "sha256": SHA256,
        "redistribution": "unverified",
        "manifest": {**manifest, "enabledByDefault": False},
        "storageKeys": re.findall(r'const \w+_KEY = "(scratch-calc-[^"]+)";', panel),
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 inspect-local-scratch-calc.py ARCHIVE")
    print(json.dumps(inspect(sys.argv[1]), ensure_ascii=False, indent=2))
