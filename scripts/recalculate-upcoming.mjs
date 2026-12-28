#!/usr/bin/env node
/**
 * Scoped upcoming-pre recalculation.
 *
 * diff:  REPEATABLE READ READ ONLY; writes only a local sanitized report.
 * apply: requires the exact semantic diff hash from a previous diff run,
 *        an explicit confirmation and the target MSK day. It locks the few
 *        tables involved, updates pending predictions only, and rolls back on
 *        any scope/audit mismatch. It never runs boot(), cron, settlement,
 *        express generation, or bank code.
 *
 * Run through tsx because the existing model is TypeScript:
 *   npx tsx scripts/recalculate-upcoming.mjs
 *
 * Environment:
 *   DATABASE_URL (Aiven only), RECALC_MODE=diff|apply,
 *   RECALC_CONFIRM=readonly-diff|scoped-apply-upcoming-pre,
 *   RECALC_TARGET_DAY=YYYY-MM-DD, RECALC_EXPECTED_SHA256=...,
 *   RECALC_NOW=optional ISO timestamp, RECALC_OUT=output JSON path.
 *   RECALC_RECS_ONLY=true — обновляет только pick.recs pending-строк целевого
 *   МСК-дня; главный прогноз и технические поля predictions не изменяются.
 *   В этом режиме разрешены текущий и завтрашний МСК-день, все существующие
 *   карточки экспрессов защищены.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mskDay, selectUpcomingRecalculation } from "./plan-upcoming-recalculation.mjs";
import { connectSource, maskSecrets, parseUrl } from "./db-migrate.mjs";

const DEFAULT_TARGET_DAY = "2026-12-27";
const APPLY_CONFIRM = "scoped-apply-upcoming-pre";
const DIFF_CONFIRM = "readonly-diff";
const VOLATILE_PICK_FIELDS = new Set(["fixedAt", "why", "verdict", "factorDetails", "superseded"]);

const asDate = (value) => {
  if (value == null || value === "") return null;
  const result = value instanceof Date ? value : new Date(value);
  return Number.isNaN(+result) ? null : result;
};
const asNumber = (value) => {
  if (value == null || value === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};
const asBool = (value) => value === true || value === "true" || value === 1 || value === "1";
const keyOf = (row) => String(row?.event_key ?? row?.eventKey ?? row?.key ?? "");
const parseObject = (value) => {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" ? value : {};
};
const parsePick = (value) => parseObject(value);

/** Stable JSON representation for semantic diff hashes. */
export function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (value == null) return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  const result = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) result[key] = canonical(value[key]);
  }
  return result;
}

/** Numeric comparison tolerance for JSONB/model floating-point noise. */
export function canonicalSemantic(value) {
  if (value instanceof Date) return value.toISOString();
  if (value == null) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Math.abs(value) < 1_000_000 ? Number(value.toFixed(6)) : Number(value.toPrecision(10));
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalSemantic(item));
  const result = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) result[key] = canonicalSemantic(value[key]);
  }
  return result;
}

/** Fields which affect the forecast, excluding explanation timestamps/text. */
export function stablePick(pick) {
  const copy = { ...parsePick(pick) };
  for (const field of VOLATILE_PICK_FIELDS) delete copy[field];
  return canonicalSemantic(copy);
}

function sha256(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function technicalRecs(recs) {
  if (!Array.isArray(recs)) return [];
  return recs.map((rec) => ({
    market: rec?.market ?? null,
    sel: rec?.sel ?? null,
    line: rec?.line ?? null,
    unit: rec?.unit ?? null,
    p: asNumber(rec?.p),
    pRaw: asNumber(rec?.pRaw),
    pStat: asNumber(rec?.pStat),
    noVigP: asNumber(rec?.noVigP),
    odds: asNumber(rec?.odds),
    safe: asBool(rec?.safe),
  }));
}

function technicalPick(pick) {
  const p = parsePick(pick);
  return {
    market: p.market ?? null,
    sel: p.sel ?? null,
    line: p.line ?? null,
    unit: p.unit ?? null,
    p: asNumber(p.p),
    pStat: asNumber(p.pStat),
    noVigP: asNumber(p.noVigP),
    odds: asNumber(p.odds),
    published: asBool(p.published),
    modelVer: p.modelVer ?? null,
    rulesRev: p.rulesRev ?? null,
    edge: asNumber(p.edge),
    ev: asNumber(p.ev),
    // Labels and explanations can contain team names; the public artifact
    // deliberately contains only technical recommendation fields.
    recs: technicalRecs(p.recs),
  };
}

function validRecs(recs) {
  return Array.isArray(recs) && recs.every((rec) => {
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) return false;
    if (typeof rec.market !== "string" || typeof rec.sel !== "string") return false;
    const probability = asNumber(rec.p);
    const rawProbability = rec.pRaw == null ? null : asNumber(rec.pRaw);
    const odds = asNumber(rec.odds);
    return probability != null && probability >= 0 && probability <= 1 &&
      (rec.pRaw == null || (rawProbability != null && rawProbability >= 0 && rawProbability <= 1)) &&
      (odds == null || odds > 1);
  });
}

