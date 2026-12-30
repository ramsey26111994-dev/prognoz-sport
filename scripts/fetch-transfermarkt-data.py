#!/usr/bin/env python3
"""Download player + valuation files of the CC0 Transfermarkt dataset.

The dataset (https://github.com/dcaribou/transfermarkt-datasets) keeps its
data in Cloudflare R2 behind DVC pointer files. This fetcher resolves both
public pointers over plain HTTPS (no credentials):

- data/raw/transfermarkt-scraper.dvc — player/club profiles scraped from
  Transfermarkt (files with "player" in the path);
- data/raw/transfermarkt-api.dvc — per-season market_values.json dumps from
  the Transfermarkt API (latest seasons used for valuation history).

    python3 scripts/fetch-transfermarkt-data.py --out /tmp/tm-data
    npx tsx scripts/build-transfermarkt-values.ts --dir /tmp/tm-data

Failures are reported as workflow ::error:: annotations and, in CI, as an
issue with the log tail (see transfermarkt-values.yml) so the reason is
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

REPO_RAW = "https://raw.githubusercontent.com/dcaribou/transfermarkt-datasets/master"
# Public HTTP remote from the dataset repo's .dvc/config.
R2_BASES = [
    "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/dvc",
    "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev",
]


def fail(message: str) -> int:
    one_line = " | ".join(part.strip() for part in message.splitlines() if part.strip())[:900]
    print(f"::error file=scripts/fetch-transfermarkt-data.py,line=1,title=TransfermarktFetch::{one_line}", flush=True)
    return 1


def fetch(url: str, attempts: int = 3) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "prognoz-sport-values-refresh"})
            with urllib.request.urlopen(req, timeout=300) as resp:  # noqa: S310 - fixed public URLs above
                return resp.read()
        except Exception as exc:  # noqa: BLE001 - reported to caller
            last_exc = exc
            if attempt + 1 < attempts:
                time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed after {attempts} attempts: {last_exc}") from last_exc


def object_url(md5: str, base: str) -> str:
    return f"{base}/files/md5/{md5[:2]}/{md5[2:]}"


def fetch_object(md5: str, suffix: str = "") -> bytes:
    errors = []
    for base in R2_BASES:
        try:
            return fetch(object_url(md5, base) + suffix, attempts=2)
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


def resolve_pointer(dvc_path: str) -> list[tuple[str, str]]:
    """Entries of a DVC directory pointer (e.g. data/raw/transfermarkt-api.dvc)."""
    dvc_text = fetch(f"{REPO_RAW}/{dvc_path}").decode("utf-8", "replace")
    match = re.search(r"md5:\s*([0-9a-f]{32})\.dir", dvc_text)
    if not match:
        raise RuntimeError(f"could not find DVC directory hash in {dvc_path}")
    return parse_listing(fetch_object(match.group(1), suffix=".dir"))


def download(out_dir: Path, relpath: str, md5: str, prefix: str) -> str:
    dest = out_dir / f"{prefix}__{relpath.replace('/', '__')}"
    data = fetch_object(md5)
    dest.write_bytes(data)
    return f"{relpath} ({len(data)} bytes)"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="/tmp/tm-data")
    args = parser.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        downloaded: list[str] = []

        # Player profiles live in the scraper pointer.
        try:
            scraper_entries = resolve_pointer("data/raw/transfermarkt-scraper.dvc")
        except Exception as exc:  # noqa: BLE001
            print(f"warning: scraper pointer unavailable: {exc}", flush=True)
            scraper_entries = []
        print(f"scraper files ({len(scraper_entries)}): " + ", ".join(p for p, _ in scraper_entries), flush=True)
        player_files = sorted(
            [
                (p, m) for p, m in scraper_entries
                if "player" in p.lower() and "valuation" not in p.lower() and "appearance" not in p.lower()
            ],
            key=lambda e: e[0].lower(),
            reverse=True,
        )[:2]  # latest two seasons carry current squads; older dumps only repeat profiles
        for relpath, md5 in player_files:
            downloaded.append("players: " + download(out_dir, relpath, md5, "players"))

        # Valuation history lives in the API pointer as per-season dumps.
        api_entries = resolve_pointer("data/raw/transfermarkt-api.dvc")
        print(f"api files ({len(api_entries)}): " + ", ".join(p for p, _ in api_entries), flush=True)
        valuation_files = sorted(
            [(p, m) for p, m in api_entries if "valuation" in p.lower() or "market_value" in p.lower()],
            key=lambda e: e[0].lower(),
            reverse=True,
        )[:2]  # latest two seasons_files carry full current histories
        for relpath, md5 in valuation_files:
            downloaded.append("valuations: " + download(out_dir, relpath, md5, "valuations"))

        if not player_files:
            return fail(f"no player profile files in scraper listing: {[p for p, _ in scraper_entries]}")
        if not valuation_files:
            return fail(f"no market value files in api listing: {[p for p, _ in api_entries]}")
        print("::warning file=scripts/fetch-transfermarkt-data.py,line=1,title=TransfermarktFetch::" + "; ".join(downloaded)[:900], flush=True)
        return 0
    except urllib.error.HTTPError as exc:
        return fail(f"HTTP {exc.code} while fetching dataset: {exc.url}")
    except Exception as exc:  # noqa: BLE001
        tail = "\n".join("".join(traceback.format_exception(exc)).strip().splitlines()[-3:])
        return fail(f"{type(exc).__name__}: {exc} | {tail}")


if __name__ == "__main__":
    raise SystemExit(main())
