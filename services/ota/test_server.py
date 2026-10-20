import hashlib
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import importlib.util

import server

_spec = importlib.util.spec_from_file_location("publish_firmware", Path(__file__).parent / "scripts/publish-firmware.py")
publish_firmware = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(publish_firmware)


class OtaServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.data = b"firmware-bytes" * 100
        (self.dir / "10001.bin").write_bytes(self.data)
        server.FIRMWARE_DIR = self.dir
        self.httpd = server.create_server("127.0.0.1", 0)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def assert_404(self, path):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self.base + path)
        self.assertEqual(ctx.exception.code, 404)

    def test_download_by_version(self):
        response = urllib.request.urlopen(self.base + "/firmware/10001.bin")
        body = response.read()
        self.assertEqual(int(response.headers["Content-Length"]), len(self.data))
        self.assertEqual(hashlib.sha256(body).digest(), hashlib.sha256(self.data).digest())

    def test_unknown_version_is_404(self):
        self.assert_404("/firmware/10002.bin")

    def test_non_numeric_and_traversal_paths_are_404(self):
        (self.dir.parent / "secret.bin").write_bytes(b"x")
        self.addCleanup((self.dir.parent / "secret.bin").unlink)
        for path in ("/firmware/../secret.bin", "/firmware/%2e%2e/secret.bin", "/firmware/abc.bin",
                     "/firmware/10001.bin?x=1", "/api/firmware/latest"):
            self.assert_404(path)


class EncodeVersionTest(unittest.TestCase):
    def test_matches_on_chain_encoding(self):
        self.assertEqual(publish_firmware.encode_version("1.0.0"), 10000)
        self.assertEqual(publish_firmware.encode_version("1.2.3"), 10203)
        for invalid in ("0.0.0", "1.100.0", "1.0", "v1.0.0", "1.0.0-rc"):
            self.assertIsNone(publish_firmware.encode_version(invalid))


if __name__ == "__main__":
    unittest.main()
