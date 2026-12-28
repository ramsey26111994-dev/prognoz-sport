#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { buildRecalculationDiff, publicDiffReport, validateTargetDay } from "./recalculate-upcoming.mjs";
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

test("scoped recalculation passes its fixed clock to the model", () => {
  const received = [];
  buildRecalculationDiff({
    input,
    enrichByKey,
    model: {},
    now,
    targetDay,
    predictFn: (ev, enrich, model, modelNow) => {
      received.push(modelNow);
      return pick({ p: 0.82 });
    },
  });
  assert.ok(received.length > 0);
  assert.ok(received.every((value) => value === now), "model guards must not use the runner's wall clock");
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

test("target day is fail-closed", () => {
  assert.throws(() => validateTargetDay(now, "2026-12-23"), /does not match/);
  assert.equal(validateTargetDay(now, targetDay).toISOString(), new Date(now).toISOString());
  assert.equal(
    validateTargetDay(now, "2026-12-28", { allowTomorrow: true }).toISOString(),
    new Date(now).toISOString(),
  );
  assert.throws(() => validateTargetDay(now, "2026-12-29", { allowTomorrow: true }), /does not match/);
});

const tomorrowAt = Date.UTC(2026, 11, 28, 2, 0);
const todayAt = Date.UTC(2026, 11, 27, 2, 0);
const oldRec = {
  market: "total",
  sel: "under",
  label: "Secret Team old recommendation",
  line: 2.5,
  unit: null,
  p: 0.81,
  pStat: 0.8,
  noVigP: 0.76,
  odds: 1.3,
  fair: 1.23,
  book: "test",
  edge: 0.05,
  ev: 0.05,
  safe: false,
};
const newRec = {
  ...oldRec,
  sel: "over",
  label: "Secret Team new recommendation",
  p: 0.86,
  odds: 1.8,
  safe: false,
};
const recsInput = {
  predictions: [
    prediction("recs-candidate", {
      commence: new Date(tomorrowAt).toISOString(),
      pick: pick({ recs: [oldRec] }),
    }),
    prediction("recs-other-day", {
      commence: new Date(todayAt).toISOString(),
      pick: pick({ recs: [oldRec] }),
    }),
    prediction("recs-protected", {
      commence: new Date(tomorrowAt).toISOString(),
      pick: pick({ recs: [oldRec] }),
    }),
  ],
  events: [
    event("recs-candidate", { ts: tomorrowAt }),
    event("recs-other-day", { ts: todayAt }),
    event("recs-protected", { ts: tomorrowAt }),
  ],
  expresses: [{ id: "tomorrow-card", day: day + 1, legs: ["recs-protected"] }],
};
const recsEnrich = new Map(
  recsInput.predictions.map((row) => [row.event_key, { at: now, home: [], away: [], h2h: [], odds: null, injuries: null, impact: { sig: "sig" } }]),
);
const recsPredict = () => ({
  ...pick({ p: 0.91, odds: 2.1, market: "dc", sel: "X2", why: "new main forecast" }),
  recs: [newRec],
});
const recsResult = buildRecalculationDiff({
  input: recsInput,
  enrichByKey: recsEnrich,
  model: {},
  now,
  targetDay: "2026-12-28",
  predictFn: recsPredict,
  recsOnly: true,
});

test("recsOnly updates only the target day and protects every existing express leg", () => {
  assert.deepEqual(recsResult.changes.map((change) => change.key), ["recs-candidate"]);
  assert.equal(recsResult.plan.exclusions.notToday, 1);
  assert.equal(recsResult.plan.exclusions.expressLeg, 1);
  assert.deepEqual(recsResult.protectedExpressCardIds, ["tomorrow-card"]);
  assert.ok(recsResult.protectedKeys.includes("recs-protected"));
  assert.equal(recsResult.plan.scope.targetMskDay, day + 1);
});

test("recsOnly preserves the complete main pick and technical row", () => {
  const change = recsResult.changes[0];
  const oldRow = recsInput.predictions[0];
  const oldPick = oldRow.pick;
  const nextPick = change.internal.nextRow.pick;
  const { recs: _oldRecs, ...oldMain } = oldPick;
  const { recs: _newRecs, ...newMain } = nextPick;
  assert.deepEqual(newMain, oldMain);
  assert.deepEqual(nextPick.recs, [newRec]);
  for (const field of ["market", "probability", "odds", "close_odds", "published"]) {
    assert.equal(change.internal.nextRow[field], oldRow[field], field);
  }
  assert.notEqual(recsResult.diffSha256, buildRecalculationDiff({
    input: recsInput,
    enrichByKey: recsEnrich,
    model: {},
    now,
    targetDay: "2026-12-28",
    predictFn: () => ({ ...recsPredict(), recs: [{ ...newRec, p: 0.87 }] }),
    recsOnly: true,
  }).diffSha256);
});

test("recsOnly public diff is sanitized but includes recommendation changes", () => {
  const report = publicDiffReport(recsResult);
  assert.equal(report.recsOnly, true);
  assert.equal(report.changes[0].after.pick.recs.length, 1);
  assert.equal(report.changes[0].after.pick.recs[0].sel, "over");
  assert.ok(!JSON.stringify(report).includes("Secret Team"));
  assert.ok(!JSON.stringify(report).includes("new main forecast"));
});
