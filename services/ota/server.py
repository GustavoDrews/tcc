#!/usr/bin/env python3
"""Local OTA server: HTTPS manifest and firmware download (stdlib only)."""
import json
import os
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FIRMWARE_DIR = Path(os.environ.get("OTA_FIRMWARE_DIR", ROOT / "firmware")).resolve()
CERT_DIR = Path(os.environ.get("OTA_CERT_DIR", ROOT / "certs")).resolve()
MANIFEST_PATH = FIRMWARE_DIR / "manifest.json"
CHUNK = 4096


def load_manifest():
    manifest = json.loads(MANIFEST_PATH.read_text())
    binary = (FIRMWARE_DIR / manifest["file"]).resolve()
    if binary.parent != FIRMWARE_DIR:
        raise ValueError("manifest file must be inside the firmware directory")
    return manifest, binary


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        # Handshake runs in the connection thread so a stalled client cannot block accept.
        if isinstance(self.request, ssl.SSLSocket):
            self.request.settimeout(10)
            self.request.do_handshake()
        super().setup()

    def _json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        try:
            if self.path == "/api/firmware/latest":
                manifest, _ = load_manifest()
                self._json(200, {
                    "version": manifest["version"],
                    "size": manifest["size"],
                    "sha256": manifest["sha256"],
                    "downloadUrl": "/api/firmware/download",
                    "signed": False,
                })
            elif self.path == "/api/firmware/download":
                manifest, binary = load_manifest()
                if not binary.is_file():
                    self._json(404, {"error": "firmware file not found"})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(binary.stat().st_size))
                self.end_headers()
                with binary.open("rb") as handle:
                    while chunk := handle.read(CHUNK):
                        self.wfile.write(chunk)
            else:
                self._json(404, {"error": "not found"})
        except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
            self._json(404, {"error": f"firmware unavailable: {type(error).__name__}"})

    def log_message(self, fmt, *args):
        sys.stderr.write(f"[OTA] {self.address_string()} {fmt % args}\n")


def create_server(host, port, cert=None, key=None):
    server = ThreadingHTTPServer((host, port), Handler)
    server.handle_error = lambda request, client: sys.stderr.write(
        f"[OTA] {client[0]} connection error: {sys.exc_info()[1]}\n")
    if cert and key:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    return server


def main():
    host = os.environ.get("OTA_BIND_HOST", "0.0.0.0")
    port = int(os.environ.get("OTA_PORT", "3443"))
    cert, key = CERT_DIR / "server.crt", CERT_DIR / "server.key"
    if not (cert.is_file() and key.is_file()):
        sys.exit(f"Missing {cert} / {key}; run scripts/generate-dev-certs.sh")
    server = create_server(host, port, cert, key)
    print(f"[OTA] HTTPS listening on {host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
