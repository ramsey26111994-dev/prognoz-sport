import assert from "node:assert/strict";
import { analyzeWeakMatchup, freshModel, predict } from "../src/lib/model";
import type { Enrich, EvFull, Game } from "../src/lib/types";

const DAY = 86_400_000;
const now = Date.now();
const future = now + 3 * DAY;

const game = (id: string, ts: number, gf: number, ga: number, home = true): Game => ({
  id,
  ts,
  opp: "Opponent",
  oppLogo: null,
  home,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "Test",
});

const form = (prefix: string, scores: [number, number][]): Game[] =>
  scores.map(([gf, ga], index) => game(`${prefix}-${index}`, future - (index + 1) * DAY, gf, ga, index % 2 === 0));

const event = (overrides: Partial<EvFull> = {}): EvFull =>
  ({
    key: "weak-volleyball",
    kind: "sport",
    cat: "volleyball",
    sport: "volleyball",
    league: "Test League",
    country: "Test",
    home: "Home",
    away: "Away",
    ts: future,
    state: "pre",
    status: "Not started",
    hs: null,
    as: null,
    bo: 5,
    source: "Flashscore",
    ...overrides,
  }) as EvFull;

const standing = {
  hPos: 13,
  aPos: 14,
  hWinPct: 5 / 15,
  aWinPct: 4 / 15,
  hStreak: 0,
  aStreak: 0,
};

const lowHome = form("home-low", [[0, 2], [1, 2], [0, 2], [1, 2], [0, 2]]);
const lowAway = form("away-low", [[0, 2], [1, 2], [0, 2], [1, 2], [0, 2]]);
const lowAnalysis = analyzeWeakMatchup(event(), lowHome, lowAway, [], standing, now);
assert.equal(lowAnalysis.active, true, "two weak sides without an edge should activate the guard");
assert.ok(lowAnalysis.expectedTotal != null && lowAnalysis.expectedTotal < 3.5);
assert.ok((lowAnalysis.probability(3.5) ?? 0) < 0.5, "low scoring should favor under");

const highHome = form("home-high", [[3, 2], [3, 1], [3, 2], [3, 1], [3, 2]]);
const highAway = form("away-high", [[3, 2], [3, 1], [3, 2], [3, 1], [3, 2]]);
const highAnalysis = analyzeWeakMatchup(event(), highHome, highAway, [], standing, now);
assert.equal(highAnalysis.active, true);
assert.ok(highAnalysis.expectedTotal != null && highAnalysis.expectedTotal > 4);
assert.ok((highAnalysis.probability(3.5) ?? 0) > 0.5, "high scoring should favor over");

const clearStanding = { ...standing, hPos: 1, aPos: 16, hWinPct: 0.8, aWinPct: 0.2 };
assert.equal(
  analyzeWeakMatchup(event(), lowHome, lowAway, [], clearStanding, now).active,
  false,
  "a clear table advantage must disable the guard",
);
const clearH2h = [0, 1, 2].map((index) => game(`h2h-${index}`, future - (index + 1) * DAY, 3, 0, true));
assert.equal(
  analyzeWeakMatchup(event(), lowHome, lowAway, clearH2h, standing, now).active,
  false,
  "a clear H2H advantage must disable the guard",
);
assert.equal(
  analyzeWeakMatchup(event({ state: "post", ts: now - DAY }), lowHome, lowAway, [], standing, now).active,
  false,
  "retro calculations must not be changed",
);

// End-to-end selection: no handicap may leak into the main pick or recommendations.
const enrich = {
  at: now,
  home: lowHome,
  away: lowAway,
  h2h: [],
  odds: null,
  injuries: null,
  injurySource: { name: "test", status: "ok" },
  standing,
} as Enrich;
const pick = predict(event(), enrich, freshModel());
assert.ok(pick, "a calculated total or another non-handicap pick should remain available");
assert.notEqual(pick.market, "hcp", "weak-vs-weak must not select a handicap");
assert.equal(pick.market, "total", `the calculated total should be the fallback, got ${pick.label}`);
assert.equal(pick.sel, "under", "low recent scoring should select under");
assert.ok(!pick.recs?.some((rec) => rec.market === "hcp"), "handicaps must not leak into recommendations");
assert.ok(pick.factorDetails?.some((factor) => factor.name === "Форма и H2H для ТБ/ТМ"));
const highPick = predict(
  event({ key: "weak-volleyball-high" }),
  { ...enrich, home: highHome, away: highAway },
  freshModel(),
);
assert.equal(highPick?.market, "total");
assert.equal(highPick?.sel, "over", "high recent scoring should select over");

