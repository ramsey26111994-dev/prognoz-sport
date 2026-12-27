#!/usr/bin/env node
/**
 * Дескриптивный разбор сохранённых главных прогнозов без записи в БД.
 *
 *   node scripts/analyze-prediction-quality.mjs --since=2026-12-01
 *   node scripts/analyze-prediction-quality.mjs --input=extract.json --out=diag/quality.json
 *
 * Для БД нужна ровно одна строка: DATABASE_URL_READONLY, DATABASE_URL,
 * DATABASE_URL_UNPOOLED, POSTGRES_URL или POSTGRES_URL_UNPOOLED. Используется
 * существующий connector db-migrate.mjs и транзакция READ ONLY REPEATABLE READ.
 * Без конфигурации скрипт не обращается к сети и не подставляет snapshots.
 *
 * --input=FILE читает JSON-массив или { rows: [...] } из ранее сделанного extract.
 * --since/--until фильтруют moment прогноза (fixedAt, иначе created_at), не дату матча.
 * --published-only оставляет только строки с published=true.
 * --min-settled=N отмечает группы с N и более исходами (по умолчанию 30).
 * --out=FILE записывает только агрегат; без него отчёт печатается в stdout.
 *
 * ROI здесь — арифметика ставок приложения по текущему сохранённому odds, а не
 * гарантированный ROI.bookmaker. fixedAt отсутствует в старых записях: fallback
 * created_at отмечается отдельно. Out-of-sample validation этим скриптом не делается.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectSource, maskSecrets, safeUrlLine } from "./db-migrate.mjs";

export const CALIBRATION = [
  ["65–70%", 0.65, 0.7],
  ["70–75%", 0.7, 0.75],
  ["75–80%", 0.75, 0.8],
  ["80–85%", 0.8, 0.85],
  ["85%+", 0.85, Infinity],
];
export const ODDS = [
  ["<1.20", -Infinity, 1.2],
  ["1.20–1.30", 1.2, 1.3],
  ["1.30–1.45", 1.3, 1.45],
  ["1.45–1.60", 1.45, 1.6],
  ["1.60–1.80", 1.6, 1.8],
  [">=1.80", 1.8, Infinity],
];

const finished = (row) => row.status === "won" || row.status === "lost";
const won = (rows) => rows.filter((row) => row.status === "won").length;
const round = (value, digits = 1) => (value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits)));
const bool = (value) => value === true || value === "true" || value === 1 || value === "1";
const date = (value) => {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(+value) ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value);
  const parsed = new Date(value);
  return Number.isNaN(+parsed) ? null : parsed;
};
const number = (value) => (value == null || value === "" ? null : Number(value));
const validNumber = (value) => value != null && Number.isFinite(value);
const fixedDate = (value) => {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const timestamp = Number(value);
    return Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp) : null;
  }
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? new Date(value) : null;
  return date(value);
};

/** Wilson score interval, в процентах; не скрывает неопределённость малой выборки. */
export function wilson(wins, n, z = 1.959963984540054) {
  if (!n) return null;
  const p = wins / n;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [round(Math.max(0, center - half) * 100), round(Math.min(1, center + half) * 100)];
}

function parsePick(row) {
  if (typeof row.pick === "string") {
    try {
      return JSON.parse(row.pick);
    } catch {
      return {};
    }
  }
  return row.pick && typeof row.pick === "object" ? row.pick : {};
}

function normalize(row) {
  const pick = parsePick(row);
  return {
    ...row,
    event_key: row.event_key ?? row.eventKey ?? null,
    sport: String(row.sport ?? "unknown"),
    cat: String(row.cat ?? "unknown"),
    market: String(row.market ?? "unknown"),
    status: row.status,
    probability: number(row.probability),
    odds: number(row.odds),
    retro: bool(row.retro),
    published: bool(row.published ?? pick.published),
    lowConf: bool(row.lowConf ?? row.low_conf ?? pick.lowConf),
    commence: date(row.commence),
    createdAt: date(row.created_at ?? row.createdAt),
    // Keep the raw value here: preMatchTime must distinguish an invalid fixedAt
    // from an absent one instead of silently falling back to created_at.
    fixedAt: pick.fixedAt ?? row.fixed_at ?? row.fixedAt ?? null,
    modelVer: pick.modelVer ?? row.model_ver ?? row.modelVer ?? null,
    rulesRev: pick.rulesRev ?? row.rules_rev ?? row.rulesRev ?? null,
  };
}

/**
 * Moment, на который относится сохранённый pick. Если fixedAt уже после старта,
 * created_at не используется как оправдание: текущие probability/odds могли
 * быть пересчитаны после начала. Такие строки исключаются из анализа.
 */
