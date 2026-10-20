#!/usr/bin/env python3
"""OTA server: serves firmware binaries by version over HTTPS (stdlib only).

The device learns which version to install, and its SHA-256, from the EnergyRegistry contract
(through the Oracle); this server only distributes bytes and is not trusted for integrity.
"""
import json
import os
import re
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FIRMWARE_DIR = Path(os.environ.get("OTA_FIRMWARE_DIR", ROOT / "firmware")).resolve()
CERT_DIR = Path(os.environ.get("OTA_CERT_DIR", ROOT / "certs")).resolve()
CHUNK = 4096
# On-chain version number (major * 10000 + minor * 100 + patch); digits only, so no path traversal.
FIRMWARE_PATH = re.compile(r"/firmware/(\d{1,9})\.bin")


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
        match = FIRMWARE_PATH.fullmatch(self.path)
        binary = FIRMWARE_DIR / f"{match.group(1)}.bin" if match else None
        if binary is None or not binary.is_file():
            self._json(404, {"error": "firmware not found"})
            return
        try:
            with binary.open("rb") as handle:
                size = os.fstat(handle.fileno()).st_size
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(size))
                self.end_headers()
                while chunk := handle.read(CHUNK):
                    self.wfile.write(chunk)
        except OSError as error:
            sys.stderr.write(f"[OTA] {self.address_string()} download failed: {error}\n")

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
