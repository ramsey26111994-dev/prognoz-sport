#!/usr/bin/env python3
"""Download the players + valuations files of the CC0 Transfermarkt dataset.

The dataset (https://github.com/dcaribou/transfermarkt-datasets) keeps its
data in Cloudflare R2 behind DVC pointer files. This fetcher resolves the
DVC directory object over plain HTTPS (public http remote, no credentials)
and downloads only the two files the values build needs:

    python3 scripts/fetch-transfermarkt-data.py --out /tmp/tm-data
    npx tsx scripts/build-transfermarkt-values.ts --dir /tmp/tm-data
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

DVC_FILE_URL = (
    "https://raw.githubusercontent.com/dcaribou/transfermarkt-datasets"
    "/master/data/raw/transfermarkt-api.dvc"
)
# Public HTTP remote from the dataset repo's .dvc/config.
R2_BASE = "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/dvc"


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "prognoz-sport-values-refresh"})
    with urllib.request.urlopen(req, timeout=120) as resp:  # noqa: S310 - fixed public URLs above
        return resp.read()


def object_url(md5: str) -> str:
    return f"{R2_BASE}/files/md5/{md5[:2]}/{md5[2:]}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="/tmp/tm-data")
    args = parser.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    dvc_text = fetch(DVC_FILE_URL).decode("utf-8", "replace")
    match = re.search(r"md5:\s*([0-9a-f]{32})\.dir", dvc_text)
    if not match:
        print("could not find DVC directory hash in transfermarkt-api.dvc", file=sys.stderr)
        return 1
    listing = json.loads(fetch(object_url(match.group(1))).decode("utf-8", "replace"))
    entries = listing.get("files", listing) if isinstance(listing, dict) else listing
    relpaths = [str(e.get("relpath", "")) for e in entries]
    print("dataset files:", ", ".join(relpaths))

    def pick(predicate) -> dict | None:
        hits = [e for e in entries if predicate(str(e.get("relpath", "")).lower())]
        hits.sort(key=lambda e: str(e.get("relpath", "")).lower())
        return hits[0] if hits else None

    players = pick(lambda p: "player" in p and "valuation" not in p and "appearance" not in p)
    valuations = pick(lambda p: "valuation" in p)
    for label, entry in (("players", players), ("valuations", valuations)):
        if not entry:
            print(f"no {label} file found in dataset listing", file=sys.stderr)
            return 1
        relpath = str(entry["relpath"])
        dest = out_dir / relpath.replace("/", "__")
        data = fetch(object_url(str(entry["md5"])))
        dest.write_bytes(data)
        print(f"{label}: {relpath} -> {dest} ({len(data)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
