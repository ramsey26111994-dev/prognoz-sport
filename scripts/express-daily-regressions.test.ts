import assert from "node:assert/strict";
import { buildExpresses, expandExpressEvents, expressPickEligible } from "../src/lib/express";
import type { ExpressEvent } from "../src/lib/express";
import { isDailyExpressWindow } from "../src/lib/expressOrder";
import type { EvFull, Express, ExpressLeg, Pick } from "../src/lib/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-27T12:00:00Z");
const day = Math.floor((NOW + 3 * HOUR) / DAY);
const dayEnd = (day + 1) * DAY - 3 * HOUR;
const cats = ["football", "hockey", "basketball", "tennis", "esports"] as const;

const pick = (): Pick => ({
  market: "ml",
  sel: "1",
  label: "Test pick",
  line: null,
  unit: null,
  p: 0.9,
  pStat: 0.9,
  noVigP: 0.85,
  odds: 2,
  openOdds: null,
  firstOdds: null,
  book: "test",
  fair: 1.11,
  edge: 0.1,
  ev: 0.1,
  published: true,
  lowConf: false,
  score: null,
  factors: [],
  why: "",
  pMarket: null,
});

function event(key: string, index: number): EvFull {
  return {
    key,
    kind: "sport",
    cat: cats[index % cats.length],
    sport: cats[index % cats.length],
    league: "Test League",
    country: "Test",
    leagueKey: "test",
    prio: 50,
    home: `Home ${key}`,
    away: `Away ${key}`,
    homeAbbr: "H",
    awayAbbr: "A",
    homeLogo: null,
    awayLogo: null,
    ts: NOW + (index + 2) * HOUR,
    state: "pre",
    status: "",
    hs: null,
    as: null,
    source: "test",
  };
}

function item(key: string, index: number): ExpressEvent {
  return { ev: event(key, index), pick: pick(), status: "pending" };
}

function leg(key: string, index: number): ExpressLeg {
  const ev = event(key, index);
  return {
    key: ev.key,
    cat: ev.cat,
    home: ev.home,
    away: ev.away,
    homeLogo: null,
    awayLogo: null,
    league: ev.league,
    ts: ev.ts,
    market: "ml",
    sel: "1",
    line: null,
    unit: null,
    label: ev.key,
    p: 0.9,
    odds: 2,
    real: true,
    status: "pending",
  };
}

const events = Array.from({ length: 21 }, (_, index) => item(`event-${index}`, index));
const existing: Express = {
  id: `${day}-1`,
  day,
  createdAt: NOW,
  legs: [leg("event-0", 0), leg("event-1", 1), leg("event-2", 2)],
  p: 0.729,
  odds: 8,
  status: "pending",
  settledAt: null,
};
const options = { includeAllMarkets: true, minOdds: 1.2, targetTotal: 5 } as const;
const generated = buildExpresses([existing], events, NOW, day, dayEnd, [], 0.8, options);
assert.equal(generated.length, 4, "one existing card needs exactly four more");
const all = [existing, ...generated];
assert.equal(new Set(all.map((x) => x.id)).size, 5);
for (const express of all) {
  assert.equal(express.legs.length, 3);
  const keys = express.legs.map((item) => item.key);
  assert.equal(new Set(keys).size, 3);
}
const allKeys = all.flatMap((express) => express.legs.map((item) => item.key));
assert.equal(new Set(allKeys).size, allKeys.length, "cards must not reuse an event");

const insufficient = buildExpresses([existing], events.slice(0, 5), NOW, day, dayEnd, [], 0.8, options);
assert.ok(insufficient.length < 4, "insufficient candidates must not be padded with invalid cards");
assert.ok(insufficient.every((express) => express.legs.length === 3));

// Дополнительные прогнозы события с p ≥ 80% учитываем даже без value-publish.
// Это исключение не распространяется на главный прогноз, uncertain или отсутствующий кф.
const internalMain: Pick = {
  ...pick(),
  p: 0.7,
  published: false,
  lowConf: true,
  recs: [{
    market: "total",
    sel: "under",
    label: "Internal high confidence",
    line: 2.5,
    unit: null,
    p: 0.85,
    pRaw: 0.85,
    pStat: 0.5,
    noVigP: 0.2,
    odds: 1.3,
    fair: 1.18,
    book: "test",
    edge: null,
    ev: null,
    safe: false,
  }],
};
const expandedInternal = expandExpressEvents([{ ev: event("internal-event", 0), pick: internalMain, status: "pending" }]);
const internal = expandedInternal.find((item) => item.source === "internal");
assert.ok(internal);
assert.equal(internal.pick.pRaw, 0.85, "raw confidence must survive rec -> express conversion");
const internalOptions = { includeAllMarkets: true, minOdds: 1.2, includeInternalHighConfidence: true } as const;
assert.equal(expressPickEligible(internal.pick, 0.8, 1, true, internalOptions, true), true);
// По явному разрешению пользователя internal rec использует raw p, а не p × factor.
assert.equal(expressPickEligible(internal.pick, 0.8, 0.5, true, internalOptions, true), true);
assert.equal(expressPickEligible({ ...internal.pick, p: 0.8 }, 0.8, 0.5, true, internalOptions, true), true);
assert.equal(expressPickEligible(internal.pick, 0.8, 1, true, { ...internalOptions, includeInternalHighConfidence: false }, true), false);
assert.equal(expressPickEligible(expandedInternal[0].pick, 0.8, 1, false, internalOptions, false), false);
// Главный прогноз по-прежнему проходит historical factor и строгие value/stat gates.
assert.equal(expressPickEligible(pick(), 0.8, 1, false, internalOptions, false), true);
assert.equal(expressPickEligible(pick(), 0.8, 0.5, false, internalOptions, false), false);
assert.equal(expressPickEligible({ ...internal.pick, p: 0.79, pRaw: 0.79 }, 0.8, 0.5, true, internalOptions, true), false);
assert.equal(expressPickEligible({ ...internal.pick, odds: null }, 0.8, 0.5, true, internalOptions, true), false);
assert.equal(expressPickEligible({ ...internal.pick, uncertain: true }, 0.8, 0.5, true, internalOptions, true), false);
// pRaw is the explicit gate for new recs; calibrated p remains the leg value.
assert.equal(expressPickEligible({ ...internal.pick, p: 0.7, pRaw: 0.85 }, 0.8, 0.5, true, internalOptions, true), true);
assert.equal(
  expressPickEligible({ ...internal.pick, p: 0.9, pRaw: 0.79 }, 0.8, 0.5, true, internalOptions, true),
  false,
  "a high calibrated p must not bypass a raw p below the requested threshold",
);