const bookmakerPick = predict(
  event({ key: "weak-volleyball-bookmaker" }),
  {
    ...enrich,
    odds: {
      books: [{ book: "Test", prio: 1, h: 2, d: null, a: 2 }],
      ot: [],
      dc: [],
      btts: [],
      totals: [
        { book: "Test", prio: 1, line: 3.5, over: 1.9, under: 1.9 },
        { book: "Test", prio: 1, line: 4.5, over: 1.8, under: 2 },
      ],
      hcps: [{ book: "Test", prio: 1, line: 1.5, h: 1.3, a: 3 }],
    },
  },
  freshModel(),
);
assert.ok(bookmakerPick, "a calculated total fallback should remain when no value pick is available");
assert.equal(bookmakerPick.market, "total");
assert.equal(bookmakerPick.sel, "under");
assert.ok(!bookmakerPick.recs?.some((rec) => rec.market === "hcp"));

const confidentModel = freshModel();
confidentModel.learned.statWeightByCat.volleyball = 1;
const confidentPick = predict(
  event({ key: "weak-volleyball-confident-other" }),
  {
    ...enrich,
    rating: { h: 2000, a: 1000 },
    odds: {
      books: [{ book: "Test", prio: 1, h: 1.5, d: null, a: 2.5 }],
      ot: [],
      dc: [],
      btts: [],
      totals: [{ book: "Test", prio: 1, line: 3.5, over: 1.9, under: 1.9 }],
      hcps: [{ book: "Test", prio: 1, line: 1.5, h: 1.3, a: 3 }],
    },
  },
  confidentModel,
);
assert.ok(confidentPick, "a confident non-total pick should remain available");
assert.equal(confidentPick.market, "ml", `a confident other market keeps priority over the total fallback: ${JSON.stringify({ label: confidentPick.label, p: confidentPick.p, published: confidentPick.published, edge: confidentPick.edge, ev: confidentPick.ev })}`);

// A bookmaker-only games line must not outrank the calculated set total:
// empirical recent/H2H scoring is intentionally not applied to games units.
const tennisGamesLinePick = predict(
  event({ key: "weak-tennis-games-line", cat: "tennis", sport: "tennis", bo: 5 }),
  {
    ...enrich,
    odds: {
      books: [{ book: "Test", prio: 1, h: 2, d: null, a: 2 }],
      ot: [],
      dc: [],
      btts: [],
      totals: [
        { book: "Test", prio: 1, line: 3.5, unit: "sets", over: 1.2, under: 3 },
        { book: "Test", prio: 1, line: 6.5, unit: "games", over: 1.2, under: 100 },
      ],
      hcps: [{ book: "Test", prio: 1, line: 1.5, h: 1.3, a: 3 }],
    },
  },
  freshModel(),
);
assert.ok(tennisGamesLinePick, "a calculated tennis set total should remain available");
assert.equal(tennisGamesLinePick.market, "total");
assert.equal(tennisGamesLinePick.unit, "sets", `a bookmaker-only games total must not replace the calculated set total: ${JSON.stringify(tennisGamesLinePick)}`);
assert.equal(tennisGamesLinePick.sel, "under");
assert.equal(tennisGamesLinePick.published, false, "the calculated fallback must not enter the bank or statistics");
assert.equal(tennisGamesLinePick.lowConf, true, `the calculated fallback must remain display-only when it is below the main pool threshold: ${JSON.stringify({ p: tennisGamesLinePick.p, published: tennisGamesLinePick.published, lowConf: tennisGamesLinePick.lowConf })}`);

console.log("weak matchup regressions: ok");