export function preMatchTime(row) {
  const pick = parsePick(row);
  const commence = date(row.commence);
  if (!commence) return { at: null, source: "missing_commence" };
  const fixedValue = row.fixedAt ?? row.fixed_at ?? pick.fixedAt;
  const hasFixedValue = fixedValue != null && fixedValue !== "" && fixedValue !== 0 && fixedValue !== "0";
  if (hasFixedValue) {
    const fixed = fixedDate(fixedValue);
    return fixed && fixed < commence
      ? { at: fixed, source: "pick.fixedAt" }
      : { at: null, source: fixed ? "fixedAt_not_before_commence" : "invalid_fixedAt" };
  }
  const created = date(row.createdAt ?? row.created_at);
  if (created && created < commence) return { at: created, source: "created_at fallback" };
  return { at: null, source: "no_pre_match_timestamp" };
}

function parseBoundary(value, name) {
  if (value == null || value === "") return null;
  // Date-only и timestamp без zone интерпретируем как UTC, а не как локаль сервера.
  let input = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) input += "T00:00:00Z";
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(input)) input += "Z";
  const result = date(input);
  if (!result) throw new Error(`некорректный ${name}: ${value}`);
  return result;
}

/** Первая причина exclusion — детерминированная и понятная при проверке extract. */
export function selectAnalysisRows(input, options = {}) {
  const since = parseBoundary(options.since, "--since");
  const until = parseBoundary(options.until, "--until");
  const publishedOnly = Boolean(options.publishedOnly);
  const exclusions = {
    notSettled: 0,
    retro: 0,
    lowConfidence: 0,
    invalidProbability: 0,
    invalidOdds: 0,
    noPreMatchTime: 0,
    outsideDateRange: 0,
    unpublished: 0,
  };
  const rows = [];
  for (const raw of input) {
    const row = normalize(raw);
    if (!finished(row)) exclusions.notSettled++;
    else if (row.retro) exclusions.retro++;
    else if (row.lowConf) exclusions.lowConfidence++;
    else if (!validNumber(row.probability) || row.probability < 0 || row.probability > 1) exclusions.invalidProbability++;
    else if (!validNumber(row.odds) || row.odds <= 1) exclusions.invalidOdds++;
    else {
      const timing = preMatchTime(row);
      if (!timing.at) exclusions.noPreMatchTime++;
      else if ((since && timing.at < since) || (until && timing.at >= until)) exclusions.outsideDateRange++;
      else if (publishedOnly && !row.published) exclusions.unpublished++;
      else rows.push({ ...row, preMatchAt: timing.at, preMatchSource: timing.source });
    }
  }
  return { rows, exclusions };
}

function group(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!result.has(k)) result.set(k, []);
    result.get(k).push(row);
  }
  return result;
}

const inBucket = (value, spec) => validNumber(value) && value >= spec[1] && value < spec[2];
const calibrationBucket = (row) => CALIBRATION.find((spec) => inBucket(row.probability, spec))?.[0] ?? "outside";
const oddsBucket = (row) => ODDS.find((spec) => inBucket(row.odds, spec))?.[0] ?? "outside";

function summarize(rows, label, minSettled, extra = {}) {
  const wins = won(rows);
  const n = rows.length;
  const roi = n ? rows.reduce((sum, row) => sum + (row.status === "won" ? row.odds - 1 : -1), 0) / n : null;
  return {
    ...extra,
    label,
    n,
    won: wins,
    lost: n - wins,
    accuracyPct: n ? round((wins / n) * 100) : null,
    wilson95Pct: wilson(wins, n),
    meanProbabilityPct: n ? round((rows.reduce((sum, row) => sum + row.probability, 0) / n) * 100) : null,
    internalRoiPct: roi == null ? null : round(roi * 100),
    publishedN: rows.filter((row) => row.published).length,
    enoughData: n >= minSettled,
  };
}

function sortedGroups(rows, key, minSettled, extra = () => ({})) {
  return [...group(rows, key)]
    .map(([label, rs]) => summarize(rs, label, minSettled, extra(rs)))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "ru"));
}