function technicalRow(row) {
  return {
    market: row.market ?? null,
    probability: asNumber(row.probability),
    odds: asNumber(row.odds),
    closeOdds: asNumber(row.close_odds ?? row.closeOdds),
    published: asBool(row.published),
  };
}

function sameIdentity(a, b) {
  return a.market === b.market && a.sel === b.sel && (a.line ?? null) === (b.line ?? null) && (a.unit ?? null) === (b.unit ?? null);
}

function normalizePrediction(row) {
  return {
    ...row,
    event_key: keyOf(row),
    commence: asDate(row.commence) ?? row.commence,
    probability: asNumber(row.probability),
    odds: asNumber(row.odds),
    close_odds: asNumber(row.close_odds ?? row.closeOdds),
    published: asBool(row.published),
    retro: asBool(row.retro),
    pick: parsePick(row.pick),
  };
}

function normalizeEvent(row) {
  const payload = parseObject(row.payload);
  const commence = asDate(row.commence);
  return {
    ...payload,
    key: String(row.key),
    state: payload.state ?? null,
    ts: asNumber(payload.ts ?? commence),
  };
}

function normalizeEnrich(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    ...raw,
    at: asNumber(raw.at) ?? 0,
    home: Array.isArray(raw.home) ? raw.home : [],
    away: Array.isArray(raw.away) ? raw.away : [],
    h2h: Array.isArray(raw.h2h) ? raw.h2h : [],
    odds: raw.odds && typeof raw.odds === "object" ? raw.odds : null,
    injuries: raw.injuries && typeof raw.injuries === "object" ? raw.injuries : null,
  };
}

function normalizeExpress(row) {
  const payload = parseObject(row.payload);
  if (!Array.isArray(payload.legs)) throw new Error(`express ${row.id} does not contain a legs array; failing closed`);
  return {
    id: String(row.id),
    day: asNumber(row.day),
    legs: payload.legs.map((leg) => (typeof leg === "string" ? leg : leg?.key)).filter((key) => typeof key === "string" && key),
  };
}

export function validateTargetDay(now, targetDay, { allowTomorrow = false } = {}) {
  const date = asDate(now);
  const target = asDate(`${targetDay}T12:00:00Z`);
  if (!date || !target || !/^\d{4}-\d{2}-\d{2}$/.test(targetDay)) throw new Error("invalid target day or now");
  const current = mskDay(date);
  const requested = mskDay(target);
  if (requested !== current && !(allowTomorrow && requested === current + 1)) {
    throw new Error(`target day ${targetDay} does not match the current MSK day`);
  }
  return date;
}

/**
 * Builds a semantic old -> new diff without writing anything. predictFn and
 * eventAllowed are injectable so the scope rules can be tested without a DB.
 */
