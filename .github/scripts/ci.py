"""Select changed components and assemble release assets for Node OTA."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


COMPONENTS = ("controller", "dashboard", "node")
PLATFORMS = ("linux-amd64", "linux-arm64", "windows-amd64.exe")


def select_components(paths):
    selected = set()
    for path in paths:
        top = path.split("/", 1)[0]
        if top in COMPONENTS:
            selected.add(top)
        elif top != "docs" and not path.endswith(".md"):
            return COMPONENTS
    return tuple(name for name in COMPONENTS if name in selected)


def changed_components(event):
    before = event["pull_request"]["base"]["sha"] if "pull_request" in event else event["before"]
    if not re.fullmatch(r"[a-f0-9]{40}", before):
        raise ValueError("Invalid comparison commit")
    if before == "0" * 40 or event.get("forced"):
        print("New or rewritten branch, checking all components.")
        return COMPONENTS
    # HEAD is the merge commit on pull requests. Include both sides of cross-module moves.
    diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", before, "HEAD"])
    return select_components(os.fsdecode(path) for path in diff.split(b"\0") if path)


def plan(event_name, ref, sha, run_number, event, publish=False):
    short = sha[:7]
    stable = event_name == "push" and ref.startswith("refs/tags/")
    if stable:
        version = ref.removeprefix("refs/tags/")
        if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", version) or len(version) > 64:
            raise ValueError("Stable releases require a vMAJOR.MINOR.PATCH tag")
        selected = COMPONENTS
    else:
        version = f"dev-{run_number}-{short}"
        if event_name == "workflow_dispatch":
            component = event["inputs"]["component"]
            if component not in (*COMPONENTS, "all"):
                raise ValueError("Unknown workflow component")
            selected = COMPONENTS if component == "all" else (component,)
        else:
            selected = changed_components(event)
            # Published images must all be rebuildable from the same release commit.
            if publish and event_name == "push" and selected:
                selected = COMPONENTS
    images = list(selected)
    if publish and event_name == "push" and "node" in images:
        images.append("worker")
    return {
        **{name: str(name in selected).lower() for name in COMPONENTS},
        "images": json.dumps(images),
        "version": version,
        "channel": "stable" if stable else "dev",
        "commit": sha,
        "time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def assemble(source, output, channel):
    if channel not in ("dev", "stable"):
        raise ValueError("Expected dev or stable channel")
    components = COMPONENTS if channel == "stable" else ("node",)
    output.mkdir()
    manifest = []
    for component in components:
        if component == "dashboard":
            folder = source / "dashboard-dist"
            names = ["forkself-dashboard-dist.tar.gz"]
        else:
            folder = source / f"{component}-binaries"
            names = [f"forkself-{component}-{platform}" for platform in PLATFORMS]
        lines = (folder / "SHA256SUMS").read_text(encoding="ascii").splitlines()
        # sha256sum uses a binary marker on Windows and a space on Linux.
        expected = [line.replace(" *", "  ", 1) for line in lines]
        actual = []
        for name in names:
            asset = folder / name
            if not asset.is_file() or asset.is_symlink() or not asset.stat().st_size:
                raise ValueError(f"Missing, invalid or empty asset: {asset}")
            with asset.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            actual.append(f"{digest}  {name}")
            shutil.copyfile(asset, output / name)
        if sorted(actual) != sorted(expected):
            raise ValueError(f"Unexpected SHA256SUMS for {component}")
        manifest.extend(actual)
    (output / "SHA256SUMS").write_text("\n".join(sorted(manifest)) + "\n", encoding="ascii", newline="\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["plan"]:
        result = plan(
            os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"], os.environ["GITHUB_SHA"],
            os.environ["GITHUB_RUN_NUMBER"], json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")),
            publish=os.environ["PUBLISH"] == "true",
        )
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            for key, value in result.items():
                print(f"{key}={value}", file=output)
    elif sys.argv[1:] == ["assemble"]:
        assemble(Path("artifacts"), Path("release"), os.environ["RELEASE_CHANNEL"])
    else:
        sys.exit("Usage: ci.py plan|assemble")