/** Агрегаты не содержат имён команд, лиг, ключей событий и текстов объяснений. */
export function analyze(input, options = {}) {
  const minSettled = options.minSettled ?? 30;
  if (!Number.isInteger(minSettled) || minSettled < 1) throw new Error("minSettled должно быть целым >= 1");
  const selection = selectAnalysisRows(input, options);
  const rows = selection.rows;
  const bySport = sortedGroups(rows, (row) => row.sport, minSettled);
  const byMarket = sortedGroups(rows, (row) => row.market, minSettled);
  const bySportMarket = sortedGroups(
    rows,
    (row) => `${row.sport}|${row.market}`,
    minSettled,
    (rs) => ({ sport: rs[0].sport, market: rs[0].market }),
  );
  const calibration = CALIBRATION.map((spec) =>
    summarize(rows.filter((row) => inBucket(row.probability, spec)), spec[0], minSettled),
  );
  const odds = ODDS.map((spec) => summarize(rows.filter((row) => inBucket(row.odds, spec)), spec[0], minSettled));
  const segments = sortedGroups(
    rows,
    (row) => [row.sport, row.market, oddsBucket(row), calibrationBucket(row)].join("|"),
    minSettled,
    (rs) => ({
      sport: rs[0].sport,
      market: rs[0].market,
      oddsBucket: oddsBucket(rs[0]),
      calibrationBucket: calibrationBucket(rs[0]),
    }),
  );
  const byModelVersion = sortedGroups(
    rows,
    (row) => `${row.modelVer ?? "unknown"}|rules:${row.rulesRev ?? "unknown"}`,
    minSettled,
  );
  const times = rows.map((row) => +row.preMatchAt).sort((a, b) => a - b);
  return {
    totals: summarize(rows, "all eligible settled predictions", minSettled),
    exclusions: selection.exclusions,
    timeCoverage: {
      fixedAt: rows.filter((row) => row.preMatchSource === "pick.fixedAt").length,
      createdAtFallback: rows.filter((row) => row.preMatchSource === "created_at fallback").length,
      firstPredictionAt: times.length ? new Date(times[0]).toISOString() : null,
      lastPredictionAt: times.length ? new Date(times.at(-1)).toISOString() : null,
    },
    bySport,
    byMarket,
    bySportMarket,
    calibration,
    odds,
    segments,
    signals: segments.filter((segment) => segment.enoughData),
    byModelVersion,
    definitions: {
      pool: "settled won/lost, non-retro, non-lowConf, valid stored probability and odds > 1, prediction before match start",
      probability: "stored probability, not a newly fitted calibration",
      oddsAndRoi: "current stored predictions.odds; internal app arithmetic, not opening odds or verified bookmaker ROI",
      dateFilter: "pick.fixedAt, with explicitly counted created_at fallback; not match commence date",
      validation: "descriptive in-sample only; no out-of-sample model validation or causal conclusion",
    },
  };
}

function parseArgs(argv) {
  const args = { input: null, out: null, since: null, until: null, minSettled: 30, publishedOnly: false, help: false };
  for (const arg of argv) {
    if (arg === "--published-only") args.publishedOnly = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else {
      const match = /^--(input|out|since|until|min-settled)=(.*)$/.exec(arg);
      if (!match) throw new Error(`неизвестный аргумент: ${arg}`);
      if (match[1] === "min-settled") args.minSettled = Number(match[2]);
      else args[match[1]] = match[2] || null;
    }
  }
  if (!Number.isInteger(args.minSettled) || args.minSettled < 1) throw new Error("--min-settled должно быть целым >= 1");
  if (args.input && args.out && resolve(args.input) === resolve(args.out)) throw new Error("--out не может перезаписывать --input");
  return args;
}

function connectionFromEnv(env = process.env) {
  const names = ["DATABASE_URL_READONLY", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_URL_UNPOOLED"].filter((name) => env[name]?.trim());
  if (names.length !== 1) {
    throw new Error(`нужна ровно одна строка подключения (${names.join(", ") || "ни одна не задана"}); для extract используйте --input`);
  }
  return { name: names[0], value: env[names[0]].trim() };
}

function inputRows(path) {
  const parsed = JSON.parse(readFileSync(resolve(path), "utf8"));
  const rows = Array.isArray(parsed) ? parsed : parsed?.rows;
  if (!Array.isArray(rows)) throw new Error("--input должен содержать JSON-массив или объект { rows: [...] }");
  return rows;
}

async function readDatabase(connection) {
  const client = await connectSource(connection.value, "prognoz-quality-readonly");
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await client.query(
      `SELECT event_key, sport, cat, commence, created_at, status, retro, market,
              probability::float8, odds::float8, published, pick
         FROM public.predictions
        WHERE status IN ('won', 'lost')
        ORDER BY id`,
    );
    return result.rows;
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

const HELP = `Read-only quality report\n\n  node scripts/analyze-prediction-quality.mjs [options]\n\n  --input=FILE       JSON array or { rows: [...] }; no DB connection needed\n  --out=FILE         write aggregate JSON instead of stdout\n  --since=ISO        prediction-time lower bound (UTC for date-only values)\n  --until=ISO        prediction-time upper bound, exclusive\n  --published-only   only published predictions\n  --min-settled=N    enoughData threshold, default 30\n`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  let rows;
  let source;
  if (args.input) {
    rows = inputRows(args.input);
    source = { type: "json extract", file: resolve(args.input) };
  } else {
    const connection = connectionFromEnv();
    rows = await readDatabase(connection);
    source = { type: "database", connection: safeUrlLine(connection.value), variable: connection.name };
  }
  const report = {
    ...analyze(rows, args),
    source,
    filters: { since: args.since, until: args.until, publishedOnly: args.publishedOnly, minSettled: args.minSettled },
    generatedAt: new Date().toISOString(),
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (args.out) {
    writeFileSync(resolve(args.out), text, "utf8");
    console.log(`Записан только агрегат: ${args.out}`);
  } else process.stdout.write(text);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(maskSecrets(`Анализ не выполнен: ${error?.message ?? String(error)}`));
    process.exitCode = 1;
  });
}
