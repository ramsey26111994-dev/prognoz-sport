#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mskDay, selectUpcomingRecalculation } from "./plan-upcoming-recalculation.mjs";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 23, 12);
const prediction = (key, overrides = {}) => ({
  event_key: key,
  status: "pending",
  retro: false,
  commence: new Date(now + 2 * 3_600_000).toISOString(),
  market: "ml",
  probability: 0.8,
  odds: 1.4,
  published: true,
  ...overrides,
});
const event = (key, state = "pre", ts = now + DAY) => ({ key, state, ts });

const input = {
  predictions: [
    prediction("candidate"),
    prediction("express", { commence: new Date(now + 2 * 3_600_000).toISOString() }),
    prediction("tomorrow-express"),
    prediction("live"),
    prediction("finished"),
    prediction("tomorrow", { commence: new Date(now + DAY).toISOString() }),
    prediction("past", { commence: new Date(now - 1000).toISOString() }),
    prediction("retro", { retro: true }),
    prediction("settled", { status: "won" }),
    prediction("missing-event"),
  ],
  events: [event("candidate"), event("express"), event("tomorrow-express"), event("live", "in"), event("finished", "post"), event("tomorrow"), event("past"), event("retro"), event("settled")],
  expresses: [
    { id: "today", day: mskDay(now), legs: [{ key: "express" }] },
    { id: "tomorrow", day: mskDay(now) + 1, legs: [{ key: "tomorrow-express" }] },
  ],
};

const plan = selectUpcomingRecalculation(input, { now });
assert.deepEqual(plan.candidates.map((row) => row.eventKey), ["candidate", "tomorrow-express"]);
assert.equal(plan.exclusions.expressLeg, 1, "only today's express leg must be protected");
assert.equal(plan.exclusions.notPre, 2, "live and finished are excluded");
assert.equal(plan.exclusions.notToday, 1);
assert.equal(plan.exclusions.notUpcoming, 1);
assert.equal(plan.exclusions.retro, 1);
assert.equal(plan.exclusions.notPending, 1);
assert.equal(plan.exclusions.missingEvent, 1);
assert.deepEqual(plan.protectedExpressKeys, ["express"]);
assert.deepEqual(plan.todayExpressKeys, ["express"]);
assert.deepEqual(plan.unscopedExpressKeys, []);
assert.equal(plan.scope.bank, "untouched");
assert.ok(!JSON.stringify(plan.candidates).includes("bank"), "plan must not contain bank mutations");

// Уже scoped today keys можно передать отдельным массивом, без полных карточек.
const keyOnly = selectUpcomingRecalculation(
  { predictions: [prediction("candidate"), prediction("express")], events: [event("candidate"), event("express")], todayExpressLegKeys: ["express"] },
  { now },
);
assert.deepEqual(keyOnly.candidates.map((row) => row.eventKey), ["candidate"]);

// Legacy keys без day не теряются: они fail-closed и помечаются отдельно.
const legacyKeys = selectUpcomingRecalculation(
  { predictions: [prediction("candidate"), prediction("express")], events: [event("candidate"), event("express")], expressLegKeys: ["express"] },
  { now },
);
assert.deepEqual(legacyKeys.candidates.map((row) => row.eventKey), ["candidate"]);
assert.deepEqual(legacyKeys.unscopedExpressKeys, ["express"]);

// Отсутствующие или повреждённые метаданные expresses не дают dry-run план:
// иначе можно было бы случайно пересчитать ногу сегодняшней карточки.
assert.throws(
  () => selectUpcomingRecalculation({ predictions: [prediction("candidate")], events: [event("candidate")] }, { now }),
  /метаданных expresses/,
);
assert.throws(
  () => selectUpcomingRecalculation({ predictions: [prediction("candidate")], events: [event("candidate")], expresses: [{ day: mskDay(now) }] }, { now }),
  /legs/,
);

// МСК day переключается в 00:00 MSK, а не в полночь UTC.
assert.equal(mskDay(Date.UTC(2026, 11, 23, 20, 59)), mskDay(Date.UTC(2026, 11, 23, 12)));
assert.notEqual(mskDay(Date.UTC(2026, 11, 23, 21, 0)), mskDay(Date.UTC(2026, 11, 23, 12)));

// CLI читает только локальный extract и пишет dry-run JSON, без DB access.
const dir = mkdtempSync(join(tmpdir(), "upcoming-plan-test-"));
try {
  const inputPath = join(dir, "input.json");
  const outputPath = join(dir, "plan.json");
  writeFileSync(inputPath, JSON.stringify(input));
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/plan-upcoming-recalculation.mjs"), `--input=${inputPath}`, `--out=${outputPath}`, `--now=${new Date(now).toISOString()}`],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(readFileSync(outputPath, "utf8"));
  assert.equal(output.dryRun, true);
  assert.deepEqual(output.candidates.map((row) => row.eventKey), ["candidate", "tomorrow-express"]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("upcoming recalculation plan regressions: ok");
