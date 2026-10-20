#!/usr/bin/env python3
"""Copia o build esp32dev para firmware/<versão>.bin e imprime o que registrar no dApp Distributor.

Uso: ``publish-firmware.py <major.minor.patch> [firmware.bin]``. O SHA-256 impresso é o ``firmwareHash``
a registrar on-chain; o ESP32 só instala um binário que reproduza esse hash.
"""
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BIN = ROOT.parents[1] / "firmware/esp32/.pio/build/esp32dev/firmware.bin"


def encode_version(text):
    """major.minor.patch -> major * 10000 + minor * 100 + patch (a mesma codificação do firmware e do dApp).

    Retorna ``None`` para texto inválido, minor/patch >= 100 ou 0.0.0.
    """
    match = re.fullmatch(r"(\d{1,5})\.(\d{1,2})\.(\d{1,2})", text)
    if not match:
        return None
    major, minor, patch = (int(part) for part in match.groups())
    return major * 10000 + minor * 100 + patch or None


def main():
    version = encode_version(sys.argv[1]) if len(sys.argv) > 1 else None
    if version is None:
        sys.exit("Usage: publish-firmware.py <major.minor.patch> [firmware.bin]  (minor/patch < 100, not 0.0.0)")
    source = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_BIN
    if not source.is_file():
        sys.exit(f"Firmware not found: {source}")
    target_dir = ROOT / "firmware"
    target_dir.mkdir(exist_ok=True)
    target = target_dir / f"{version}.bin"
    shutil.copyfile(source, target)
    data = target.read_bytes()
    print(json.dumps({
        "semver": sys.argv[1],
        "version": version,
        "file": target.name,
        "size": len(data),
        "sha256": "0x" + hashlib.sha256(data).hexdigest(),
    }, indent=2))
    print("Registre no dApp Distributor (Firmware > Registrar versão) com esta versão e este SHA-256.")


if __name__ == "__main__":
    main()
