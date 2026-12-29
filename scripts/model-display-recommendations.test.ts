import assert from "node:assert/strict";
import { freshModel, predict } from "../src/lib/model";
import type { Enrich, EvFull, Game, Odds, Pick } from "../src/lib/types";

const NOW = Date.UTC(2026, 11, 20, 12);
const DAY = 86_400_000;

const game = (id: string, ts: number, gf: number, ga: number, home: boolean): Game => ({
  id,
  ts,
  opp: home ? "Away" : "Home",
  oppLogo: null,
  home,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "Test",
});

const home = [100, 101, 102, 103, 104].map((n, i) => game(`h-${n}`, NOW - (i + 1) * DAY, 105 + i, 98 + i, true));
const away = [200, 201, 202, 203, 204].map((n, i) => game(`a-${n}`, NOW - (i + 1) * DAY, 96 + i, 103 + i, false));

const event: EvFull = {
  key: "display-recommendations",
  kind: "sport",
  cat: "basketball",
  sport: "Basketball",
  league: "Test League",
  country: "Test",
  leagueKey: "test:basketball",
  prio: 50,
  home: "Home",
  away: "Away",
  homeAbbr: "H",
  awayAbbr: "A",
  homeLogo: null,
  awayLogo: null,
  ts: NOW + 3 * DAY,
  state: "pre",
  status: "Not started",
  hs: null,
  as: null,
  source: "test",
};

const odds: Odds = {
  books: [{ book: "Test", prio: 1, h: 1.8, d: null, a: 2.1 }],
  ot: [],
  dc: [],
  btts: [],
  totals: [
    { book: "Test", prio: 1, line: 200.5, over: 1.9, under: 1.9 },
    { book: "Test", prio: 1, line: 210.5, over: 1.8, under: 2 },
    { book: "Test", prio: 1, line: 220.5, over: 1.7, under: 2.1 },
  ],
  hcps: [
    { book: "Test", prio: 1, line: 3.5, h: 1.7, a: 2.2 },
    { book: "Test", prio: 1, line: 7.5, h: 1.5, a: 2.5 },
  ],
};

const enrich = {
  at: NOW,
  home,
  away,
  h2h: [],
  odds,
  injuries: null,
  injurySource: { name: "test", status: "ok" },
} as Enrich;

let display: NonNullable<Pick["recs"]> = [];
const pick = predict(event, enrich, freshModel(), NOW, (recs) => {
  display = recs;
});
assert.ok(pick, "the fixture should have a main prediction");
assert.equal(display.length, 4, "a normal event should expose four model assessments");
assert.ok(display.every((rec, i) => i === 0 || display[i - 1].p >= rec.p), "assessments must be sorted by our probability");
assert.equal(new Set(display.map((rec) => `${rec.market}:${rec.sel}:${rec.line}:${rec.unit ?? ""}`)).size, display.length);
assert.ok(display.every((rec) => Number.isFinite(rec.p) && rec.p > 0 && rec.p < 1), "display assessments must contain real model probabilities");

// Если главный прогноз не проходит строгий отбор, display-список всё равно
// остаётся доступен, но не создаёт главную ставку.
let displayWithoutMain: NonNullable<Pick["recs"]> = [];
const balanced = (prefix: string, homeSide: boolean) =>
  [0, 1, 2, 3, 4].map((i) => ({
    ...game(`${prefix}-${i}`, NOW - (i + 1) * DAY, 100, 100, homeSide),
    r: "D" as const,
  }));
const noMainEnrich = {
  ...enrich,
  home: balanced("balanced-home", true),
  away: balanced("balanced-away", false),
  odds: {
    ...odds,
    books: [{ book: "Test", prio: 1, h: 1.2, d: null, a: 1.2 }],
    totals: [],
    hcps: [],
  },
} as Enrich;
const noMainPick = predict({ ...event, key: "display-recommendations-no-main" }, noMainEnrich, freshModel(), NOW, (recs) => {
  displayWithoutMain = recs;
});
assert.equal(noMainPick, null, "balanced low-probability markets must not create a main pick");
assert.ok(displayWithoutMain.length > 0, "display estimates must survive an empty main-pick pool");

// Чистая линияブックマークа без формы/рейтинга не превращается в выдуманную
// модельную уверенность.
let quoteOnlyDisplay: NonNullable<Pick["recs"]> = [];
const quoteOnlyPick = predict(
  { ...event, key: "quote-only" },
  { ...enrich, home: [], away: [], h2h: [], odds },
  freshModel(),
  NOW,
  (recs) => {
    quoteOnlyDisplay = recs;
  },
);
assert.equal(quoteOnlyPick, null);
assert.deepEqual(quoteOnlyDisplay, [], "quote-only events must not invent model confidence");

console.log("model display recommendations: ok");