export function buildRecalculationDiff({
  input,
  enrichByKey = new Map(),
  model,
  now = Date.now(),
  targetDay = DEFAULT_TARGET_DAY,
  predictFn,
  eventAllowed = () => true,
  recsOnly = false,
}) {
  if (typeof predictFn !== "function") throw new Error("predictFn is required");
  const nowDate = validateTargetDay(now, targetDay, { allowTomorrow: recsOnly });
  const plan = selectUpcomingRecalculation(input, {
    now: nowDate,
    targetDay: recsOnly ? targetDay : null,
    protectAllExpresses: recsOnly,
  });
  const currentDay = mskDay(nowDate);
  const todayCards = new Set(
    (input.expresses ?? [])
      .filter((item) => (recsOnly || asNumber(item.day) === currentDay) && item.id != null)
      .map((item) => String(item.id)),
  );
  const protectedKeys = new Set([...plan.protectedExpressKeys, ...todayCards]);
  const predictionByKey = new Map((input.predictions ?? []).map((row) => [keyOf(row), row]));
  const eventByKey = new Map((input.events ?? []).map((row) => [String(row.key ?? row.event_key), row]));
  const changes = [];
  const skipped = [];
  const unchanged = [];

  for (const candidate of plan.candidates) {
    const key = candidate.eventKey;
    const row = predictionByKey.get(key);
    const event = eventByKey.get(key);
    if (!row || !event) {
      skipped.push({ key, reason: "missing_row_or_event" });
      continue;
    }
    if (protectedKeys.has(key)) {
      skipped.push({ key, reason: "protected_express_card" });
      continue;
    }
    const oldPick = parsePick(row.pick);
    if (typeof oldPick.why === "string" && oldPick.why.startsWith("Главный прогноз назначен вручную")) {
      skipped.push({ key, reason: "manual_prediction" });
      continue;
    }
    const eventTs = asNumber(event.ts);
    const commence = asDate(row.commence);
    if (!eventTs || !commence || eventTs !== +commence) {
      skipped.push({ key, reason: "event_time_mismatch" });
      continue;
    }
    if (!eventAllowed(event)) {
      skipped.push({ key, reason: "event_limit" });
      continue;
    }
    const enrich = enrichByKey.get(key);
    if (!enrich) {
      skipped.push({ key, reason: "missing_enrich" });
      continue;
    }
    let predicted;
    try {
      predicted = predictFn(event, enrich, model, nowDate.getTime());
    } catch {
      skipped.push({ key, reason: "predict_error" });
      continue;
    }
    if (!predicted) {
      skipped.push({ key, reason: "no_prediction" });
      continue;
    }
    if (recsOnly && (predicted.uncertain || oldPick.uncertain)) {
      skipped.push({ key, reason: "uncertain_prediction" });
      continue;
    }
    if (recsOnly && !validRecs(predicted.recs)) {
      skipped.push({ key, reason: "invalid_recs" });
      continue;
    }
    if (recsOnly && (!row.pick || typeof row.pick !== "object" || Array.isArray(row.pick))) {
      skipped.push({ key, reason: "invalid_existing_pick" });
      continue;
    }
    const probability = asNumber(predicted.p);
    const odds = asNumber(predicted.odds);
    if (!probability || probability < 0 || probability > 1 || (odds != null && odds <= 1) || typeof predicted.market !== "string") {
      skipped.push({ key, reason: "invalid_prediction" });
      continue;
    }

    // recsOnly — отдельный scoped режим: predict используется только как
    // источник новых внутренних рекомендаций. Все поля главного прогноза и
    // технические поля строки остаются именно старыми.
    const nextPick = recsOnly
      ? { ...oldPick, recs: predicted.recs }
      : { ...predicted };
    if (!recsOnly) {
      if (oldPick.openOdds && !nextPick.openOdds) nextPick.openOdds = oldPick.openOdds;
      if (!nextPick.openOdds && nextPick.odds) nextPick.openOdds = nextPick.odds;
      const same = sameIdentity(oldPick, nextPick);
      nextPick.firstOdds = (same ? oldPick.firstOdds ?? row.odds : null) ?? nextPick.odds;
      nextPick.newsSig = enrich.impact?.sig ?? oldPick.newsSig;
      if (oldPick.superseded) nextPick.superseded = oldPick.superseded;
    }
    // predictions.probability/odds/close_odds are PostgreSQL real (float4).
    // Compare and write the same precision so a float64 -> float4 round trip
    // is not mistaken for a model change.
    const dbProbability = Math.fround(probability);
    const dbOdds = odds == null ? null : Math.fround(odds);
    const nextRow = recsOnly
      ? { ...row, pick: nextPick }
      : {
          ...row,
          market: nextPick.market,
          probability: dbProbability,
          odds: dbOdds,
          close_odds: dbOdds,
          published: asBool(nextPick.published),
          pick: nextPick,
        };
    const beforeHash = canonicalSemantic({
      market: row.market,
      probability: asNumber(row.probability),
      odds: asNumber(row.odds),
      closeOdds: asNumber(row.close_odds),
      published: asBool(row.published),
      pick: stablePick(oldPick),
    });
    const afterHash = canonicalSemantic({
      market: nextRow.market,
      probability: nextRow.probability,
      odds: nextRow.odds,
      closeOdds: nextRow.close_odds,
      published: nextRow.published,
      pick: stablePick(nextPick),
    });
    if (JSON.stringify(canonical(beforeHash)) === JSON.stringify(canonical(afterHash))) {
      unchanged.push(key);
      continue;
    }
    changes.push({
      key,
      before: { ...technicalRow(row), pick: technicalPick(oldPick) },
      after: { ...technicalRow(nextRow), pick: technicalPick(nextPick) },
      internal: { nextRow, hash: { before: beforeHash, after: afterHash } },
    });
  }

  const diffSha256 = sha256({
    targetDay,
    mode: recsOnly ? "recs" : "full",
    candidates: plan.candidates.map((candidate) => candidate.eventKey).sort(),
    changes: [...changes]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((change) => ({ key: change.key, hash: change.internal.hash })),
  });
  return {
    plan,
    changes,
    skipped,
    unchanged,
    protectedExpressCardIds: [...todayCards].sort(),
    protectedKeys: [...protectedKeys].sort(),
    diffSha256,
    now: nowDate,
    targetDay,
    recsOnly,
  };
}

