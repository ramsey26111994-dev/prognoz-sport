/**
 * Builds src/data/transfermarkt-values.json from a Transfermarkt CC0 dataset
 * checkout (players + player valuations), filtered to the football clubs in
 * the src/lib/kits.ts registry (top-5 leagues).
 *
 * Source: https://github.com/dcaribou/transfermarkt-datasets (CC0-1.0),
 * files are fetched from its public DVC/R2 storage by
 * scripts/fetch-transfermarkt-data.py (run monthly by the
 * transfermarkt-values GitHub workflow; can also be run manually):
 *
 *   python3 scripts/fetch-transfermarkt-data.py --out /tmp/tm-data
 *   npx tsx scripts/build-transfermarkt-values.ts --dir /tmp/tm-data
 *
 * Column matching is deliberately tolerant (raw acquirer files and prepared
 * files differ slightly): player_id/id, first_name, last_name,
 * current_club_name/club_name, date, market_value_in_eur/market_value.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { basename, dirname, join } from "node:path";
import { KIT_ENTRIES, normalizeKitName } from "../src/lib/kits";
import type { TmValuePlayer, TmValuesAsset } from "../src/lib/playerValues";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function pickFiles(files: string[], anyInclude: string[], mustExclude: string[]): string[] {
  const candidates = files
    .filter((f) => /\.(csv|json|jsonl|gz)$/i.test(f))
    .filter((f) => {
      const name = basename(f).toLowerCase();
      return anyInclude.some((m) => name.includes(m)) && mustExclude.every((m) => !name.includes(m));
    })
    .sort((a, b) => statSync(b).size - statSync(a).size);
  if (!candidates.length) throw new Error(`no data file matching ${anyInclude.join("|")} (excluding ${mustExclude.join(",")}) in dataset dir`);
  return candidates;
}

type Row = Record<string, string>;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function flattenRecords(records: Record<string, unknown>[]): Row[] {
  const out: Row[] = [];
  const toRow = (o: Record<string, unknown>, extra: Record<string, unknown> = {}): Row =>
    Object.fromEntries(
      Object.entries({ ...extra, ...o })
        .filter(([, v]) => v == null || typeof v !== "object")
        .map(([k, v]) => [k.toLowerCase().trim(), v == null ? "" : String(v)]),
    );
  for (const rec of records) {
    const nested = Object.values(rec).find((v) => Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null);
    if (Array.isArray(nested)) {
      // e.g. market_values.json: {player_id, history: [{date, market_value_in_eur}, ...]}
      for (const item of nested as Record<string, unknown>[]) out.push(toRow(item, rec));
    } else out.push(toRow(rec));
  }
  return out;
}

function readTable(file: string): Row[] {
  const raw = file.endsWith(".gz") ? gunzipSync(readFileSync(file)) : readFileSync(file);
  const text = raw.toString("utf8").replace(/^\uFEFF/, "");
  const first = text.trimStart().charAt(0);
  if (first === "[") return flattenRecords(JSON.parse(text) as Record<string, unknown>[]);
  if (first === "{") {
    const records = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
    return flattenRecords(records);
  }
  const [header, ...data] = parseCsv(text);
  if (!header) return [];
  const cols = header.map((h) => h.toLowerCase().trim());
  return data.map((cells) => Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? ""])));
}

function col(row: Row, names: string[]): string {
  for (const n of names) if (row[n] !== undefined && row[n] !== "") return row[n];
  const keys = Object.keys(row);
  for (const n of names) {
    const hit = keys.find((k) => k.includes(n));
    if (hit && row[hit] !== "") return row[hit];
  }
  return "";
}

function parseValue(raw: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[€$£\s]/g, "");
  const m = cleaned.match(/^([\d.,]+)([km])?$/i);
  if (!m) {
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  const num = Number(m[1].replace(",", "."));
  if (!Number.isFinite(num)) return 0;
  const suffix = (m[2] ?? "").toLowerCase();
  return Math.round(num * (suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1));
}

function dateKey(raw: string): number {
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

function warnSample(label: string, file: string) {
  try {
    const raw = file.endsWith(".gz") ? gunzipSync(readFileSync(file)) : readFileSync(file);
    const text = raw.toString("utf8");
    let rec: unknown;
    try {
      const data = JSON.parse(text) as unknown;
      rec = Array.isArray(data) ? data[0] : (Object.values(data as Record<string, unknown>)[0] ?? data);
    } catch {
      const firstLine = text.split(/\r?\n/).find((l) => l.trim());
      rec = firstLine ? JSON.parse(firstLine) : null;
    }
    const sample = JSON.stringify(rec)?.slice(0, 380) ?? "(none)";
    console.log(`::warning file=scripts/build-transfermarkt-values.ts,line=1,title=TMBuildSchema::${label} sample: ${sample}`);
  } catch (e) {
    console.log(`::warning file=scripts/build-transfermarkt-values.ts,line=1,title=TMBuildSchema::${label} sample failed: ${String(e).slice(0, 200)}`);
  }
}

function warnRow(label: string, rows: Row[]) {
  const first = rows[0];
  const sample = first ? JSON.stringify(first).slice(0, 380) : "(no rows)";
  console.log(`::warning file=scripts/build-transfermarkt-values.ts,line=1,title=TMBuildSchema::${label} flattened rows=${rows.length} first: ${sample}`);
}

const dir = arg("--dir", process.env.TM_DATA_DIR ?? "/tmp/tm-data");
const out = arg("--out", join(process.cwd(), "src/data/transfermarkt-values.json"));
if (!existsSync(dir)) throw new Error(`dataset dir not found: ${dir} (run scripts/fetch-transfermarkt-data.py first)`);

const files = walk(dir);
const playersFiles = pickFiles(files, ["player"], ["valuation", "appearance"]);
const valuationsFiles = pickFiles(files, ["valuation", "market_value"], []);
console.log(`players files: ${playersFiles.join(", ")}\nvaluations files: ${valuationsFiles.join(", ")}`);
warnSample("players", playersFiles[0]);
warnSample("valuations", valuationsFiles[0]);
warnRow("players", readTable(playersFiles[0]));
warnRow("valuations", readTable(valuationsFiles[0]));

const players = new Map<string, { first: string; last: string; club: string }>();
for (const row of playersFiles.flatMap((f) => readTable(f))) {
  const id = col(row, ["player_id", "playerid", "id"]);
  if (!id) continue;
  players.set(id, {
    first: col(row, ["first_name", "firstname", "first name"]),
    last: col(row, ["last_name", "surname", "lastname", "last name"]),
    club: col(row, ["current_club_name", "club_name", "club", "current_club"]),
  });
}

const latest = new Map<string, { v: number; t: number }>();
for (const row of valuationsFiles.flatMap((f) => readTable(f))) {
  const id = col(row, ["player_id", "playerid", "id", "player"]);
  if (!id) continue;
  const v = parseValue(col(row, ["market_value_in_eur", "market_value", "value_eur", "value"]));
  if (!(v > 0)) continue;
  const t = dateKey(col(row, ["date", "datetime", "valuation_date"]));
  const old = latest.get(id);
  if (!old || t >= old.t) latest.set(id, { v, t });
}

// Registered football clubs: any alias (EN/RU) -> club is in scope.
const registered = new Set<string>();
for (const entry of KIT_ENTRIES) {
  if (entry[0] !== "football") continue;
  for (const alias of entry.slice(4)) registered.add(normalizeKitName(alias));
}

const clubs: Record<string, TmValuePlayer[]> = {};
let kept = 0;
for (const [id, p] of players) {
  const val = latest.get(id);
  if (!val || !p.club) continue;
  const clubKey = normalizeKitName(p.club);
  if (!registered.has(clubKey)) continue;
  const full = [p.first, p.last].filter(Boolean).join(" ").trim() || p.last || id;
  (clubs[clubKey] ??= []).push({ n: full, last: p.last || full, v: val.v });
  kept++;
}
for (const key of Object.keys(clubs)) clubs[key].sort((a, b) => b.v - a.v);

const freshest = Math.max(0, ...[...latest.values()].filter((x, i, arr) => arr.indexOf(x) >= 0).map((x) => x.t));
const asset: TmValuesAsset = {
  // Data currency date (latest valuation in the snapshot), not the build date.
  generatedAt: freshest > 0 ? new Date(freshest).toISOString() : new Date().toISOString(),
  source: "dcaribou/transfermarkt-datasets (CC0-1.0), filtered to top-5-league clubs in src/lib/kits.ts",
  clubs: Object.fromEntries(Object.entries(clubs).sort(([a], [b]) => a.localeCompare(b))),
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(asset, null, 1) + "\n");
console.log(
  `::warning file=scripts/build-transfermarkt-values.ts,line=1,title=TMBuildSchema::players parsed=${players.size} valuations latest=${latest.size} kept=${kept}`,
);
console.log(`wrote ${out}: ${Object.keys(asset.clubs).length} clubs, ${kept} players`);
