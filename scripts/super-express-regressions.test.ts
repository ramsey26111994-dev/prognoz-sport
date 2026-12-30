import assert from "node:assert/strict";
import { buildSuperBatch, buildSuperExpress, validSuperExpress } from "../src/lib/superExpress";
import type { ExpressEvent } from "../src/lib/express";
import type { EvFull, Express, Pick } from "../src/lib/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-30T12:00:00Z");
const day = Math.floor((NOW + 3 * HOUR) / DAY);
const dayEnd = (day + 1) * DAY - 3 * HOUR;
const cats = ["football", "hockey", "basketball", "tennis", "volleyball"] as const;

function pick(odds: number, p = 0.9): Pick {
  return {
    market: "ml",
    sel: "1",
    label: `Test ${odds}`,
    line: null,
    unit: null,
    p,
    pRaw: p,
    pStat: p,
    noVigP: 0.85,
    odds,
    openOdds: null,
    firstOdds: null,
    book: "test",
    fair: 1 / p,
    edge: 0.1,
    ev: 0.1,
    published: true,
    lowConf: false,
    score: null,
    factors: [],
    why: "",
    pMarket: null,
  };
}

function event(key: string, index: number): EvFull {
  const cat = cats[index % cats.length];
  return {
    key,
    kind: "sport",
    cat,
    sport: cat,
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
    ts: NOW + 30 * 60_000 + index * 5 * 60_000,
    state: "pre",
    status: "",
    hs: null,
    as: null,
    source: "test",
  };
}

function item(key: string, index: number, odds: number, p = 0.9): ExpressEvent {
  return { ev: event(key, index), pick: pick(odds, p), status: "pending" };
}

const confidentEvents = Array.from({ length: 5 }, (_, index) => item(`confident-${index}`, index, 1.5));
const luckEvents = Array.from({ length: 5 }, (_, index) => item(`luck-${index}`, index + 5, 2));
const regular: Express = {
  id: `${day}-1`,
  day,
  createdAt: NOW,
  legs: [],
  p: 0.7,
  odds: 2,
  status: "pending",
  settledAt: null,
};
const batch = buildSuperBatch([regular], [...confidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(batch.generated.length, 2, "both daily super cards must be generated");
assert.equal(batch.ready, true);
const confident = batch.generated.find((card) => card.kind === "super-confident")!;
const luck = batch.generated.find((card) => card.kind === "super-luck")!;
assert.ok(confident && luck);
assert.equal(confident.legs.length, 5);
assert.equal(luck.legs.length, 5);
assert.ok(Math.abs(confident.legs.reduce((sum, leg) => sum + leg.odds, 0) / 5 - 1.5) < 1e-9);
assert.ok(luck.legs.every((leg) => leg.odds >= 1.9));
assert.ok(validSuperExpress(confident, "super-confident"));
assert.ok(validSuperExpress(luck, "super-luck"));
const superKeys = [...confident.legs, ...luck.legs].map((leg) => leg.key);
assert.equal(new Set(superKeys).size, 10, "the two super cards must not reuse events");
assert.equal(confident.selectionStage, "confident");
assert.equal(luck.selectionStage, "luck");

// Слабые, но не uncertain исходы попадают только после последовательного
// снижения планки; состав всё равно состоит ровно из пяти реальных ног.
const weakEvents = Array.from({ length: 5 }, (_, index) => ({
  ...item(`weak-${index}`, index, 1.5, 0.7),
  pick: {
    ...pick(1.5, 0.7),
    pStat: null,
    noVigP: null,
    edge: null,
    ev: null,
    published: false,
    lowConf: true,
  },
}));
const weak = buildSuperExpress({
  kind: "super-confident",
  have: [],
  events: weakEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(weak.generated.length, 1, "fallback must fill a five-leg card");
assert.equal(weak.generated[0].legs.length, 5);
assert.equal(weak.generated[0].selectionStage, "confident-relaxed");
assert.ok(validSuperExpress(weak.generated[0], "super-confident"));

// Базовые правила остаются приоритетными. Пользователь явно разрешил
// понизить кф-пороги только на последнем fallback-этапе супер-экспрессов.
const relaxedConfidentEvents = Array.from({ length: 5 }, (_, index) => item(`relaxed-confident-${index}`, index, 1.25));
const relaxedLuckEvents = Array.from({ length: 5 }, (_, index) => item(`relaxed-luck-${index}`, index + 5, 1.8));
const lowAverage = buildSuperExpress({
  kind: "super-confident",
  have: [],
  events: relaxedConfidentEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(lowAverage.generated.length, 1, "relaxed fallback must fill the confident card");
assert.equal(lowAverage.generated[0].selectionStage, "confident-relaxed");
assert.ok(lowAverage.generated[0].legs.every((leg) => leg.odds >= 1.2));
assert.ok(validSuperExpress(lowAverage.generated[0], "super-confident"));
assert.equal(validSuperExpress({ ...lowAverage.generated[0], selectionStage: "confident" }, "super-confident"), false);
const lowLuckOdds = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: relaxedLuckEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(lowLuckOdds.generated.length, 1, "relaxed fallback must fill the luck card");
assert.equal(lowLuckOdds.generated[0].selectionStage, "luck-relaxed");
assert.ok(lowLuckOdds.generated[0].legs.every((leg) => leg.odds >= 1.25));
assert.ok(validSuperExpress(lowLuckOdds.generated[0], "super-luck"));
assert.equal(validSuperExpress({ ...lowLuckOdds.generated[0], selectionStage: "luck" }, "super-luck"), false);
const relaxedBatch = buildSuperBatch([], [...relaxedConfidentEvents, ...relaxedLuckEvents], NOW, day, dayEnd, []);
assert.equal(relaxedBatch.generated.length, 2, "both cards must be generated after the approved fallback");
assert.equal(relaxedBatch.ready, true);

// Финальный порог всё ещё обязан отклонять слишком низкие кф.
const belowConfidentFloor = buildSuperExpress({
  kind: "super-confident",
  have: [],
  events: Array.from({ length: 5 }, (_, index) => item(`below-confident-${index}`, index, 1.1)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(belowConfidentFloor.generated.length, 0);
const belowLuckFloor = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: Array.from({ length: 5 }, (_, index) => item(`below-luck-${index}`, index, 1.1)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(belowLuckFloor.generated.length, 0);

// uncertain guard остаётся обязательным даже на последнем fallback.
const uncertainEvents = weakEvents.map((entry, index) => index === 0
  ? { ...entry, pick: { ...entry.pick, uncertain: true } }
  : entry);
const guarded = buildSuperExpress({
  kind: "super-confident",
  have: [],
  events: uncertainEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(guarded.generated.length, 0, "uncertain events must never be padded into a card");

// Повторный проход видит готовую карточку и не создаёт дубль; старая запись
// остаётся в targetCards, а не удаляется из архива.
const repeated = buildSuperBatch(batch.targetCards, [...confidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(repeated.generated.length, 0);
assert.equal(repeated.targetCards.length, 2);
assert.ok(repeated.targetCards.some((card) => card.id === confident.id));
assert.ok(repeated.targetCards.some((card) => card.id === luck.id));

console.log("super express regressions: ok");
