import hashlib
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import server


class OtaServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.data = b"firmware-bytes" * 100
        (self.dir / "fw.bin").write_bytes(self.data)
        (self.dir / "manifest.json").write_text(json.dumps({
            "version": "1.0.1", "file": "fw.bin", "size": len(self.data),
            "sha256": hashlib.sha256(self.data).hexdigest(),
        }))
        server.FIRMWARE_DIR = self.dir
        server.MANIFEST_PATH = self.dir / "manifest.json"
        self.httpd = server.create_server("127.0.0.1", 0)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def test_manifest_and_download_match(self):
        meta = json.load(urllib.request.urlopen(self.base + "/api/firmware/latest"))
        body = urllib.request.urlopen(self.base + meta["downloadUrl"]).read()
        self.assertEqual(meta["version"], "1.0.1")
        self.assertEqual(meta["size"], len(body))
        self.assertEqual(meta["sha256"], hashlib.sha256(body).hexdigest())

    def test_missing_file_is_404(self):
        (self.dir / "fw.bin").unlink()
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self.base + "/api/firmware/download")
        self.assertEqual(ctx.exception.code, 404)

    def test_path_traversal_manifest_rejected(self):
        (self.dir / "manifest.json").write_text(json.dumps({
            "version": "1.0.1", "file": "../etc/passwd", "size": 1, "sha256": "0",
        }))
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self.base + "/api/firmware/download")
        self.assertEqual(ctx.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
