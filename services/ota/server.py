#!/usr/bin/env python3
"""Servidor OTA: distribui binários de firmware por versão via HTTPS (só biblioteca padrão).

O dispositivo descobre qual versão instalar, e o SHA-256 dela, pelo contrato EnergyRegistry
(via Oracle); este servidor só entrega bytes e não é confiável para integridade: o ESP32 aborta
a instalação se o SHA-256 do download não coincidir com o hash on-chain.

Rota única: ``GET /firmware/<versão>.bin`` -> 200 com o binário ou 404 ``{"error": "firmware not found"}``.
Variáveis de ambiente: ``OTA_FIRMWARE_DIR``, ``OTA_CERT_DIR``, ``OTA_BIND_HOST``, ``OTA_PORT``.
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
CHUNK = 4096  # bytes por escrita no socket durante o download
# Caracteres de controle C0, DEL e C1 viram \xNN no log (mesmas faixas da biblioteca padrão, sem depender do
# atributo privado dela): o caminho requisitado é dado não confiável e não pode injetar sequências de terminal.
_CONTROL_ESCAPES = str.maketrans({c: f"\\x{c:02x}" for c in [*range(0x20), *range(0x7F, 0xA0)]})
# Número de versão on-chain (major * 10000 + minor * 100 + patch); só dígitos, então não há path traversal.
FIRMWARE_PATH = re.compile(r"/firmware/(\d{1,9})\.bin")


class Handler(BaseHTTPRequestHandler):
    """Atende apenas ``GET /firmware/<versão>.bin``; qualquer outro caminho recebe 404."""

    def setup(self):
        # O handshake roda na thread da conexão, para que um cliente travado não bloqueie o accept.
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
        # Substitui o log padrão para usar o prefixo [OTA]. A mensagem é sanitizada antes de gravar; só o \n final,
        # adicionado aqui, encerra a linha.
        message = (fmt % args).translate(_CONTROL_ESCAPES)
        sys.stderr.write(f"[OTA] {self.address_string()} {message}\n")


def create_server(host, port, cert=None, key=None):
    """Cria o servidor; com ``cert`` e ``key`` usa TLS >= 1.2, sem eles HTTP simples (usado só pelos testes)."""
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
    """Ponto de entrada: exige ``server.crt``/``server.key`` em ``OTA_CERT_DIR`` e escuta em ``OTA_PORT`` (3443)."""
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
