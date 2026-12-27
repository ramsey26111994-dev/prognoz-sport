import assert from "node:assert/strict";
import type { EvFull, Odds } from "../src/lib/types";
import { alignSportScoreMatch, applySportScoreMetadata, flipSportScoreIncidents, flipSportScoreOdds, flipSportScoreStats, usesSportScoreEnrich } from "../src/lib/sportscoreFallback";
import { tennisFaces } from "../src/lib/eventPresentation";
import { dayOf } from "../src/lib/eventTiming";
import { eventDisplayOdds, hasOddsLines, mergeOdds } from "../src/lib/odds";
import {
  SPORTSCORE_ATTRIBUTION_TEXT,
  SPORTSCORE_ATTRIBUTION_URL,
  SportScoreQuota,
  SportScoreUnsupportedSportError,
  assertSportScoreSport,
  fillSportScoreOdds,
  isSportScoreSport,
  selectSportScoreTable,
  sportScoreH2HToGames,
  sportScoreIncidents,
  sportScoreMatchId,
  sportScoreMatchSlug,
  sportScoreMatchToEvent,
  sportScoreMatchToGame,
  sportScoreOddsToOdds,
  sportScoreStandingGroups,
  sportScoreState,
  sportScoreStats,
  sportScoreSourceTag,
} from "../src/lib/sportscore";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const finishedTennis = {
  id: "tennis-match-1",
  sport: "tennis",
  home: "Taylor Fritz",
  away: "Thiago Agustin Tirante",
  home_slug: "taylor-fritz",
  away_slug: "thiago-agustin-tirante",
  home_score: "2",
  away_score: "1",
  status: "finished",
  status_text: "Ended",
  time: "2026-11-14T12:00:00+00:00",
  competition: "ATP Stockholm, Sweden Men Singles",
  competition_slug: "atp-stockholm-sweden-men-singles",
  country: "Sweden",
  best_of: 3,
  url: "/tennis/match/thiago-agustin-tirante-vs-taylor-fritz/pxwrxjf0e5zomyk/",
  home_logo: "https://img.thesports.com/v2/team/home.png",
  away_logo: "not-a-url",
};

const tennisEvent = sportScoreMatchToEvent(finishedTennis, NOW);
assert.ok(tennisEvent);
assert.equal(tennisEvent.key, "ss:tennis:tennis-match-1");
assert.equal(tennisEvent.cat, "tennis");
assert.equal(tennisEvent.hs, 2, "string scores are numbers after parsing");
assert.equal(tennisEvent.as, 1);
assert.equal(tennisEvent.state, "post");
assert.equal(tennisEvent.source, "SportScore");
assert.equal(tennisEvent.ref, undefined, "SportScore id must not be sent to Flashscore");
assert.equal(tennisEvent.line, undefined, "fallback must not create/overwrite a line");
assert.deepEqual(tennisEvent.reg, [2, 1]);
assert.equal(tennisEvent.homeLogo, "https://img.thesports.com/v2/team/home.png");
assert.equal(tennisEvent.awayLogo, null);

// Sanitization must not throw away a real SportScore photo in favor of the
// neutral tour badge. Flashscore retains its ranks/flag fallback policy.
const sportScorePhotoEvent = {
  ...tennisEvent!,
  source: "SportScore",
  ranks: null,
  homeLogo: "https://img.thesports.com/v2/team/home.png",
  homeFlag: null,
  awayLogo: null,
  awayFlag: "https://flagcdn.com/w40/fr.png",
};
tennisFaces(sportScorePhotoEvent);
assert.equal(sportScorePhotoEvent.homeLogo, "https://img.thesports.com/v2/team/home.png");
assert.equal(sportScorePhotoEvent.awayLogo, "https://flagcdn.com/w40/fr.png");
const placeholderPhotoEvent = {
  ...sportScorePhotoEvent,
  homeLogo: "data:image/svg+xml;utf8,placeholder",
  homeFlag: "https://flagcdn.com/w40/de.png",
};
tennisFaces(placeholderPhotoEvent);
assert.equal(placeholderPhotoEvent.homeLogo, "https://flagcdn.com/w40/de.png");
const flashscorePhotoEvent = {
  ...sportScorePhotoEvent,
  source: "Flashscore",
  homeLogo: "https://static.flashscore.com/res/image/data/transparent.png",
  homeFlag: "https://flagcdn.com/w40/de.png",
};
tennisFaces(flashscorePhotoEvent);
assert.equal(flashscorePhotoEvent.homeLogo, "https://flagcdn.com/w40/de.png");