// В полном buildExpresses internal rec тоже не теряется из-за низкого factor:
// главный прогноз остаётся неподходящим, а 15 событий дают ровно пять троек.
const internalBatchEvents = Array.from({ length: 15 }, (_, index) => ({
  ev: event(`internal-batch-${index}`, index),
  pick: internalMain,
  status: "pending" as const,
}));
const internalBatch = buildExpresses(
  [],
  expandExpressEvents(internalBatchEvents),
  NOW,
  day,
  dayEnd,
  [{ key: "football:total", name: "test", n: 1, promised: 0.9, actual: 0.5, k: 0.5 }],
  0.8,
  { ...internalOptions, targetTotal: 5 },
);
assert.equal(internalBatch.length, 5);
assert.ok(internalBatch.every((express) => express.legs.length === 3));
assert.equal(new Set(internalBatch.flatMap((express) => express.legs.map((leg) => leg.key))).size, 15);

// Main and internal are separate eligibility paths, even for the same outcome.
const duplicateMain: Pick = {
  ...pick(),
  recs: [{
    market: "ml",
    sel: "1",
    label: "Internal duplicate",
    line: null,
    unit: null,
    p: 0.95,
    pRaw: 0.95,
    pStat: 0.9,
    noVigP: 0.85,
    odds: 2,
    fair: 1.05,
    book: "test",
    edge: 0.1,
    ev: 0.1,
    safe: false,
  }],
};
const duplicateExpanded = expandExpressEvents([{ ev: event("duplicate-event", 0), pick: duplicateMain, status: "pending" }]);
assert.equal(duplicateExpanded.length, 2);
assert.deepEqual(new Set(duplicateExpanded.map((item) => item.source)), new Set(["main", "internal"]));

// If both paths are eligible, construction keeps the main pick instead of
// silently replacing it with the higher-scoring internal duplicate.
const duplicateBatch = buildExpresses(
  [],
  expandExpressEvents(Array.from({ length: 3 }, (_, index) => ({
    ev: event(`duplicate-batch-${index}`, index),
    pick: duplicateMain,
    status: "pending" as const,
  }))),
  NOW,
  day,
  dayEnd,
  [],
  0.8,
  { ...internalOptions, targetTotal: 1 },
);
assert.equal(duplicateBatch.length, 1);
assert.ok(duplicateBatch[0].legs.every((leg) => leg.p === 0.9 && leg.label === "Test pick"));

// Main preference must not hide a valid batch when the main legs cannot meet
// combined-p; the optimizer retries with the stronger internal alternatives.
const fallbackBatch = buildExpresses(
  [],
  expandExpressEvents(Array.from({ length: 3 }, (_, index) => ({
    ev: event(`fallback-batch-${index}`, index),
    pick: { ...duplicateMain, p: 0.82 },
    status: "pending" as const,
  }))),
  NOW,
  day,
  dayEnd,
  [],
  0.8,
  { ...internalOptions, targetTotal: 1 },
);
assert.equal(fallbackBatch.length, 1);
assert.ok(fallbackBatch[0].legs.every((leg) => leg.p === 0.95 && leg.label === "Internal duplicate"));

// Greedy отдал бы три сильных события первой карточке и остановился бы на двух.
// Распределение по одной сильной ноге на карточку даёт четыре валидные тройки.
const variedEvents = Array.from({ length: 12 }, (_, index) => ({
  ev: event(`varied-${index}`, index),
  pick: { ...pick(), p: index < 4 ? 0.95 : 0.82 },
  status: "pending" as const,
}));
const variedBatch = buildExpresses(
  [],
  variedEvents,
  NOW,
  day,
  dayEnd,
  [],
  0.8,
  { includeAllMarkets: true, minOdds: 1.2, targetTotal: 4 },
);
assert.equal(variedBatch.length, 4);
assert.ok(variedBatch.every((express) => express.p >= 0.6 && express.legs.length === 3));
assert.equal(new Set(variedBatch.flatMap((express) => express.legs.map((leg) => leg.key))).size, 12);

// 22:00 МСК = 19:00 UTC; окно заканчивается в 23:00 МСК.
assert.equal(isDailyExpressWindow(Date.parse("2026-12-27T18:00:00Z")), true);
assert.equal(isDailyExpressWindow(Date.parse("2026-12-27T19:00:00Z")), true);
assert.equal(isDailyExpressWindow(Date.parse("2026-12-27T19:59:59Z")), true);
assert.equal(isDailyExpressWindow(Date.parse("2026-12-27T20:00:00Z")), false);
assert.equal(isDailyExpressWindow(Date.parse("2026-12-27T17:59:59Z")), false);

console.log("express daily regressions: ok");
