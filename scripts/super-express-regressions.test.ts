import assert from "node:assert/strict";
import {
  buildSuperBatch,
  buildSuperExpress,
  SUPER_LUCK_ALLOWED_SELECTIONS,
  validSuperExpress,
} from "../src/lib/superExpress";
import { expandExpressEvents, expressSelectionAllowed, type ExpressEvent } from "../src/lib/express";
import { hasLostLeg } from "../src/lib/expressOrder";
import type { EvFull, Express, ExpressKind, Pick } from "../src/lib/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-30T12:00:00Z");
const day = Math.floor((NOW + 3 * HOUR) / DAY);
const dayEnd = (day + 1) * DAY - 3 * HOUR;
const cats = ["football", "hockey", "basketball", "tennis", "volleyball"] as const;

function pick(odds: number, p = 0.9, overrides: Partial<Pick> = {}): Pick {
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
    ...overrides,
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

function cardFromEvents(id: string, kind: ExpressKind, events: ExpressEvent[], stage?: string): Express {
  const legs = events.map(({ ev, pick: legPick }) => ({
    key: ev.key,
    cat: ev.cat,
    home: ev.home,
    away: ev.away,
    homeLogo: ev.homeLogo,
    awayLogo: ev.awayLogo,
    league: ev.league,
    ts: ev.ts,
    market: legPick.market,
    sel: legPick.sel,
    line: legPick.line,
    unit: legPick.unit ?? null,
    label: legPick.label,
    p: legPick.p,
    odds: legPick.odds!,
    real: true,
    status: "pending" as const,
  }));
  return {
    id,
    day,
    createdAt: NOW,
    legs,
    p: legs.reduce((value, leg) => value * leg.p, 1),
    odds: Math.round(legs.reduce((value, leg) => value * leg.odds, 1) * 100) / 100,
    status: "pending",
    settledAt: null,
    kind,
    ...(stage ? { selectionStage: stage } : {}),
  };
}

function internalRecommendation(index: number, market: Pick["market"], sel: string) {
  return {
    market,
    sel,
    label: `Internal ${index} ${market} ${sel}`,
    line: null,
    unit: null,
    p: 0.9,
    pRaw: 0.9,
    pStat: 0.9,
    noVigP: 0.85,
    odds: 2,
    fair: 1 / 0.9,
    book: "test-internal",
    edge: 0.1,
    ev: 0.1,
    safe: true,
  };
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
assert.ok(luck.legs.length >= 4 && luck.legs.length <= 6, "luck must contain 4–6 events");
const luckProduct = luck.legs.reduce((value, leg) => value * leg.odds, 1);
assert.ok(luckProduct >= 8, "luck combined odds must be at least 8");
assert.ok(luck.odds >= 8, "stored combined odds must also be at least 8");
assert.ok(luck.legs.every((leg) => expressSelectionAllowed(leg, SUPER_LUCK_ALLOWED_SELECTIONS)));
assert.ok(Math.abs(confident.legs.reduce((sum, leg) => sum + leg.odds, 0) / 5 - 1.5) < 1e-9);
assert.ok(validSuperExpress(confident, "super-confident"));
assert.ok(validSuperExpress(luck, "super-luck"));
const superKeys = [...confident.legs, ...luck.legs].map((leg) => leg.key);
assert.equal(new Set(superKeys).size, superKeys.length, "the two super cards must not reuse events");
assert.equal(superKeys.length, confident.legs.length + luck.legs.length);
assert.equal(confident.selectionStage, "confident");
assert.equal(luck.selectionStage, "luck");

// Confident keeps its original five-leg fallback behavior.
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
assert.equal(weak.generated.length, 1, "fallback must fill a five-leg confident card");
assert.equal(weak.generated[0].legs.length, 5);
assert.equal(weak.generated[0].selectionStage, "confident-relaxed");
assert.ok(validSuperExpress(weak.generated[0], "super-confident"));

const relaxedConfidentEvents = Array.from({ length: 5 }, (_, index) => item(`relaxed-confident-${index}`, index, 1.25));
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
const relaxedBatch = buildSuperBatch([], [...relaxedConfidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(relaxedBatch.generated.length, 2, "both cards must still be generated");
assert.equal(relaxedBatch.ready, true);

// Luck no longer requires each leg to be 1.90. The product is the rule.
const lowLuckOdds = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: Array.from({ length: 5 }, (_, index) => item(`relaxed-luck-${index}`, index + 5, 1.8)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(lowLuckOdds.generated.length, 1);
assert.ok(lowLuckOdds.generated[0].legs.every((leg) => leg.odds >= 1.25));
assert.ok(lowLuckOdds.generated[0].legs.reduce((value, leg) => value * leg.odds, 1) >= 8);
assert.ok(validSuperExpress(lowLuckOdds.generated[0], "super-luck"));

// A low individual quote is not a substitute for the combined rule: this
// four-event product is valid even though one leg is below the old 1.25 floor.
const mixedLowOdds = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: [1.1, 2, 2, 2].map((odds, index) => item(`mixed-low-${index}`, index, odds)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(mixedLowOdds.generated.length, 1);
assert.equal(mixedLowOdds.generated[0].legs.length, 4);
assert.ok(mixedLowOdds.generated[0].legs.some((leg) => leg.odds === 1.1));
assert.ok(mixedLowOdds.generated[0].legs.reduce((value, leg) => value * leg.odds, 1) >= 8);
assert.ok(validSuperExpress(mixedLowOdds.generated[0], "super-luck"));

// If four and five legs are too cheap, the builder may use six instead of
// publishing a card below the combined-odds floor.
const sixLegLuck = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: Array.from({ length: 6 }, (_, index) => item(`six-luck-${index}`, index, 1.5)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(sixLegLuck.generated.length, 1);
assert.equal(sixLegLuck.generated[0].legs.length, 6);
assert.ok(sixLegLuck.generated[0].legs.reduce((value, leg) => value * leg.odds, 1) >= 8);
assert.ok(validSuperExpress(sixLegLuck.generated[0], "super-luck"));

const belowLuckFloor = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: Array.from({ length: 5 }, (_, index) => item(`below-luck-${index}`, index, 1.1)),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(belowLuckFloor.generated.length, 0, "low product must not be padded into a card");

// Only P1/P2, 1X/X2 and TB/TM are admitted, including for internal recs.
for (const [market, sel] of [["ml", "1"], ["ml", "2"], ["dc", "1X"], ["dc", "X2"], ["total", "over"], ["total", "under"]] as const) {
  assert.ok(expressSelectionAllowed({ market, sel }, SUPER_LUCK_ALLOWED_SELECTIONS));
}
for (const [market, sel] of [["hcp", "h"], ["btts", "yes"], ["ml", "X"], ["dc", "1"], ["total", "yes"]] as const) {
  assert.equal(expressSelectionAllowed({ market, sel }, SUPER_LUCK_ALLOWED_SELECTIONS), false);
}
const disallowedEvents = Array.from({ length: 4 }, (_, index) => {
  const base = item(`disallowed-${index}`, index, 2);
  return { ...base, pick: { ...base.pick, market: "hcp" as const, sel: "h", label: "Fora" } };
});
const disallowed = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: disallowedEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(disallowed.generated.length, 0, "handicap must not enter luck");

// A disallowed main pick can be replaced by an eligible internal recommendation
// from the same event. The generated legs must come from those recommendations.
const internalSelections = [["ml", "2"], ["dc", "1X"], ["total", "over"], ["total", "under"]] as const;
const internalEvents = internalSelections.map(([market, sel], index) => {
  const base = item(`internal-${index}`, index + 10, 1.2);
  return {
    ...base,
    pick: {
      ...base.pick,
      market: "hcp" as const,
      sel: "h",
      label: `Main handicap ${index}`,
      recs: [internalRecommendation(index, market, sel)],
    },
  };
});
const internal = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: expandExpressEvents(internalEvents),
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(internal.generated.length, 1, "eligible internal recommendations must be usable");
assert.equal(internal.generated[0].legs.length, 4);
assert.ok(internal.generated[0].legs.every((leg) => leg.label.startsWith("Internal ")));
assert.ok(validSuperExpress(internal.generated[0], "super-luck"));

// Multiple picks from one event still count as only one unique event.
const duplicateEvents = [...luckEvents.slice(0, 3), { ...luckEvents[0], pick: pick(2.5) }];
const duplicated = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: duplicateEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(duplicated.generated.length, 0, "duplicate events cannot fill the four-leg minimum");

// Uncertain events remain protected even on the last luck fallback.
const uncertainLuckEvents = luckEvents.slice(0, 4).map((entry, index) => index === 0
  ? { ...entry, pick: { ...entry.pick, uncertain: true } }
  : entry);
const guardedLuck = buildSuperExpress({
  kind: "super-luck",
  have: [],
  events: uncertainLuckEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(guardedLuck.generated.length, 0, "uncertain events must never be padded into luck");

const uncertainConfidentEvents = weakEvents.map((entry, index) => index === 0
  ? { ...entry, pick: { ...entry.pick, uncertain: true } }
  : entry);
const guarded = buildSuperExpress({
  kind: "super-confident",
  have: [],
  events: uncertainConfidentEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(guarded.generated.length, 0, "uncertain events must never be padded into a card");

// Replace only an invalid, entirely future pending luck card. The id and the
// old object remain stable; no settled/archive row is rewritten by this pure
// builder, and the new card satisfies the new rules.
const invalidLuckEvents = Array.from({ length: 5 }, (_, index) => item(`old-luck-${index}`, index + 10, 1.25));
const oldLuck = cardFromEvents(`${day}-super-luck-1`, "super-luck", invalidLuckEvents, "luck-relaxed");
oldLuck.odds = 3.18;
assert.equal(validSuperExpress(oldLuck, "super-luck"), false);
const replaced = buildSuperExpress({
  kind: "super-luck",
  have: [oldLuck],
  events: luckEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(replaced.ready, true);
assert.equal(replaced.generated.length, 1);
assert.equal(replaced.replacement?.id, oldLuck.id);
assert.equal(replaced.generated[0].id, oldLuck.id, "replacement must reuse the pending row id");
assert.ok(validSuperExpress(replaced.generated[0], "super-luck"));
assert.equal(oldLuck.odds, 3.18, "builder must not mutate the archived input object");

const replacementBatch = buildSuperBatch([confident, oldLuck], [...confidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(replacementBatch.ready, true);
assert.equal(replacementBatch.replaced.length, 1);
assert.equal(replacementBatch.replaced[0].id, oldLuck.id);
assert.equal(replacementBatch.targetCards.length, 2);
assert.equal(new Set(replacementBatch.targetCards.map((card) => card.id)).size, 2);
assert.ok(replacementBatch.targetCards.some((card) => card.id === confident.id));
assert.ok(replacementBatch.targetCards.some((card) => card.id === oldLuck.id && validSuperExpress(card, "super-luck")));
const replacementOnly = buildSuperBatch([oldLuck], [...confidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(replacementOnly.ready, true, "invalid luck must not reserve events needed by confident");
assert.equal(replacementOnly.generated.length, 2);
assert.equal(replacementOnly.replaced.length, 1);
assert.equal(new Set(replacementOnly.targetCards.map((card) => card.id)).size, 2);
assert.equal(new Set(replacementOnly.targetCards.flatMap((card) => card.legs.map((leg) => leg.key))).size,
  replacementOnly.targetCards.reduce((sum, card) => sum + card.legs.length, 0));

// A started or already settled result is not a safe replacement candidate.
const startedOldLuck = {
  ...oldLuck,
  legs: oldLuck.legs.map((leg, index) => index === 0 ? { ...leg, ts: NOW - 1 } : leg),
};
const startedReplacement = buildSuperExpress({
  kind: "super-luck",
  have: [startedOldLuck],
  events: luckEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(startedReplacement.generated.length, 0);
assert.equal(startedReplacement.replacement, undefined);
assert.equal(startedReplacement.reason, "invalid-existing");
const settledOldLuck = { ...oldLuck, status: "lost" as const, settledAt: NOW };
const settledReplacement = buildSuperExpress({
  kind: "super-luck",
  have: [settledOldLuck],
  events: luckEvents,
  now: NOW,
  day,
  dayEnd,
  factors: [],
});
assert.equal(settledReplacement.generated.length, 0);
assert.equal(settledReplacement.replacement, undefined);

// A repeated pass sees the valid replacement and does not create a duplicate.
const repeated = buildSuperBatch(batch.targetCards, [...confidentEvents, ...luckEvents], NOW, day, dayEnd, []);
assert.equal(repeated.generated.length, 0);
assert.equal(repeated.targetCards.length, 2);
assert.ok(repeated.targetCards.some((card) => card.id === confident.id));
assert.ok(repeated.targetCards.some((card) => card.id === luck.id));

// Мёртвый экспресс: одна проигранная нога — и карточка сразу в архив.
const legWith = (status: string) =>
  ({ key: "leg", cat: "football", home: "H", away: "A", homeLogo: null, awayLogo: null, league: "L", ts: NOW, market: "ml", sel: "1", line: null, label: "П1", p: 0.8, odds: 1.4, real: true, status }) as unknown as Express["legs"][number];
const cardWith = (legs: Express["legs"]) => ({ legs }) as unknown as Express;
assert.equal(hasLostLeg(cardWith([legWith("pending"), legWith("won")])), false);
assert.equal(hasLostLeg(cardWith([legWith("won"), legWith("lost")])), true, "any lost leg kills the slip");
assert.equal(hasLostLeg(cardWith([])), false);

console.log("super express regressions: ok");