const urlOnlyTennis = { ...finishedTennis, id: undefined, slug: undefined };
assert.equal(sportScoreMatchId(urlOnlyTennis), "pxwrxjf0e5zomyk");
assert.equal(sportScoreMatchSlug(urlOnlyTennis), "thiago-agustin-tirante-vs-taylor-fritz");

// Real fixture/team/H2H rows can contain only a -vs- slug and no id. Use a
// local, timestamped key for those rows without claiming a provider id.
const slugOnlyTennis = {
  ...finishedTennis,
  id: undefined,
  url: "/tennis/match/thiago-agustin-tirante-vs-taylor-fritz/",
};
const slugOnlyTs = Date.parse(slugOnlyTennis.time);
const slugOnlyEvent = sportScoreMatchToEvent(slugOnlyTennis, NOW);
assert.ok(slugOnlyEvent);
assert.equal(slugOnlyEvent.sportScoreId, undefined);
assert.equal(slugOnlyEvent.sportScoreSlug, "thiago-agustin-tirante-vs-taylor-fritz");
assert.equal(slugOnlyEvent.key, `ss:tennis:slug:thiago-agustin-tirante-vs-taylor-fritz:${slugOnlyTs}`);
const slugOnlyGame = sportScoreMatchToGame(slugOnlyTennis, "home", NOW);
assert.ok(slugOnlyGame);
assert.equal(slugOnlyGame.id, `ss:slug:thiago-agustin-tirante-vs-taylor-fritz:${slugOnlyTs}`);
assert.deepEqual([slugOnlyGame.gf, slugOnlyGame.ga, slugOnlyGame.r], [2, 1, "W"]);
assert.equal(sportScoreH2HToGames({ matches: [slugOnlyTennis] }, "taylor-fritz", "thiago-agustin-tirante", NOW).length, 1);
const laterSlugOnlyGame = sportScoreMatchToGame({ ...slugOnlyTennis, time: "2026-11-15T12:00:00+00:00" }, "home", NOW);
assert.ok(laterSlugOnlyGame);
assert.notEqual(laterSlugOnlyGame.id, slugOnlyGame.id, "repeated meetings must not share a local key");
assert.equal(
  sportScoreMatchToEvent({ ...slugOnlyTennis, url: undefined }, NOW),
  null,
  "a row without either a provider id or a match slug is not identifiable",
);

// The list envelope does not repeat sport on every row; the explicit sport
// argument is the fallback when the row itself has no sport field.
const withoutSport = { ...finishedTennis, sport: undefined, id: "tennis-match-2" };
assert.equal(sportScoreMatchToEvent(withoutSport, NOW, "tennis")?.cat, "tennis");
assert.equal(sportScoreMatchToEvent(withoutSport, NOW), null, "missing sport is not guessed as football");
assert.equal(sportScoreState("unknown", NOW - 1000, NOW), null, "unknown past status is not a fabricated result");
assert.equal(sportScoreState("upcoming", NOW + 1000, NOW), "pre");
assert.equal(sportScoreState("cancelled", NOW - 1000, NOW), "off");

// H2H can return the current team as away; scores and perspective must flip.
const h2h = {
  matches: [
    {
      ...finishedTennis,
      id: "h2h-1",
      home: "Thiago Agustin Tirante",
      away: "Taylor Fritz",
      home_slug: "thiago-agustin-tirante",
      away_slug: "taylor-fritz",
      home_score: "1",
      away_score: "2",
    },
  ],
};
const h2hGames = sportScoreH2HToGames(h2h, "taylor-fritz", "thiago-agustin-tirante");
assert.equal(h2hGames.length, 1);
assert.equal(h2hGames[0].home, false);
assert.deepEqual([h2hGames[0].gf, h2hGames[0].ga], [2, 1]);
assert.equal(h2hGames[0].r, "W");
assert.equal(sportScoreH2HToGames(h2h, "other-player", "thiago-agustin-tirante").length, 0);

