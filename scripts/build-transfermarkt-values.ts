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
  const scalarsOf = (o: Record<string, unknown>): Row =>
    Object.fromEntries(
      Object.entries(o)
        .filter(([, v]) => v == null || typeof v !== "object")
        .map(([k, v]) => [k.toLowerCase().trim(), v == null ? "" : String(v)]),
    );
  const objectArraysOf = (o: Record<string, unknown>): Record<string, unknown>[][] =>
    Object.values(o).filter(
      (v): v is Record<string, unknown>[] => Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null,
    );
  for (const rec of records) {
    const base: Row = { ...scalarsOf(rec) };
    const nestedArrays: Record<string, unknown>[][] = objectArraysOf(rec);
    // One level of object nesting (e.g. valuations: {player_id, response:{list:[...]}}):
    // nested scalars are exposed prefixed (parent_name, parent_href, ...).
    for (const [key, value] of Object.entries(rec)) {
      if (value != null && typeof value === "object" && !Array.isArray(value)) {
        const sub = value as Record<string, unknown>;
        for (const [sk, sv] of Object.entries(scalarsOf(sub))) base[`${key.toLowerCase()}_${sk}`] = sv;
        nestedArrays.push(...objectArraysOf(sub));
      }
    }
    if (nestedArrays.length) {
      for (const arr of nestedArrays) for (const item of arr) out.push({ ...base, ...scalarsOf(item) });
    } else out.push(base);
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
  if (/^\d{11,}$/.test(raw)) return Number(raw); // epoch milliseconds (TM graph "x")
  const dmy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) return Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])); // dd/mm/yyyy (datum_mw)
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

const dir = arg("--dir", process.env.TM_DATA_DIR ?? "/tmp/tm-data");
const out = arg("--out", join(process.cwd(), "src/data/transfermarkt-values.json"));
if (!existsSync(dir)) throw new Error(`dataset dir not found: ${dir} (run scripts/fetch-transfermarkt-data.py first)`);

const files = walk(dir);
const playersFiles = pickFiles(files, ["player"], ["valuation", "appearance"]);
const valuationsFiles = pickFiles(files, ["valuation", "market_value"], []);
console.log(`players files: ${playersFiles.join(", ")}\nvaluations files: ${valuationsFiles.join(", ")}`);

const players = new Map<string, { first: string; last: string; club: string }>();
const bySeasonAsc = [...playersFiles].sort((a, b) => {
  const y = (f: string) => Number(f.match(/20\d\d/)?.[0] ?? 0);
  return y(a) - y(b);
});
for (const row of bySeasonAsc.flatMap((f) => readTable(f))) {
  const href = col(row, ["href", "url", "link"]);
  const id =
    col(row, ["player_id", "playerid", "id"]) ||
    href.match(/\/spieler\/(\d+)/)?.[1] ||
    href.match(/\/(\d+)$/)?.[1] ||
    "";
  if (!id) continue;
  players.set(id, {
    first: col(row, ["first_name", "firstname", "first name", "name"]),
    last: col(row, ["last_name", "surname", "lastname", "last name"]),
    club: col(row, ["current_club_name", "parent_name", "club_name", "club", "current_club"]),
  });
}

const latest = new Map<string, { v: number; t: number }>();
for (const row of valuationsFiles.flatMap((f) => readTable(f))) {
  const id = col(row, ["player_id", "playerid", "id", "player"]);
  if (!id) continue;
  const v = parseValue(col(row, ["market_value_in_eur", "market_value", "value_eur", "value", "y", "mw"]));
  if (!(v > 0)) continue;
  const t = dateKey(col(row, ["date", "datum_mw", "datetime", "valuation_date", "x"]) || col(row, ["x"]));
  const old = latest.get(id);
  if (!old || t >= old.t) latest.set(id, { v, t });
}

// Registered football clubs: any alias (EN/RU) -> canonical asset key
// (normalised first alias of the kits-registry entry).
const aliasToCanonical = new Map<string, string>();
for (const entry of KIT_ENTRIES) {
  if (entry[0] !== "football") continue;
  const canonical = normalizeKitName(entry[4]);
  for (const alias of entry.slice(4)) aliasToCanonical.set(normalizeKitName(alias), canonical);
}