export function publicDiffReport(result, { mode = "diff", applied = 0, audit = null } = {}) {
  const skippedByReason = {};
  for (const item of result.skipped) skippedByReason[item.reason] = (skippedByReason[item.reason] ?? 0) + 1;
  return {
    mode,
    dryRun: mode === "diff",
    recsOnly: result.recsOnly === true,
    targetDay: result.targetDay,
    now: result.now.toISOString(),
    generatedAt: new Date().toISOString(),
    scope: result.plan.scope,
    candidates: result.plan.candidates.length,
    changes: result.changes.map(({ key, before, after }) => ({ key, before, after })),
    changeCount: result.changes.length,
    unchanged: result.unchanged.length,
    skipped: result.skipped,
    skippedByReason,
    exclusions: result.plan.exclusions,
    protectedExpressKeys: result.plan.protectedExpressKeys,
    protectedExpressCardIds: result.protectedExpressCardIds,
    todayExpressKeys: result.plan.todayExpressKeys,
    unscopedExpressKeys: result.plan.unscopedExpressKeys,
    diffSha256: result.diffSha256,
    applied,
    audit,
  };
}

export function diffSummary(report) {
  const recIdentity = (rec) => JSON.stringify([rec.market, rec.sel, rec.line ?? null, rec.unit ?? null]);
  const recCount = (row) => row?.pick?.recs?.length ?? 0;
  let recsAdded = 0;
  let recsRemoved = 0;
  for (const change of report.changes) {
    const before = new Set((change.before?.pick?.recs ?? []).map(recIdentity));
    const after = new Set((change.after?.pick?.recs ?? []).map(recIdentity));
    recsAdded += [...after].filter((key) => !before.has(key)).length;
    recsRemoved += [...before].filter((key) => !after.has(key)).length;
  }
  return {
    mode: report.mode,
    recsOnly: report.recsOnly,
    targetDay: report.targetDay,
    now: report.now,
    candidates: report.candidates,
    changes: report.changeCount,
    unchanged: report.unchanged,
    applied: report.applied,
    skippedByReason: report.skippedByReason,
    diffSha256: report.diffSha256,
    changeKeys: report.changes.map((change) => change.key),
    recsAdded,
    recsRemoved,
    highConfidenceRecsAfterInChanges: report.changes.reduce((sum, change) =>
      sum + (change.after?.pick?.recs ?? []).filter((rec) => rec.p >= 0.8 && rec.odds != null && rec.odds >= 1.2).length, 0),
    sample: report.changes.slice(0, 3).map(({ key, before, after }) => ({
      key,
      recsBefore: recCount(before),
      recsAfter: recCount(after),
    })),
  };
}