const table = sportScoreStandingGroups({
  tables: [
    {
      group: "Main",
      rows: [
        { pos: 1, team: "Arsenal", team_slug: "arsenal", team_logo: "https://img.thesports.com/football/team/a.png", p: 16, w: 11, d: 4, l: 1, gf: 28, ga: 14, pts: 37 },
        { pos: 2, team: "Chelsea", team_slug: "chelsea", p: 16, w: 7, d: 2, l: 7, gf: 30, ga: 29, pts: 23 },
      ],
    },
  ],
});
assert.equal(table[0].rows[0].goals, "28:14");
assert.deepEqual(selectSportScoreTable(table, "arsenal", "chelsea"), table[0].rows);
assert.equal(selectSportScoreTable(table, "arsenal", "unknown"), null);

const detail = {
  match: {
    stats: [{ label: "Ball Possession", home: 44, away: 56, suffix: "%" }],
    incidents: [{ side: "away", time: 69, type: "Yellow card", player: "" }],
    odds: {
      markets: [
        {
          key: "1x2",
          type: "3way",
          rows: [
            { company: "Bet365", home: 3.4, draw: 3.4, away: 1.95, open_home: 0.8, open_draw: 26, open_away: 1.01 },
            { company: "SportScore AI Predictor", home: 2.1, draw: 3.1, away: 3.4 },
          ],
        },
        { key: "ou", type: "ou", rows: [{ company: "Bet365", line: "2.5", over: 1.8, under: 2.0 }] },
        { key: "corners", type: "ou", rows: [{ company: "Bet365", line: "8.5", over: 1.8, under: 1.9 }] },
      ],
    },
  },
};
assert.deepEqual(sportScoreStats(detail)[0], { label: "Ball Possession", h: "44", a: "56", hv: 44, av: 56 });
const tennisDetail = {
  match: {
    stats: [],
    tennis_stats: [
      { label: "Aces", home: "2", away: "0" },
      { label: "1st serve %", home: "52%", away: "63%", home_pct: 44, away_pct: 56 },
    ],
  },
};
assert.deepEqual(sportScoreStats(tennisDetail), [
  { label: "Aces", h: "2", a: "0", hv: 2, av: 0 },
  { label: "1st serve %", h: "52%", a: "63%", hv: 52, av: 63 },
]);
assert.equal(
  sportScoreStats({ match: { ...tennisDetail.match, stats: [{ label: "Generic", home: 1, away: 2 }] } })[0].label,
  "Generic",
  "generic stats keep priority when both protocol arrays are present",
);
assert.deepEqual(sportScoreIncidents(detail), [{ side: 2, min: "69", type: "Yellow card", name: "" }]);
const parsedOdds = sportScoreOddsToOdds(detail);
assert.ok(parsedOdds);
assert.equal(parsedOdds.books.length, 1, "AI predictor is not a bookmaker");
assert.equal(parsedOdds.books[0].book, "bet365");
assert.equal(parsedOdds.books[0].openH, null, "invalid decimal odds are not opening lines");
assert.equal(parsedOdds.totals.length, 1, "corners must not be mixed into goal totals");
assert.equal(parsedOdds.totals[0].line, 2.5);
const twoWay = sportScoreOddsToOdds({
  match: { odds: { markets: [{ key: "ml", type: "2way", rows: [{ company: "BET365", home: 1.02, away: 17 }] }] } },
});
assert.equal(twoWay?.books[0].d, null);

const empty: Odds = { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] };
assert.equal(fillSportScoreOdds(empty, parsedOdds), parsedOdds);
assert.equal(fillSportScoreOdds(parsedOdds, empty), parsedOdds, "primary line is never replaced");
assert.equal(usesSportScoreEnrich({ odds: null }), false);
assert.equal(usesSportScoreEnrich({ odds: null, formChecks: [{ name: "SportScore · теннис", status: "error" }] }), false);
assert.equal(usesSportScoreEnrich({ odds: null, formChecks: [{ name: "SportScore · теннис", status: "ok" }] }), true);
assert.equal(usesSportScoreEnrich({ odds: parsedOdds }), true, "fallback odds also block model recalculation");

