#!/usr/bin/env python3
"""Download the players + valuations files of the CC0 Transfermarkt dataset.

The dataset (https://github.com/dcaribou/transfermarkt-datasets) keeps its
data in Cloudflare R2 behind DVC pointer files. This fetcher resolves the
DVC directory object over plain HTTPS (public http remote, no credentials)
and downloads only the two files the values build needs:

    python3 scripts/fetch-transfermarkt-data.py --out /tmp/tm-data
    npx tsx scripts/build-transfermarkt-values.ts --dir /tmp/tm-data

Failures are reported as workflow ::error:: annotations so the reason is
visible from the Actions API (sandboxed environments cannot read job logs).
"""

import argparse
import json
import re
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

DVC_FILE_URL = (
    "https://raw.githubusercontent.com/dcaribou/transfermarkt-datasets"
    "/master/data/raw/transfermarkt-api.dvc"
)
# Public HTTP remote from the dataset repo's .dvc/config.
R2_BASES = [
    "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/dvc",
    "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev",
]


def fail(message: str) -> int:
    one_line = " | ".join(part.strip() for part in message.splitlines() if part.strip())[:900]
    print(f"::error title=TransfermarktFetch::{one_line}", flush=True)
    return 1


def fetch(url: str, attempts: int = 3) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "prognoz-sport-values-refresh"})
            with urllib.request.urlopen(req, timeout=180) as resp:  # noqa: S310 - fixed public URLs above
                return resp.read()
        except Exception as exc:  # noqa: BLE001 - reported to caller
            last_exc = exc
            if attempt + 1 < attempts:
                time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed after {attempts} attempts: {last_exc}") from last_exc


def object_url(md5: str, base: str) -> str:
    return f"{base}/files/md5/{md5[:2]}/{md5[2:]}"


def fetch_object(md5: str) -> bytes:
    errors = []
    for base in R2_BASES:
        try:
            return fetch(object_url(md5, base), attempts=2)
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))
    raise RuntimeError(" | ".join(errors))


def fetch_dir_object(dir_md5: str) -> bytes:
    """DVC directory objects keep the full hash plus a '.dir' suffix in the key."""
    errors = []
    for base in R2_BASES:
        url = f"{base}/files/md5/{dir_md5[:2]}/{dir_md5[2:]}.dir"
        try:
            return fetch(url, attempts=2)
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))
    raise RuntimeError(" | ".join(errors))


def parse_listing(raw: bytes) -> list[tuple[str, str]]:
    """Tolerant DVC .dir parsing: returns (relpath, md5) pairs from known shapes."""
    data = json.loads(raw.decode("utf-8", "replace"))
    candidates: list = []
    if isinstance(data, list):
        candidates = data
    elif isinstance(data, dict):
        for key in ("files", "entries", "items", "objs"):
            if isinstance(data.get(key), list):
                candidates = data[key]
                break
        if not candidates:
            # Maybe a plain mapping relpath -> md5.
            if all(isinstance(v, str) for v in data.values()):
                return [(str(k), str(v)) for k, v in data.items()]
            raise RuntimeError(f"unexpected DVC dir object keys: {sorted(data.keys())}")
    out: list[tuple[str, str]] = []
    for entry in candidates:
        if isinstance(entry, dict):
            relpath = entry.get("relpath") or entry.get("path") or entry.get("name") or ""
            md5 = entry.get("md5") or entry.get("hash") or ""
            if relpath and md5:
                out.append((str(relpath), str(md5)))
        elif isinstance(entry, (list, tuple)) and len(entry) >= 2:
            out.append((str(entry[0]), str(entry[1])))
    if not out:
        raise RuntimeError(f"no (relpath, md5) entries parsed from DVC dir listing: {str(data)[:300]}")
    return out


def pick(entries: list[tuple[str, str]], predicate) -> tuple[str, str] | None:
    hits = [(p, m) for p, m in entries if predicate(p.lower())]
    hits.sort(key=lambda e: e[0].lower())
    return hits[0] if hits else None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="/tmp/tm-data")
    args = parser.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        dvc_text = fetch(DVC_FILE_URL).decode("utf-8", "replace")
        match = re.search(r"md5:\s*([0-9a-f]{32})\.dir", dvc_text)
        if not match:
            return fail("could not find DVC directory hash in transfermarkt-api.dvc")
        entries = parse_listing(fetch_dir_object(match.group(1)))
        print(f"dataset files ({len(entries)}): " + ", ".join(p for p, _ in entries))

        players = pick(entries, lambda p: "player" in p and "valuation" not in p and "appearance" not in p)
        valuations = pick(entries, lambda p: "valuation" in p)
        chosen = []
        for label, entry in (("players", players), ("valuations", valuations)):
            if not entry:
                return fail(f"no {label} file in dataset listing: {[p for p, _ in entries]}")
            relpath, md5 = entry
            dest = out_dir / relpath.replace("/", "__")
            data = fetch_object(md5)
            dest.write_bytes(data)
            chosen.append(f"{label}={relpath} ({len(data)} bytes)")
            print(f"{label}: {relpath} -> {dest} ({len(data)} bytes)")
        print("::warning title=Transfermarkt fetch::" + "; ".join(chosen))
        return 0
    except urllib.error.HTTPError as exc:
        return fail(f"HTTP {exc.code} while fetching dataset: {exc.url}")
    except Exception as exc:  # noqa: BLE001
        tail = "\n".join("".join(traceback.format_exception(exc)).strip().splitlines()[-3:])
        return fail(f"{type(exc).__name__}: {exc} | {tail}")


if __name__ == "__main__":
    raise SystemExit(main())