function compactChange({ key, before, after }) {
  const compact = (row) => ({
    market: row.market,
    sel: row.pick.sel,
    line: row.pick.line,
    p: row.pick.p,
    pStat: row.pick.pStat,
    noVigP: row.pick.noVigP,
    odds: row.pick.odds,
    published: row.published,
    recs: {
      count: row.pick.recs?.length ?? 0,
      // Full sanitized recommendations are in the artifact. Keep workflow
      // annotations small even when a model returns many high-confidence recs.
      sample: (row.pick.recs ?? []).slice(0, 2),
    },
  });
  return { key, before: compact(before), after: compact(after) };
}

async function loadInput(client) {
  const predictions = await client.query(`
    SELECT event_key, status, retro, commence, created_at, market,
           probability::float8 AS probability, odds::float8 AS odds,
           close_odds::float8 AS close_odds, published, pick
      FROM public.predictions
     WHERE status = 'pending'
     ORDER BY event_key
  `);
  const keys = predictions.rows.map((row) => row.event_key);
  const events = keys.length
    ? await client.query(
        `SELECT key, payload, enrich, commence
           FROM public.events_cache
          WHERE key = ANY($1::text[])`,
        [keys],
      )
    : { rows: [] };
  const expresses = await client.query(`SELECT id, day, payload FROM public.expresses ORDER BY id`);
  const modelResult = await client.query(`SELECT value FROM public.meta WHERE key = 'model_v6'`);
  const savedModel = modelResult.rows[0]?.value;
  if (!savedModel || typeof savedModel !== "object" || !savedModel.thr) throw new Error("model_v6 is missing or invalid; failing closed");
  const enrichByKey = new Map();
  for (const row of events.rows) {
    const enrich = normalizeEnrich(row.enrich);
    if (enrich) enrichByKey.set(String(row.key), enrich);
  }
  return {
    input: {
      predictions: predictions.rows.map(normalizePrediction),
      events: events.rows.map(normalizeEvent),
      expresses: expresses.rows.map(normalizeExpress),
    },
    enrichByKey,
    savedModel,
  };
}

async function audit(client) {
  const statuses = await client.query(`SELECT status, count(*)::int AS n FROM public.predictions GROUP BY status ORDER BY status`);
  const expresses = await client.query(`SELECT count(*)::int AS n, max(updated_at) AS max_updated_at FROM public.expresses`);
  const adjustments = await client.query(`SELECT count(*)::int AS n FROM public.adjustments`);
  return {
    statuses: statuses.rows,
    expresses: { n: expresses.rows[0]?.n ?? 0, maxUpdatedAt: expresses.rows[0]?.max_updated_at ?? null },
    adjustments: adjustments.rows[0]?.n ?? 0,
  };
}

function assertAuditUnchanged(before, after) {
  if (JSON.stringify(canonical(before.statuses)) !== JSON.stringify(canonical(after.statuses))) {
    throw new Error("prediction status counts changed; rolling back");
  }
  if (JSON.stringify(canonical(before.expresses)) !== JSON.stringify(canonical(after.expresses))) {
    throw new Error("express metadata changed; rolling back");
  }
  if (before.adjustments !== after.adjustments) throw new Error("adjustments changed; rolling back");
}