const primaryOdds: Odds = {
  books: [{ book: "bet365", prio: 1, h: 2.1, d: null, a: 3.2 }],
  ot: [], dc: [], btts: [], totals: [], hcps: [],
  source: { name: "Flashscore", status: "ok" },
};
const supplementalOdds: Odds = {
  books: [{ book: "Pinnacle", prio: 8, h: 2.0, d: null, a: 3.4 }],
  ot: [], dc: [], btts: [], totals: [], hcps: [],
  source: { name: "SportScore", status: "fallback" },
};
const mergedOdds = mergeOdds(primaryOdds, supplementalOdds);
assert.ok(mergedOdds);
assert.equal(mergedOdds.books.length, 2, "SportScore adds another real bookmaker instead of replacing the primary line");
assert.equal(mergedOdds.books[0].book, "bet365", "primary bookmaker priority is retained");
assert.equal(hasOddsLines(mergedOdds), true);
assert.equal(hasOddsLines({ books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] }), false);
assert.equal(
  eventDisplayOdds({ odds: mergedOdds, sportScoreOdds: supplementalOdds, oddsChecks: [] }),
  mergedOdds,
  "an already combined display line is not merged and attributed twice",
);
const partialDisplay = eventDisplayOdds({ odds: primaryOdds, sportScoreOdds: supplementalOdds, oddsChecks: [] });
assert.equal(partialDisplay?.books.length, 2, "partial cache payloads still receive the SportScore supplement");
assert.equal(partialDisplay?.source?.name.includes("SportScore + SportScore"), false);
assert.equal(
  eventDisplayOdds({
    odds: null,
    sportScoreOdds: supplementalOdds,
    oddsChecks: [{ name: "SportScore · котировки · Теннис", status: "ok" as const }],
  })?.books[0].book,
  "Pinnacle",
  "a success check never hides a separately cached SportScore line",
);
const supplementedEnrich = {
  odds: mergedOdds,
  modelOdds: primaryOdds,
  sportScoreOdds: supplementalOdds,
  oddsChecks: [{ name: "SportScore · котировки · Теннис", status: "ok" as const }],
};
assert.equal(
  usesSportScoreEnrich(supplementedEnrich),
  false,
  "a display-only SportScore supplement does not disable a prediction with a primary model line",
);
assert.equal(
  usesSportScoreEnrich({ ...supplementedEnrich, modelOdds: null }),
  true,
  "SportScore-only lines retain the conservative no-recalculation guard",
);
assert.equal(
  usesSportScoreEnrich({ ...supplementedEnrich, formChecks: [{ name: "SportScore · H2H", status: "ok" as const }] }),
  true,
  "SportScore form/H2H still follows the existing model guard",
);

assert.equal(isSportScoreSport("tennis"), true);
assert.equal(isSportScoreSport("ice-hockey"), false);
assert.equal(isSportScoreSport("hockey"), false);
assert.throws(() => assertSportScoreSport("hockey"), SportScoreUnsupportedSportError);
assert.equal(sportScoreSourceTag().note?.includes(SPORTSCORE_ATTRIBUTION_URL), true);
assert.equal(SPORTSCORE_ATTRIBUTION_TEXT, "Powered by SportScore");

