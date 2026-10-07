#!/usr/bin/env python3
"""Copy the esp32dev build into firmware/ and write manifest.json."""
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BIN = ROOT.parents[1] / "firmware/esp32/.pio/build/esp32dev/firmware.bin"


def main():
    if len(sys.argv) < 2 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]):
        sys.exit("Usage: publish-firmware.py <major.minor.patch> [firmware.bin]")
    version = sys.argv[1]
    source = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_BIN
    if not source.is_file():
        sys.exit(f"Firmware not found: {source}")
    target_dir = ROOT / "firmware"
    target_dir.mkdir(exist_ok=True)
    target = target_dir / f"firmware-{version}.bin"
    shutil.copyfile(source, target)
    data = target.read_bytes()
    manifest = {
        "version": version,
        "file": target.name,
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    (target_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