async function applyChanges(client, changes, currentDay, protectedKeys, now, recsOnly = false) {
  for (const change of changes) {
    const next = change.internal.nextRow;
    if (recsOnly) {
      // jsonb_set changes only the recs member. Unlike assigning the whole
      // pick, this makes it impossible for the apply path to rewrite the main
      // forecast or its technical metadata, even if the diff builder changes.
      const dayStart = new Date(currentDay * 86_400_000 - 3 * 3_600_000).toISOString();
      const dayEnd = new Date((currentDay + 1) * 86_400_000 - 3 * 3_600_000).toISOString();
      const result = await client.query(
        `UPDATE public.predictions AS p
            SET pick = jsonb_set(p.pick, '{recs}', $2::jsonb, true)
          WHERE p.event_key = $1
            AND p.status = 'pending'
            AND p.retro = false
            AND p.commence >= $3::timestamptz
            AND p.commence < $4::timestamptz
            AND p.commence > $5::timestamptz
            AND p.commence > now()
            AND jsonb_typeof(p.pick) = 'object'
            AND EXISTS (
              SELECT 1 FROM public.events_cache AS ec
               WHERE ec.key = p.event_key AND ec.payload->>'state' = 'pre'
            )
            AND NOT (p.event_key = ANY($6::text[]))
            AND NOT EXISTS (
              SELECT 1 FROM public.expresses AS x
               WHERE x.id = p.event_key OR EXISTS (
                 SELECT 1
                 FROM jsonb_array_elements(COALESCE(x.payload->'legs', '[]'::jsonb)) AS leg
                WHERE leg->>'key' = p.event_key
               )
            )
          RETURNING p.event_key`,
        [change.key, JSON.stringify(next.pick.recs ?? []), dayStart, dayEnd, now.toISOString(), protectedKeys],
      );
      if (result.rowCount !== 1) throw new Error(`scope guard rejected ${change.key}; rolling back`);
      continue;
    }
    const result = await client.query(
      `UPDATE public.predictions AS p
          SET pick = $2::jsonb,
              market = $3,
              probability = $4::float8,
              odds = $5::float8,
              close_odds = $6::float8,
              published = $7
        WHERE p.event_key = $1
          AND p.status = 'pending'
          AND p.retro = false
          AND p.commence > $10::timestamptz
          AND p.commence > now()
          AND EXISTS (
            SELECT 1 FROM public.events_cache AS ec
             WHERE ec.key = p.event_key AND ec.payload->>'state' = 'pre'
          )
          AND NOT (p.event_key = ANY($9::text[]))
          AND NOT EXISTS (
            SELECT 1 FROM public.expresses AS x
             WHERE x.day = $8
               AND (
                 x.id = p.event_key OR EXISTS (
                   SELECT 1
                     FROM jsonb_array_elements(COALESCE(x.payload->'legs', '[]'::jsonb)) AS leg
                    WHERE leg->>'key' = p.event_key
                 )
               )
          )
        RETURNING p.event_key`,
      [
        change.key,
        JSON.stringify(next.pick),
        next.market,
        next.probability,
        next.odds,
        next.close_odds,
        next.published,
        currentDay,
        protectedKeys,
        now.toISOString(),
      ],
    );
    if (result.rowCount !== 1) throw new Error(`scope guard rejected ${change.key}; rolling back`);
  }
}