// SportScore alignment is conservative and metadata never settles/recalculates
// an existing event, even when the fallback has a different score.
const appTennisEvent: EvFull = {
  ...tennisEvent!,
  key: "flashscore-tennis-1",
  sportScoreId: undefined,
  sportScoreSlug: undefined,
  sportScoreUrl: undefined,
  source: "Flashscore",
  state: "pre",
  ts: Date.parse("2026-12-23T18:00:00Z"),
  hs: null,
  as: null,
  league: "ATP Stockholm",
  ref: {
    id: "fs-tennis-id",
    h: "taylor-fritz",
    a: "thiago-agustin-tirante",
    stage: "stockholm",
    tour: "ATP",
    url: "https://flashscore.test/match",
    hs: "Taylor Fritz",
    as: "Thiago Agustin Tirante",
  },
};
const upcomingSportScore = {
  ...finishedTennis,
  id: "sportscore-upcoming-1",
  status: "upcoming",
  status_text: "Not started",
  time: "2026-12-23T18:00:00Z",
  home_score: null,
  away_score: null,
  competition: "ATP Stockholm",
};
const alignment = alignSportScoreMatch(upcomingSportScore, appTennisEvent);
assert.ok(alignment);
assert.equal(alignment.flip, false);
const reversed = {
  ...upcomingSportScore,
  home: finishedTennis.away,
  away: finishedTennis.home,
  home_slug: finishedTennis.away_slug,
  away_slug: finishedTennis.home_slug,
};
assert.equal(alignSportScoreMatch(reversed, appTennisEvent)?.flip, true);
assert.equal(alignSportScoreMatch({ ...upcomingSportScore, time: "2026-12-24T18:00:00Z" }, appTennisEvent), null);
assert.equal(
  alignSportScoreMatch({ ...upcomingSportScore, competition: undefined }, appTennisEvent),
  null,
  "name-only alignment requires a confirmed tournament",
);
assert.equal(
  alignSportScoreMatch(
    { ...upcomingSportScore, competition: "Tennis" },
    { ...appTennisEvent, league: "Tennis", ref: undefined },
  ),
  null,
  "generic tennis labels cannot bypass tournament alignment",
);
assert.ok(
  alignSportScoreMatch(
    { ...upcomingSportScore, competition: "A different display label" },
    { ...appTennisEvent, sportScoreId: "sportscore-upcoming-1" },
  ),
  "an exact provider id remains authoritative when labels differ",
);
assert.equal(
  alignSportScoreMatch({ ...upcomingSportScore, id: "different-match" }, { ...appTennisEvent, sportScoreId: "expected-match" }),
  null,
  "a different provider id must not be attached to an existing event",
);
assert.equal(
  alignSportScoreMatch({ ...upcomingSportScore, id: undefined }, { ...appTennisEvent, sportScoreId: "expected-match" }),
  null,
  "an id derived from the provider URL is also checked",
);
assert.equal(
  alignSportScoreMatch(
    { ...upcomingSportScore, id: undefined, url: "/tennis/match/thiago-agustin-tirante-vs-taylor-fritz/" },
    { ...appTennisEvent, sportScoreId: "expected-match" },
  ),
  null,
  "a slug-only row cannot replace a known provider id by names alone",
);

const liveSportScore = {
  ...upcomingSportScore,
  status: "live",
  status_text: "1st set",
  home_score: "2",
  away_score: "1",
};

// A SportScore-only row is its own primary source: unlike a Flashscore row, it
// must advance from upcoming to live/final/cancelled instead of staying frozen
// at the first "Not started" response.
const ownUpcoming = sportScoreMatchToEvent(upcomingSportScore, NOW);
assert.ok(ownUpcoming);
const ownLiveAlignment = alignSportScoreMatch(liveSportScore, ownUpcoming);
assert.ok(ownLiveAlignment);
const ownLive = applySportScoreMetadata(ownUpcoming, liveSportScore, ownLiveAlignment!, NOW);
assert.ok(ownLive);
assert.equal(ownLive.state, "in");
assert.equal(ownLive.status, "1st set");
assert.deepEqual([ownLive.hs, ownLive.as], [2, 1]);
const ownCancelledMatch = { ...upcomingSportScore, status: "cancelled", status_text: "Canceled" };
const ownCancelledAlignment = alignSportScoreMatch(ownCancelledMatch, ownUpcoming);
assert.ok(ownCancelledAlignment);
const ownCancelled = applySportScoreMetadata(ownUpcoming, ownCancelledMatch, ownCancelledAlignment!, NOW);
assert.ok(ownCancelled);
assert.equal(ownCancelled.state, "off");
assert.equal(ownCancelled.status, "Canceled");
assert.deepEqual([ownCancelled.hs, ownCancelled.as], [null, null]);
assert.equal(dayOf(ownCancelled, NOW), null, "cancelled events are hidden from Live/Today");
assert.equal(
  applySportScoreMetadata(ownLive, { ...liveSportScore, status: "upcoming", status_text: "Not started", home_score: null, away_score: null }, alignSportScoreMatch(liveSportScore, ownLive)!, NOW),
  null,
  "a delayed upcoming response cannot move a live event backwards",
);
const reversedLiveMatch = {
  ...liveSportScore,
  home: finishedTennis.away,
  away: finishedTennis.home,
  home_slug: finishedTennis.away_slug,
  away_slug: finishedTennis.home_slug,
  home_score: "1",
  away_score: "2",
};
const reversedLiveAlignment = alignSportScoreMatch(reversedLiveMatch, ownUpcoming);
assert.ok(reversedLiveAlignment);
const reversedLive = applySportScoreMetadata(ownUpcoming, reversedLiveMatch, reversedLiveAlignment!, NOW);
assert.ok(reversedLive);
assert.deepEqual([reversedLive.hs, reversedLive.as], [2, 1], "provider home/away reversal also flips the score");

