"""Offline release ledger and read-only checks against deployed ForkSelf assets."""

import argparse
import hashlib
import json
import os
import re
import ssl
import subprocess
import tempfile
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def label(value):
    if not re.fullmatch(r"[\w][\w.+-]{0,127}", value):
        raise ValueError("Use short release labels, not URLs or credentials")
    return value


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def artifact(path):
    if path.is_file():
        return {"kind": "file", "sha256": sha256(path)}
    entries = []
    for child in path.rglob("*"):
        if child.is_symlink():
            raise ValueError("Artifact directory contains a symlink")
        if child.is_file():
            entries.append((child.relative_to(path).as_posix(), sha256(child)))
    if not entries:
        raise ValueError("Missing or empty artifact")
    payload = json.dumps(sorted(entries), separators=(",", ":")).encode()
    return {"kind": "directory", "sha256": hashlib.sha256(payload).hexdigest()}


def record(args):
    head = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], text=True).strip()
    if args.commit != head:
        raise ValueError("Use the full Git HEAD commit")
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=all"]):
        raise ValueError("Commit outstanding changes or use a clean worktree")
    assets = {}
    for spec in args.artifact:
        name, _, filename = spec.partition("=")
        if not filename or label(name) in assets:
            raise ValueError("Each artifact needs a unique name=path")
        assets[name] = artifact(Path(filename))
    ledger = {"createdAt": timestamp(), "commit": head, "version": label(args.version),
              "artifacts": assets, "targets": sorted(set(map(label, args.target))), "results": []}
    with args.file.open("x", encoding="utf-8") as stream:
        json.dump(ledger, stream, ensure_ascii=False, indent=2)


def read_ledger(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not re.fullmatch(r"[0-9a-f]{40,64}", str(data.get("commit", ""))):
        raise ValueError("Invalid release ledger")
    label(data["version"])
    return data


def result(args):
    data = read_ledger(args.file)
    if args.target not in data["targets"]:
        raise ValueError("Unknown release target")
    detail = args.detail.strip()
    if not detail or len(detail) > 300 or re.search(
            r"[\r\n]|://|@|\b(bearer|authorization|password|secret|token|cookie|api[-_]?key)\b|密码|密钥|令牌",
            detail, re.I):
        raise ValueError("Supply a short, non-sensitive summary without URLs or credentials")
    data["results"].append({"at": timestamp(), "target": args.target, "status": args.status, "detail": detail})
    stream = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=args.file.parent, delete=False)
    tmp = Path(stream.name)
    try:
        with stream:
            json.dump(data, stream, ensure_ascii=False, indent=2)
        os.replace(tmp, args.file)
    finally:
        tmp.unlink(missing_ok=True)


class Assets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = set()

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        href = attr.get({"script": "src", "link": "href"}.get(tag)) or ""
        if not href or not urllib.parse.urlsplit(href).path.endswith((".js", ".css", ".mjs")):
            return
        path = href.removeprefix("/")
        if not re.fullmatch(r"[\w./-]+", path) or any(part in ("", ".", "..") for part in path.split("/")):
            raise ValueError("Only local JS and CSS assets are supported")
        self.paths.add(path)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Use the final deployment URL without redirects")


def endpoint(url):
    parsed = urllib.parse.urlsplit(url)
    local = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if (not parsed.hostname or parsed.username is not None or parsed.query or parsed.fragment
            or not (parsed.scheme == "https" or (local and parsed.scheme == "http"))):
        raise ValueError("Use HTTPS or a loopback HTTP proxy, without credentials, query or fragment")
    return url


def verify(args):
    data = read_ledger(args.file)
    dashboard = endpoint(args.dashboard).rstrip("/") + "/"
    health = endpoint(args.health)
    handlers = [NoRedirect()]
    if any(urllib.parse.urlsplit(url).scheme == "https" for url in (dashboard, health)):
        handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=args.ca)))
    else:
        handlers.append(urllib.request.ProxyHandler({}))
    opener = urllib.request.build_opener(*handlers)

    def get(url, limit):
        req = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"})
        with opener.open(req, timeout=15) as response:
            if response.status != 200:
                raise ValueError("Unexpected HTTP status")
            return response.read(limit + 1)

    for name, url, key in (("Controller", health, "buildVersion"), ("Dashboard", dashboard + "version.json", "version")):
        live = json.loads(get(url, 65536))
        if not isinstance(live, dict) or (key == "buildVersion" and live.get("status") != "ok"):
            raise ValueError(f"{name} is unhealthy")
        if live.get("commit") != data["commit"] or live.get(key) != data["version"]:
            raise ValueError(f"{name} release mismatch")

    dist = args.dist.resolve(strict=True)
    recorded = data["artifacts"].get("dashboard")
    if recorded and recorded["kind"] == "directory" and artifact(dist) != recorded:
        raise ValueError("Dashboard dist does not match recorded artifact")
    assets = Assets()
    assets.feed((dist / "index.html").read_text(encoding="utf-8"))
    if not assets.paths:
        raise ValueError("No JS or CSS found in dashboard entry page")
    for path in ["index.html", *sorted(assets.paths)]:
        local = (dist / path).resolve(strict=True)
        if not local.is_relative_to(dist):
            raise ValueError("Asset outside dist")
        body = get(dashboard + ("" if path == "index.html" else path), local.stat().st_size)
        if hashlib.sha256(body).hexdigest() != sha256(local):
            raise ValueError(f"Deployed content mismatch for {path}")
    print(f"Verified Controller, dashboard, index.html and {len(assets.paths)} linked assets")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    def command(handler):
        cmd = commands.add_parser(handler.__name__)
        cmd.set_defaults(handler=handler)
        cmd.add_argument("--file", type=Path, required=True)
        return cmd

    create = command(record)
    create.add_argument("--commit", required=True)
    create.add_argument("--version", required=True)
    create.add_argument("--artifact", action="append", required=True)
    create.add_argument("--target", action="append", required=True)
    check = command(verify)
    check.add_argument("--dashboard", required=True)
    check.add_argument("--health", required=True)
    check.add_argument("--dist", type=Path, required=True)
    check.add_argument("--ca")
    append = command(result)
    append.add_argument("--target", required=True)
    append.add_argument("--status", choices=("passed", "failed", "pending"), required=True)
    append.add_argument("--detail", required=True)
    args = parser.parse_args(argv)
    try:
        args.handler(args)
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