function parseArgs(argv) {
  const args = { mode: "diff", targetDay: DEFAULT_TARGET_DAY, now: null, expected: null, out: "readonly/recalculation.json" };
  for (const arg of argv) {
    const match = /^--(mode|target-day|now|expected-sha256|out)=(.*)$/.exec(arg);
    if (!match) throw new Error(`unknown argument: ${arg}`);
    if (match[1] === "mode") args.mode = match[2];
    else if (match[1] === "target-day") args.targetDay = match[2];
    else if (match[1] === "now") args.now = match[2];
    else if (match[1] === "expected-sha256") args.expected = match[2];
    else args.out = match[2];
  }
  if (!["diff", "apply"].includes(args.mode)) throw new Error("mode must be diff or apply");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = process.env.RECALC_MODE || args.mode;
  if (!["diff", "apply"].includes(mode)) throw new Error("RECALC_MODE must be diff or apply");
  const targetDay = process.env.RECALC_TARGET_DAY || args.targetDay;
  const recsOnly = process.env.RECALC_RECS_ONLY === "true";
  // The workflow always supplies this variable. Do not let an accidental
  // recs_only=false turn its apply into a main-forecast recalculation.
  if (mode === "apply" && process.env.RECALC_RECS_ONLY != null && !recsOnly) {
    throw new Error("scoped workflow apply requires RECALC_RECS_ONLY=true");
  }
  const now = validateTargetDay(process.env.RECALC_NOW || args.now || new Date(), targetDay, { allowTomorrow: recsOnly });
  const confirmation = process.env.RECALC_CONFIRM;
  const expected = process.env.RECALC_EXPECTED_SHA256 || args.expected;
  const out = process.env.RECALC_OUT || args.out;
  if (mode === "apply" && confirmation !== APPLY_CONFIRM) throw new Error("apply confirmation does not match");
  if (mode === "diff" && confirmation !== DIFF_CONFIRM) throw new Error("diff confirmation does not match");
  if (mode === "apply" && !/^[a-f0-9]{64}$/.test(expected ?? "")) throw new Error("apply requires the diff SHA-256");
  const raw = process.env.DATABASE_URL;
  if (!raw?.trim()) throw new Error("DATABASE_URL is required (Aiven only)");
  if (!/(^|\.)aivencloud\.com$/i.test(parseUrl(raw).host)) throw new Error("DATABASE_URL must point to Aiven");

  // Loaded only in the tsx runtime; pure scope tests inject a fake predictFn.
  const { predict, freshModel } = await import("../src/lib/model.ts");
  const { isJapaneseBLeague } = await import("../src/lib/leagueRules.ts");
  const client = await connectSource(raw, mode === "apply" ? "prognoz-scoped-recalc-apply" : "prognoz-scoped-recalc-diff");
  let transactionOpen = false;
  try {
    if (mode === "apply") {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      transactionOpen = true;
      // Block concurrent writes to every table whose contents are used for the
      // scope or audit. Reads remain allowed; no bank/settlement code is run.
      await client.query("LOCK TABLE public.predictions, public.events_cache, public.expresses, public.meta, public.adjustments IN SHARE ROW EXCLUSIVE MODE");
    } else {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      transactionOpen = true;
    }
    const beforeAudit = mode === "apply" ? await audit(client) : null;
    const { input, enrichByKey, savedModel } = await loadInput(client);
    const baseModel = freshModel();
    const model = {
      ...baseModel,
      ...savedModel,
      learned: { ...baseModel.learned, ...(savedModel.learned ?? {}) },
    };
    const result = buildRecalculationDiff({
      input,
      enrichByKey,
      model,
      now,
      targetDay,
      predictFn: predict,
      // Be conservative: do not alter Japanese B.League rows without running
      // the application's own limitUpcomingBLeague queue.
      eventAllowed: (event) => !isJapaneseBLeague(event),
      recsOnly,
    });
    if (mode === "apply" && result.diffSha256 !== expected) {
      throw new Error(`semantic diff hash mismatch (expected ${expected}, got ${result.diffSha256}); rolling back`);
    }
    if (mode === "apply" && result.changes.length) {
      await applyChanges(client, result.changes, recsOnly ? mskDay(`${targetDay}T12:00:00Z`) : mskDay(now), result.protectedKeys, now, recsOnly);
    }
    let afterAudit = null;
    if (mode === "apply") {
      afterAudit = await audit(client);
      assertAuditUnchanged(beforeAudit, afterAudit);
      await client.query("COMMIT");
      transactionOpen = false;
    } else {
      await client.query("ROLLBACK");
      transactionOpen = false;
    }
    const report = publicDiffReport(result, { mode, applied: mode === "apply" ? result.changes.length : 0, audit: afterAudit });
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    const summary = diffSummary(report);
    const annotation = Buffer.from(JSON.stringify(summary), "utf8").toString("base64");
    console.log(`::notice title=Scoped recalculation summary::${annotation}`);
    // Compact, sanitized changes make review possible without downloading the
    // artifact blob. At most eight chunks plus the summary stay below GitHub's
    // ten-warning-annotation limit; no labels, why text, or team names are sent.
    const compact = report.changes.map(compactChange);
    const chunkSize = 6;
    const chunks = Math.min(8, Math.ceil(compact.length / chunkSize));
    for (let index = 0; index < chunks; index++) {
      const part = compact.slice(index * chunkSize, (index + 1) * chunkSize);
      const encoded = Buffer.from(JSON.stringify(part), "utf8").toString("base64");
      console.log(`::notice title=Scoped recalculation changes ${index + 1}/${chunks}::${encoded}`);
    }
    if (compact.length > chunks * chunkSize) console.log("::notice title=Scoped recalculation changes truncated::true");
    console.log(`Scoped ${mode}: ${result.changes.length} changes; report ${out}`);
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = maskSecrets(error?.message ?? String(error)).replace(/%/g, "%25").replace(/[\r\n]+/g, " ");
    console.error(`::error title=Scoped recalculation::${message}`);
    console.error(maskSecrets(`Scoped recalculation failed: ${error?.message ?? String(error)}`));
    process.exitCode = 1;
  });
}
