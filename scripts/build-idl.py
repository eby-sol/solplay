#!/usr/bin/env python3
"""Build the Anchor IDL without the Anchor CLI or Solana toolchain.

`anchor build` normally does this. The program's `idl-build` feature prints
IDL fragments from host-side tests; this script runs them and merges the
fragments the same way anchor-cli does.

Usage: python3 scripts/build-idl.py      (writes target/idl/solplay.json + app/house copies)
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROGRAM = os.path.join(ROOT, "programs", "solplay")


def short(name: str) -> str:
    return name.split("::")[-1]


def rename(obj):
    """Strip module paths from type names and `defined` references."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k == "name" and isinstance(v, str) and "::" in v:
                out[k] = short(v)
            elif k == "defined" and isinstance(v, dict) and "name" in v:
                out[k] = {**v, "name": short(v["name"])}
            else:
                out[k] = rename(v)
        return out
    if isinstance(obj, list):
        return [rename(x) for x in obj]
    return obj


def main():
    env = dict(os.environ, ANCHOR_IDL_BUILD_PROGRAM_PATH=PROGRAM)
    proc = subprocess.run(
        ["cargo", "test", "--features", "idl-build", "__anchor_private_print_idl",
         "--", "--show-output", "--quiet", "--test-threads=1"],
        cwd=PROGRAM, env=env, capture_output=True, text=True,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr[-4000:])
        sys.exit(proc.returncode)
    out = proc.stdout

    sections = re.findall(r"--- IDL begin (\w+) ---\n(.*?)\n--- IDL end \1 ---", out, re.S)
    idl, events, types, errors, address = None, [], [], [], None
    for kind, body in sections:
        data = json.loads(body)
        if kind == "program":
            idl = data
        elif kind == "address":
            address = json.loads(data) if isinstance(data, str) else data
        elif kind == "errors":
            errors = data
        elif kind == "event":
            events.append(data["event"])
            types.extend(data["types"])
    if idl is None:
        sys.exit("program IDL section not found")

    idl["address"] = address
    seen = {t["name"] for t in idl.get("types", [])}
    for t in types:
        if t["name"] not in seen:
            idl.setdefault("types", []).append(t)
            seen.add(t["name"])
    idl["events"] = events
    idl["errors"] = errors
    idl = rename(idl)
    for key in ("accounts", "events", "types"):
        idl[key] = sorted(idl.get(key, []), key=lambda x: x["name"])
    ordered = {k: idl[k] for k in ("address", "metadata", "instructions", "accounts", "events", "errors", "types")}

    text = json.dumps(ordered, indent=2) + "\n"
    targets = [
        os.path.join(ROOT, "target", "idl", "solplay.json"),
        os.path.join(ROOT, "house", "src", "idl", "solplay.json"),
        os.path.join(ROOT, "app", "src", "idl", "solplay.json"),
    ]
    for path in targets:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
        print("wrote", os.path.relpath(path, ROOT))
        # Typed IDL for the TS client, like `anchor build` emits in target/types.
        ts_path = path[:-5] + ".ts"
        subprocess.run(["node", os.path.join(ROOT, "scripts", "idl-types.js"), path, ts_path], check=True)
        print("wrote", os.path.relpath(ts_path, ROOT))


if __name__ == "__main__":
    main()
