"""Preview the ForkSelf rename or write a private, new dotenv file."""

import argparse
import os
import re
from pathlib import Path


ASSIGNMENT = re.compile(r"\s*(?:export[ \t]+)?(?P<key>[A-Za-z_][A-Za-z0-9_]*)[ \t]*=(?P<value>.*)")
QUOTED = re.compile(r"""(?P<quote>["'\x60])(?:\\.|(?!(?P=quote))[^\\])*(?P=quote)\s*(?:#.*)?""")
OLD = "AI_BUILDER_"
NEW = "FORKSELF_"


def migrate(data):
    text = data.decode("utf-8")
    bom = "\ufeff" if text.startswith("\ufeff") else ""
    lines = text[len(bom):].splitlines(keepends=True)
    seen = {}
    changes = []
    for i, line in enumerate(lines):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        number = i + 1
        match = ASSIGNMENT.fullmatch(line.rstrip("\r\n"))
        if not match:
            raise ValueError(f"line {number}: expected a single-line KEY=value assignment")
        value = match["value"].lstrip()
        if value.startswith(("'", '"', "\x60")) and not QUOTED.fullmatch(value):
            raise ValueError(f"line {number}: review multiline or unmatched quotes manually")
        if re.search(r"\$\{?AI_BUILDER_", value):
            raise ValueError(f"line {number}: update the legacy variable reference manually")
        key = match["key"]
        if not key.startswith((OLD, NEW)):
            continue
        target = NEW + key[len(OLD):] if key.startswith(OLD) else key
        if target in seen:
            raise ValueError(f"lines {seen[target]} and {number} both set {target}. Resolve the conflict first.")
        seen[target] = number
        if key != target:
            changes.append((key, target))
            lines[i] = line[:match.start("key")] + target + line[match.end("key"):]
    return (bom + "".join(lines)).encode("utf-8"), changes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, help="create a new file, never overwrite the source or an existing file")
    args = parser.parse_args()
    try:
        result, changes = migrate(args.source.read_bytes())
        for old, new in changes:
            print(f"{old} -> {new}")
        if args.output:
            with open(args.output, "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as target:
                target.write(result)
            print(f"Created {args.output} with {len(changes)} renamed keys. Existing files are unchanged.")
        else:
            print(f"Preview: {len(changes)} keys to rename. Use --output FILE to write the result.")
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