const currentWithPrimaryData: EvFull = {
  ...appTennisEvent,
  state: "in",
  hs: 1,
  as: 0,
  line: { h: 1.8, d: null, a: 2.1, book: "bet365" },
};
const metadata = applySportScoreMetadata(currentWithPrimaryData, liveSportScore, alignment!);
assert.ok(metadata);
assert.equal(metadata.state, "in");
assert.deepEqual([metadata.hs, metadata.as], [1, 0], "fallback score must not replace primary score");
assert.equal(metadata.ref, currentWithPrimaryData.ref);
assert.deepEqual(metadata.line, currentWithPrimaryData.line);
assert.equal(metadata.sportScoreId, "sportscore-upcoming-1");
assert.equal(currentWithPrimaryData.sportScoreId, undefined, "metadata merge does not mutate input");

const savedPrediction = { label: "saved prediction" } as NonNullable<EvFull["pred"]>;
const postPrimary: EvFull = {
  ...currentWithPrimaryData,
  state: "post",
  hs: 2,
  as: 1,
  reg: [2, 1],
  pred: savedPrediction,
};
const postMetadata = applySportScoreMetadata(
  postPrimary,
  { ...liveSportScore, status: "finished", home_score: "0", away_score: "3" },
  alignment!,
);
assert.ok(postMetadata);
assert.equal(postMetadata.state, "post");
assert.deepEqual([postMetadata.hs, postMetadata.as, postMetadata.reg], [2, 1, [2, 1]]);
assert.equal(postMetadata.pred, savedPrediction, "settled/saved prediction is not recalculated");
assert.deepEqual(postMetadata.line, currentWithPrimaryData.line);
assert.equal(postMetadata.ref, currentWithPrimaryData.ref);

// A reversed SportScore fixture must be interpreted from the app's perspective.
const flippedOdds = flipSportScoreOdds(parsedOdds!);
assert.deepEqual(
  [flippedOdds.books[0].h, flippedOdds.books[0].a],
  [parsedOdds!.books[0].a, parsedOdds!.books[0].h],
);
assert.deepEqual(flippedOdds.totals, parsedOdds!.totals, "totals do not change sides");
assert.equal(parsedOdds!.books[0].h, 3.4, "flipping does not mutate the primary object");
const flippedStats = flipSportScoreStats(sportScoreStats(detail));
assert.deepEqual([flippedStats[0].h, flippedStats[0].a], ["56", "44"]);
assert.deepEqual(flipSportScoreIncidents(sportScoreIncidents(detail)), [{ side: 1, min: "69", type: "Yellow card", name: "" }]);
const reversedH2h = sportScoreH2HToGames(h2h, "thiago-agustin-tirante", "taylor-fritz");
assert.deepEqual([reversedH2h[0].gf, reversedH2h[0].ga, reversedH2h[0].r], [1, 2, "L"]);
assert.equal(reversedH2h[0].opp, "Taylor Fritz");

// Quota counts attempted calls, including refused ones, and resets by UTC day.
let now = NOW;
const quota = new SportScoreQuota({ total: 3, list: 2, detail: 1 }, () => now);
quota.claim("list");
quota.claim("list");
assert.throws(() => quota.claim("list"), /источник недоступен/);
assert.equal(quota.snapshot().calls, 3);
assert.equal(quota.snapshot().listCalls, 3);
now += 86_400_000;
quota.claim("detail");
assert.equal(quota.snapshot().calls, 1);
assert.equal(quota.snapshot().detailCalls, 1);

console.log("sportscore regressions: ok");