// Transfermarkt spells many clubs differently from the registry aliases
// ("Arsenal FC", "Bayer 04 Leverkusen", "SSC Napoli", "1. FSV Mainz 05"...).
// Canonicalise by dropping legal-form tokens and known TM name variants.
const TM_CLUB_ALIASES = new Map<string, string>([
  ["bayer 04 leverkusen", "bayer leverkusen"],
  ["olympique marseille", "marseille"],
  ["as monaco", "monaco"],
  ["losc lille", "lille"],
  ["ogc nice", "nice"],
  ["stade rennais", "rennes"],
  ["rc lens", "lens"],
  ["stade brestois", "brest"],
  ["angers sco", "angers"],
  ["aj auxerre", "auxerre"],
  ["le havre ac", "le havre"],
  ["celta de vigo", "celta vigo"],
  ["real betis balompie", "real betis"],
  ["real valladolid", "valladolid"],
  ["atalanta bergamo", "atalanta"],
  ["atalanta bc", "atalanta"],
  ["cagliari calcio", "cagliari"],
  ["udinese calcio", "udinese"],
  ["parma calcio", "parma"],
  ["us sassuolo calcio", "sassuolo"],
  ["sassuolo calcio", "sassuolo"],
  ["1 fsv mainz", "mainz"],
  ["fsv mainz", "mainz"],
  ["1 fc heidenheim", "heidenheim"],
  ["1 fc union berlin", "union berlin"],
  ["tsg hoffenheim", "hoffenheim"],
]);
const CLUB_PREFIX_TOKENS = new Set([
  "fc", "cf", "sc", "ac", "acf", "afc", "rcd", "rc", "ud", "cd", "ca", "us", "ssc", "ss", "as",
  "ogc", "losc", "aj", "vfl", "vfb", "tsg", "sv", "stade", "fsv", "1",
]);
const CLUB_SUFFIX_TOKENS = new Set(["fc", "cf", "sc", "ac", "afc", "cfc", "bc", "calcio", "sco", "ac"]);

function canonicalClubKey(rawName: string): string | null {
  const normalized = normalizeKitName(rawName);
  const direct = aliasToCanonical.get(normalized) ?? TM_CLUB_ALIASES.get(normalized);
  if (direct) return aliasToCanonical.get(direct) ?? direct;
  const tokens = normalized.split(" ").filter((t) => !/^\d+$/.test(t));
  const noNumbers = aliasToCanonical.get(tokens.join(" ")) ?? TM_CLUB_ALIASES.get(tokens.join(" "));
  if (noNumbers) return aliasToCanonical.get(noNumbers) ?? noNumbers;
  while (tokens.length > 1 && CLUB_PREFIX_TOKENS.has(tokens[0])) tokens.shift();
  while (tokens.length > 1 && CLUB_SUFFIX_TOKENS.has(tokens[tokens.length - 1])) tokens.pop();
  const joined = tokens.join(" ");
  const hit = aliasToCanonical.get(joined) ?? TM_CLUB_ALIASES.get(joined);
  if (hit) return aliasToCanonical.get(hit) ?? hit;
  // Клуб вне реестра топ-5: берём его собственное нормализованное имя ключом.
  // Мелкие составы отсекаем ниже по размеру, чтобы снимок не раздувался мусором,
  // а href-отпечатки (/as monaco/startseite/verein/162) и «без клуба» пропускаем.
  if (!joined || joined.includes("/") || joined === "without club") return null;
  return joined;
}

const clubs: Record<string, TmValuePlayer[]> = {};
let kept = 0;
for (const [id, p] of players) {
  const val = latest.get(id);
  if (!val || !p.club) continue;
  const clubKey = canonicalClubKey(p.club);
  if (!clubKey) continue;
  const full = [p.first, p.last].filter(Boolean).join(" ").trim() || p.last || id;
  (clubs[clubKey] ??= []).push({ n: full, last: p.last || full, v: val.v });
  kept++;
}
const registryKeys = new Set(aliasToCanonical.values());
for (const key of Object.keys(clubs)) {
  if (!registryKeys.has(key) && clubs[key].length < 12) delete clubs[key];
}
for (const key of Object.keys(clubs)) clubs[key].sort((a, b) => b.v - a.v);

const freshest = Math.max(0, ...[...latest.values()].filter((x, i, arr) => arr.indexOf(x) >= 0).map((x) => x.t));
const asset: TmValuesAsset = {
  // Data currency date (latest valuation in the snapshot), not the build date.
  generatedAt: freshest > 0 ? new Date(freshest).toISOString() : new Date().toISOString(),
  source: "dcaribou/transfermarkt-datasets (CC0-1.0), top-5-league registry clubs plus every other club with a full valued squad (>=12 players)",
  clubs: Object.fromEntries(Object.entries(clubs).sort(([a], [b]) => a.localeCompare(b))),
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(asset, null, 1) + "\n");
console.log(
  `::warning file=scripts/build-transfermarkt-values.ts,line=1,title=TMBuildSchema::players parsed=${players.size} valuations latest=${latest.size} kept=${kept}`,
);
console.log(`wrote ${out}: ${Object.keys(asset.clubs).length} clubs, ${kept} players`);
