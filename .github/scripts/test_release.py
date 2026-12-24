import json
import shutil
import subprocess
import tempfile
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dist = self.root / "dist"
        self.dist.mkdir()
        self.ledger = self.root / "release.json"
        self.version = "dev-123"
        self.commit = "ab" * 20
        (self.dist / "index.html").write_text(
            '<script src="/main.js"></script><link rel="stylesheet" href="/main.css">')
        (self.dist / "main.js").write_text("test")
        (self.dist / "main.css").write_text("body {}")
        (self.dist / "version.json").write_text(json.dumps({"commit": self.commit, "version": self.version}))
        self.args = SimpleNamespace(commit=self.commit, file=self.ledger, version=self.version,
                                    artifact=[f"dashboard={self.dist}", f"script={self.dist / 'main.js'}"],
                                    target=["workbench", "machine"])

    def record(self, status=b""):
        with patch.object(subprocess, "check_output", side_effect=[self.commit, status]):
            release.record(self.args)

    def test_record_refuses_uncommitted_or_wrong_head_and_overwrites(self):
        with self.assertRaisesRegex(ValueError, "clean worktree"):
            self.record(b"?? new.txt")
        self.args.commit = "00" * 20
        with self.assertRaisesRegex(ValueError, "HEAD"):
            self.record()
        self.args.commit = self.commit
        self.record()
        with self.assertRaises(FileExistsError):
            self.record()
        info = release.read_ledger(self.ledger)
        self.assertEqual(info["artifacts"]["script"]["sha256"], release.sha256(self.dist / "main.js"))
        self.assertNotIn(str(self.root), self.ledger.read_text())

    def test_append_results_without_embedded_credentials(self):
        self.record()
        for status in ("failed", "pending", "passed"):
            release.main(["result", "--file", str(self.ledger), "--target", "machine",
                          "--status", status, "--detail", "Device test"])
        with self.assertRaisesRegex(ValueError, "credentials"):
            release.result(SimpleNamespace(file=self.ledger, target="machine", detail="Bearer secret"))
        with self.assertRaisesRegex(ValueError, "Unknown"):
            release.result(SimpleNamespace(file=self.ledger, target="unknown"))
        self.assertEqual([item["status"] for item in release.read_ledger(self.ledger)["results"]],
                         ["failed", "pending", "passed"])

    def test_verify_actual_http_and_reject_stale_files(self):
        self.record()
        server_dir = shutil.copytree(self.dist, self.root / "deployed")
        health = {"version": "1", "buildVersion": self.version, "commit": self.commit, "status": "ok"}
        (server_dir / "healthz").write_text(json.dumps(health))
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(server_dir)))
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}/"
        args = SimpleNamespace(file=self.ledger, dashboard=base, health=base + "healthz", dist=self.dist, ca=None)
        release.verify(args)
        for filename in ("index.html", "main.js", "main.css", "version.json", "healthz"):
            with self.subTest(filename=filename):
                path = server_dir / filename
                saved = path.read_bytes()
                path.write_text(json.dumps({**health, "commit": "12" * 20}))
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    release.verify(args)
                path.write_bytes(saved)
        (self.dist / "main.js").write_text("different")
        with self.assertRaisesRegex(ValueError, "dist"):
            release.verify(args)

    def test_url_and_asset_boundaries(self):
        for url in ("http://example.com/", "https://user:password@example.com/", "https://example.com/?key=test"):
            with self.assertRaises(ValueError):
                release.endpoint(url)
        for src in ("https://example.com/x.js", "//example.com/a.js", "../secret.js"):
            with self.assertRaises(ValueError):
                release.Assets().feed(f'<script src="{src}"></script>')


if __name__ == "__main__":
    unittest.main()
