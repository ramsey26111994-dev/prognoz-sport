#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { buildExpressAudit, buildRecalculationDiff, publicDiffReport, validateTargetDay } from "./recalculate-upcoming.mjs";
import { mskDay } from "./plan-upcoming-recalculation.mjs";

const now = Date.UTC(2026, 11, 27, 0, 30);
const targetDay = "2026-12-27";
const day = mskDay(now);
const at = (offset = 2 * 3_600_000) => new Date(now + offset);
const pick = (overrides = {}) => ({
  market: "ml",
  sel: "1",
  label: "П1 · Secret Team",
  line: null,
  unit: null,
  p: 0.7,
  pStat: 0.72,
  noVigP: 0.7,
  odds: 1.4,
  openOdds: 1.4,
  firstOdds: 1.4,
  fair: 1.43,
  edge: 0.02,
  ev: -0.02,
  published: true,
  lowConf: false,
  score: [1, 0],
  factors: [],
  why: "Secret Team explanation",
  newsSig: "sig",
  modelVer: "v4.7-selflearn",
  rulesRev: 16,
  fixedAt: 1,
  ...overrides,
});
const prediction = (key, overrides = {}) => ({
  event_key: key,
  status: "pending",
  retro: false,
  commence: at(),
  market: "ml",
  probability: Math.fround(0.7),
  odds: Math.fround(1.4),
  close_odds: Math.fround(1.4),
  published: true,
  pick: pick(),
  ...overrides,
});
const event = (key, overrides = {}) => ({
  key,
  state: "pre",
  ts: +at(),
  cat: "football",
  kind: "sport",
  home: "Secret Team",
  away: "Other Team",
  league: "League",
  country: "Country",
  ...overrides,
});
const keys = [
  "candidate",
  "unchanged",
  "today-leg",
  "today-card",
  "tomorrow-leg",
  "live",
  "settled",
  "retro",
  "past",
  "other-day",
  "manual",
  "missing-enrich",
  "no-prediction",
  "mismatch",
  "invalid",
];
const predictions = keys.map((key) => {
  if (key === "unchanged") return prediction(key, { probability: Math.fround(0.8), pick: pick({ p: 0.8 }) });
  if (key === "settled") return prediction(key, { status: "won" });
  if (key === "retro") return prediction(key, { retro: true });
  if (key === "past") return prediction(key, { commence: at(-1000) });
  if (key === "other-day") return prediction(key, { commence: at(86_400_000) });
  if (key === "manual") return prediction(key, { pick: pick({ why: "Главный прогноз назначен вручную" }) });
  return prediction(key);
});
const events = keys.map((key) => {
  if (key === "live") return event(key, { state: "in" });
  if (key === "settled") return event(key, { state: "post" });
  if (key === "other-day") return event(key, { ts: +at(86_400_000) });
  if (key === "past") return event(key, { ts: +at(-1000) });
  if (key === "mismatch") return event(key, { ts: +at() + 1000 });
  return event(key);
});
const input = {
  predictions,
  events,
  expresses: [
    { id: "today-card", day, legs: ["today-leg"] },
    { id: "tomorrow-card", day: day + 1, legs: ["tomorrow-leg"] },
  ],
};
const enrichByKey = new Map(
  keys
    .filter((key) => key !== "missing-enrich")
    .map((key) => [key, { at: now, home: [], away: [], h2h: [], odds: null, injuries: null, impact: { sig: "sig" } }]),
);
let volatile = 0;
const predictFn = (ev) => {
  if (ev.key === "no-prediction") return null;
  if (ev.key === "invalid") return pick({ p: 2 });
  volatile += 1;
  if (ev.key === "unchanged") return pick({ p: 0.8, pStat: 0.7200000001, noVigP: 0.7000000001, fixedAt: volatile, why: `volatile ${volatile}` });
  return pick({ p: 0.82, odds: 1.5, fixedAt: volatile, why: `volatile ${volatile}` });
};

const result = buildRecalculationDiff({ input, enrichByKey, model: {}, now, targetDay, predictFn });

