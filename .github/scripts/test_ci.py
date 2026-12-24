import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import ci


class PlanTests(unittest.TestCase):
    def test_controller_and_node_distribute_the_same_platform_skill(self):
        root = Path(__file__).resolve().parents[2]
        controller = root / "controller/internal/capabilities/resources/forkself_skill.md"
        node = root / "node/internal/platform/forkself_skill.md"
        self.assertEqual(controller.read_bytes(), node.read_bytes())
        self.assertIn("name: forkself", node.read_text(encoding="utf-8").splitlines()[:3])

    def test_select_paths(self):
        self.assertEqual(ci.select_components(["node/go.mod", "dashboard/src/api.ts"]), ("dashboard", "node"))
        self.assertEqual(ci.select_components(["README.md", "docs/ci.md"]), ())
        self.assertEqual(ci.select_components([".github/scripts/ci.py"]), ci.COMPONENTS)
        self.assertEqual(ci.select_components(["docker-compose.yml"]), ci.COMPONENTS)

    def test_manual_build_does_not_release_even_at_tag(self):
        result = ci.plan("workflow_dispatch", "refs/tags/v1.2.3", "ab" * 20, "19", {"inputs": {"component": "node"}})
        self.assertEqual(result["version"], "dev-19-abababa")
        self.assertEqual(json.loads(result["images"]), ["node"])
        self.assertEqual(result["controller"], "false")
        self.assertEqual(result["dashboard"], "false")

    def test_published_push_builds_one_complete_version(self):
        with patch("ci.subprocess.check_output", return_value=b"node/file with spaces\x00") as diff:
            result = ci.plan("push", "refs/heads/main", "a" * 40, "18", {"before": "b" * 40}, publish=True)
        self.assertEqual(diff.call_args.args[0][-2:], ["b" * 40, "HEAD"])
        self.assertEqual(result["channel"], "dev")
        self.assertEqual(result["commit"], "a" * 40)
        self.assertEqual(json.loads(result["images"]), ["controller", "dashboard", "node", "worker"])

    def test_checks_stay_selective_and_docs_do_not_publish(self):
        with patch("ci.changed_components", return_value=("dashboard",)):
            check = ci.plan("push", "refs/heads/main", "a" * 40, "18", {}, publish=False)
            self.assertEqual(json.loads(check["images"]), ["dashboard"])
        with patch("ci.changed_components", return_value=()):
            docs = ci.plan("push", "refs/heads/main", "a" * 40, "18", {}, publish=True)
            self.assertEqual(json.loads(docs["images"]), [])

    def test_stable_is_a_single_product_version(self):
        result = ci.plan("push", "refs/tags/v1.2.3", "a" * 40, "7", {}, publish=True)
        self.assertEqual(result["version"], "v1.2.3")
        self.assertEqual(result["channel"], "stable")
        self.assertEqual(json.loads(result["images"]), ["controller", "dashboard", "node", "worker"])
        with self.assertRaises(ValueError):
            ci.plan("push", "refs/tags/v1.2.3/invalid", "a" * 40, "7", {})


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name)
        self.output = self.source / "release"
        self.node = self.source / "node-binaries"
        self.bundle(self.node, [f"forkself-node-{p}" for p in ci.PLATFORMS])

    def bundle(self, folder, files):
        folder.mkdir()
        lines = []
        for name in files:
            (folder / name).write_bytes(name.encode())
            lines.append(f"{hashlib.sha256(name.encode()).hexdigest()}  {name}\n")
        (folder / "SHA256SUMS").write_text("".join(lines), encoding="ascii")

    def test_product_manifest_includes_all_platforms_and_dashboard(self):
        self.bundle(self.source / "controller-binaries", [f"forkself-controller-{p}" for p in ci.PLATFORMS])
        self.bundle(self.source / "dashboard-dist", ["forkself-dashboard-dist.tar.gz"])
        ci.assemble(self.source, self.output, "stable")
        self.assertEqual(len(list(self.output.iterdir())), 8)
        manifest = (self.output / "SHA256SUMS").read_text(encoding="ascii").splitlines()
        self.assertEqual(len(manifest), 7)
        for line in manifest:
            digest, name = line.split()
            self.assertEqual(hashlib.sha256((self.output / name).read_bytes()).hexdigest(), digest)

    def test_dev_contains_just_the_ota_payload(self):
        sums = self.node / "SHA256SUMS"
        sums.write_text(sums.read_text(encoding="ascii").replace("  ", " *"), encoding="ascii")
        ci.assemble(self.source, self.output, "dev")
        self.assertEqual({file.name for file in self.output.iterdir()}, {
            "forkself-node-linux-amd64", "forkself-node-linux-arm64",
            "forkself-node-windows-amd64.exe", "SHA256SUMS",
        })

    def test_modified_asset_or_missing_component_blocks_release(self):
        with self.assertRaises(FileNotFoundError):
            ci.assemble(self.source, self.output, "stable")
        (self.node / "forkself-node-linux-amd64").write_bytes(b"wrong binary")
        with self.assertRaisesRegex(ValueError, "SHA256SUMS"):
            ci.assemble(self.source, self.source / "bad", "dev")
