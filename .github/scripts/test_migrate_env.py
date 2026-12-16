import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "migrate_env.py"


class MigrateEnvTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / ".env"
        self.destination = self.source.with_suffix(".forkself")

    def invoke(self, *args):
        proc = subprocess.run([sys.executable, str(SCRIPT), self.source, *args], capture_output=True)
        self.assertNotIn(b"private-value", proc.stdout + proc.stderr)
        return proc

    def test_only_keys_change_and_preview_is_read_only(self):
        data = (b"\xef\xbb\xbf# AI_BUILDER_NODE_CONFIG\r\nPOSTGRES_PASSWORD=private-value\r\n"
                b" export AI_BUILDER_NODE_STATE = 'C:\\Old Files\\node-state.json' # keep\r\n"
                b'AI_BUILDER_ADMIN_TOKEN="private-value"\r\nAIB_CASE_ID=legacy')
        self.source.write_bytes(data)
        self.assertEqual(self.invoke().returncode, 0)
        self.assertFalse(self.destination.exists())
        result = self.invoke("--output", self.destination)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.source.read_bytes(), data)
        self.assertEqual(self.destination.read_bytes(), data.replace(b"AI_BUILDER_NODE_STATE", b"FORKSELF_NODE_STATE")
                         .replace(b"AI_BUILDER_ADMIN_TOKEN", b"FORKSELF_ADMIN_TOKEN"))
        if os.name == "posix":
            self.assertEqual(self.destination.stat().st_mode & 0o077, 0)

    def test_existing_files_never_overwritten(self):
        self.source.write_bytes(b"AI_BUILDER_ADMIN_TOKEN=private-value")
        self.destination.write_bytes(b"unchanged")
        for path in (self.source, self.destination):
            self.assertNotEqual(self.invoke("--output", path).returncode, 0)
        self.assertEqual(self.destination.read_bytes(), b"unchanged")
        self.assertEqual(self.source.read_bytes(), b"AI_BUILDER_ADMIN_TOKEN=private-value")

    def test_ambiguous_input_stops_before_writing(self):
        for data in (b"FORKSELF_X=1\nAI_BUILDER_X=private-value", b"INVALID private-value",
                     b"AI_BUILDER_X='private-value\nAI_BUILDER_Y=1'", b"Y=${AI_BUILDER_X}"):
            with self.subTest(data=data):
                self.source.write_bytes(data)
                self.assertNotEqual(self.invoke("--output", self.destination).returncode, 0)
                self.assertFalse(self.destination.exists())