test("scoped diff updates only eligible upcoming pre rows", () => {
  assert.deepEqual(result.changes.map((change) => change.key), ["candidate", "tomorrow-leg"]);
  assert.deepEqual(result.unchanged, ["unchanged"]);
  assert.equal(result.plan.exclusions.expressLeg, 1, "only today's express leg is excluded by the selector");
  assert.equal(result.plan.exclusions.notPre, 1);
  assert.equal(result.plan.exclusions.notPending, 1);
  assert.equal(result.plan.exclusions.retro, 1);
  assert.equal(result.plan.exclusions.notUpcoming, 1);
  assert.equal(result.plan.exclusions.notToday, 1);
});

test("today's express card id and leg are protected, tomorrow's leg is not", () => {
  assert.deepEqual(result.protectedExpressCardIds, ["today-card"]);
  assert.ok(result.protectedKeys.includes("today-leg"));
  assert.ok(result.protectedKeys.includes("today-card"));
  assert.ok(!result.protectedKeys.includes("tomorrow-leg"));
  assert.ok(result.skipped.some((item) => item.key === "today-card" && item.reason === "protected_express_card"));
  assert.ok(!result.skipped.some((item) => item.key === "tomorrow-leg"));
});

test("unsafe or unavailable predictions are skipped without inventing values", () => {
  const reasons = new Map(result.skipped.map((item) => [item.key, item.reason]));
  assert.equal(reasons.get("manual"), "manual_prediction");
  assert.equal(reasons.get("missing-enrich"), "missing_enrich");
  assert.equal(reasons.get("no-prediction"), "no_prediction");
  assert.equal(reasons.get("mismatch"), "event_time_mismatch");
  assert.equal(reasons.get("invalid"), "invalid_prediction");
});

test("semantic hash ignores volatile explanation timestamps and text", () => {
  const second = buildRecalculationDiff({ input, enrichByKey, model: {}, now, targetDay, predictFn });
  assert.equal(second.diffSha256, result.diffSha256);
});

test("allowlist limits both candidates and the semantic hash", () => {
  const allowed = buildRecalculationDiff({ input, enrichByKey, model: {}, now, targetDay, predictFn, allowedKeys: ["candidate"] });
  assert.deepEqual(allowed.candidateKeys, ["candidate"]);
  assert.deepEqual(allowed.changes.map((change) => change.key), ["candidate"]);
  assert.deepEqual(allowed.allowedKeys, ["candidate"]);
  assert.ok(allowed.changes[0].internal.beforeRow);
  assert.notEqual(allowed.diffSha256, result.diffSha256);
  assert.throws(
    () => buildRecalculationDiff({ input, enrichByKey, model: {}, now, targetDay, predictFn, allowedKeys: ["candidate", "candidate"] }),
    /duplicates/,
  );
});

test("public report is dry-run and contains no team names or explanations", () => {
  const report = publicDiffReport(result);
  assert.equal(report.dryRun, true);
  assert.equal(report.applied, 0);
  assert.equal(report.changeCount, 2);
  assert.ok(!JSON.stringify(report).includes("Secret Team"));
  assert.ok(!JSON.stringify(report).includes("explanation"));
  assert.ok(!JSON.stringify(report).includes("volatile"));
});

test("live express audit exposes associations without exposing team text", () => {
  const audit = buildExpressAudit({
    ...input,
    associatedForecasts: [
      { key: "today-leg", status: "pending", retro: false },
      { key: "tomorrow-leg", status: "won", retro: false },
      { key: "live-card", status: "lost", retro: false },
    ],
  }, result);
  assert.deepEqual(audit.protectedChangeOverlap, []);
  assert.equal(audit.candidateExpressOverlap.length, 2);
  assert.equal(audit.changeExpressOverlap.length, 1);
  assert.deepEqual(audit.associatedForecastsByStatus, { pending: 1, won: 1, lost: 1 });
  assert.equal(audit.expressRows.length, 2);
  assert.ok(!JSON.stringify(audit).includes("Secret Team"));
  assert.ok(!JSON.stringify(audit).includes("today-leg"));
  assert.ok(!JSON.stringify(audit).includes("tomorrow-leg"));
});

test("target day is fail-closed", () => {
  assert.throws(() => validateTargetDay(now, "2026-12-23"), /does not match/);
  assert.equal(validateTargetDay(now, targetDay).toISOString(), new Date(now).toISOString());
});
