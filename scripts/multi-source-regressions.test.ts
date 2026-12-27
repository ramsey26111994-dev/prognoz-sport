import assert from "node:assert/strict";
import type { EvFull } from "../src/lib/types";
import { sportScoreH2HToGames } from "../src/lib/sportscore";
import { isGenericTennisTournamentLabel, tennisTournamentLabelsCompatible } from "../src/lib/tennisTournament";
import {
  alignCombinedSportScoreMatch,
  applyCombinedSportScoreMetadata,
  archiveEventForm,
  combinedTeamNameMatch,
  fetchCombinedSportScoreFallback,
  hasSportScoreFallbackContext,
  shouldKeepSportScoreFallback,
  sportScoreEventSport,
} from "../src/lib/multiSourceFallback";

async function main() {
const NOW = Date.parse("2026-12-23T12:00:00Z");
const event = (overrides: Partial<EvFull> = {}): EvFull =>
  ({
    key: "fs-football-1",
    kind: "sport",
    cat: "football",
    sport: "football",
    league: "Premier League",
    home: "Arsenal",
    away: "Chelsea",
    ts: NOW + 6 * 3_600_000,
    state: "pre",
    source: "Flashscore",
    ...overrides,
  }) as EvFull;

assert.equal(sportScoreEventSport(event()), "football");
assert.equal(sportScoreEventSport(event({ cat: "basketball", sport: "basketball" })), "basketball");
assert.equal(sportScoreEventSport(event({ cat: "tennis", sport: "tennis" })), "tennis");
assert.equal(sportScoreEventSport(event({ cat: "hockey", sport: "ice-hockey" })), null);
assert.equal(sportScoreEventSport(event({ cat: "volleyball", sport: "volleyball" })), null);
assert.equal(sportScoreEventSport(event({ cat: "esports", kind: "esport" })), null);
assert.equal(combinedTeamNameMatch("man-utd", "Manchester United"), true);
assert.equal(combinedTeamNameMatch("los-angeles-lakers", "LA Lakers"), true);
assert.equal(combinedTeamNameMatch("j-sinner", "Jannik Sinner"), true);
assert.equal(combinedTeamNameMatch("Manchester City", "Manchester United"), false);
assert.equal(combinedTeamNameMatch("---", "___"), false);
const aliasH2H = {
  matches: [
    {
      id: "alias-h2h",
      home: "Manchester United",
      away: "Chelsea",
      home_slug: "manchester-united",
      away_slug: "chelsea",
      time: new Date(NOW - 86_400_000).toISOString(),
      status: "finished",
      home_score: 2,
      away_score: 1,
    },
  ],
};
assert.equal(sportScoreH2HToGames(aliasH2H, "man-utd", "chelsea", NOW, combinedTeamNameMatch).length, 1);

const football = event({
  ref: { id: "fs-1", h: "Arsenal", a: "Chelsea", stage: "premier-league", tour: "", url: "https://flashscore.test/match", hs: "Arsenal", as: "Chelsea" },
});
const reversedFootball = {
  id: "ss-football-1",
  sport: "football",
  home: "Chelsea",
  away: "Arsenal",
  home_slug: "chelsea",
  away_slug: "arsenal",
  time: new Date(football.ts).toISOString(),
  competition: "England Premier League",
  status: "upcoming",
};
const footballAlignment = alignCombinedSportScoreMatch(reversedFootball, football);
assert.ok(footballAlignment, "football teams are aligned even when provider sides are reversed");
assert.equal(footballAlignment.flip, true);
const wrongClubEvent = event({ home: "Manchester City", away: "Chelsea", league: "Premier League" });
assert.equal(
  alignCombinedSportScoreMatch(
    { ...reversedFootball, home: "Manchester United", away: "Chelsea", home_slug: "manchester-united", away_slug: "chelsea" },
    wrongClubEvent,
  ),
  null,
  "a shared club token never aligns different clubs",
);
assert.equal(
  alignCombinedSportScoreMatch(
    { ...reversedFootball, id: undefined },
    { ...football, sportScoreId: "expected-match" },
  ),
  null,
  "a known provider id is never replaced by a name-only match",
);
assert.equal(
  alignCombinedSportScoreMatch(
    { ...reversedFootball, id: "different-match" },
    { ...football, sportScoreId: "expected-match" },
  ),
  null,
);
const metadata = applyCombinedSportScoreMetadata(football, reversedFootball, footballAlignment);
assert.ok(metadata);
assert.equal(metadata.sportScoreId, "ss-football-1");
assert.equal(metadata.source, football.source);
assert.equal(metadata.ref, football.ref);
assert.equal(metadata.state, football.state);
assert.equal(football.sportScoreId, undefined, "metadata merge does not mutate the input event");
const alreadyIdentified = { ...football, sportScoreId: "ss-football-1", homeLogo: null, awayLogo: null };
assert.ok(applyCombinedSportScoreMetadata(alreadyIdentified, reversedFootball, footballAlignment)?.fallbackNote?.includes("SportScore"));
const placeholderWithProviderPhoto = applyCombinedSportScoreMetadata(
  { ...alreadyIdentified, homeLogo: "data:image/svg+xml;utf8,placeholder", awayLogo: "https://img.test/existing.png" },
  {
    ...reversedFootball,
    home_logo: "https://img.thesports.com/v2/team/chelsea.png",
    away_logo: "https://img.thesports.com/v2/team/arsenal.png",
  },
  footballAlignment,
);
assert.equal(placeholderWithProviderPhoto?.homeLogo, "https://img.thesports.com/v2/team/arsenal.png");
assert.equal(placeholderWithProviderPhoto?.awayLogo, "https://img.test/existing.png");

const basketball = event({ cat: "basketball", sport: "basketball", league: "NBA", home: "LA Lakers", away: "Boston Celtics" });
const basketballMatch = {
  id: "ss-basketball-1",
  sport: "basketball",
  home: "LA Lakers",
  away: "Boston Celtics",
  home_slug: "la-lakers",
  away_slug: "boston-celtics",
  time: new Date(basketball.ts).toISOString(),
  competition: "NBA",
  status: "upcoming",
};
assert.equal(alignCombinedSportScoreMatch(basketballMatch, basketball)?.flip, false);
assert.equal(alignCombinedSportScoreMatch({ ...basketballMatch, sport: "hockey" }, basketball), null);
assert.equal(alignCombinedSportScoreMatch({ ...basketballMatch, competition: "Champions League" }, { ...basketball, league: "Europa League" }), null);
assert.equal(
  alignCombinedSportScoreMatch({ ...reversedFootball, competition: undefined }, football),
  null,
  "a missing provider tournament never makes a name-only match safe",
);
assert.equal(
  alignCombinedSportScoreMatch(reversedFootball, { ...football, league: "", ref: undefined }),
  null,
  "a missing app tournament never makes a name-only match safe",
);
assert.equal(alignCombinedSportScoreMatch({ ...basketballMatch, time: new Date(basketball.ts + 13 * 3_600_000).toISOString() }, basketball), null);
assert.ok(
  alignCombinedSportScoreMatch(
    { ...reversedFootball, competition: "Completely Different League" },
    { ...football, sportScoreId: "ss-football-1" },
  ),
  "an exact provider id remains authoritative when league labels differ",
);

const tennisEvent = event({ cat: "tennis", sport: "tennis", league: "ATP", home: "Jannik Sinner", away: "Carlos Alcaraz" });
const tennisMatch = {
  id: "ss-tennis-1",
  sport: "tennis",
  home: "J. Sinner",
  away: "C. Alcaraz",
  home_slug: "j-sinner",
  away_slug: "c-alcaraz",
  time: new Date(tennisEvent.ts).toISOString(),
  competition: "ATP",
  status: "upcoming",
};
assert.ok(alignCombinedSportScoreMatch(tennisMatch, tennisEvent), "tennis initials still align with full player names");

const ownTennis = {
  ...tennisEvent,
  key: "ss-tennis-own",
  source: "SportScore",
  sportScoreId: "ss-tennis-1",
  state: "pre",
  status: "Not started",
  hs: null,
  as: null,
} as EvFull;
const cancelledTennisMatch = { ...tennisMatch, status: "cancelled", status_text: "Canceled" };
const ownTennisAlignment = alignCombinedSportScoreMatch(cancelledTennisMatch, ownTennis);
assert.ok(ownTennisAlignment);
const ownCancelled = applyCombinedSportScoreMetadata(ownTennis, cancelledTennisMatch, ownTennisAlignment, NOW);
assert.equal(ownCancelled?.state, "off");
assert.equal(ownCancelled?.status, "Canceled");
assert.deepEqual([ownCancelled?.hs, ownCancelled?.as], [null, null]);
const ownCancelledWithoutAlignment = applyCombinedSportScoreMetadata(ownTennis, cancelledTennisMatch, null, NOW);
assert.equal(ownCancelledWithoutAlignment?.state, "off", "an explicitly identified cancelled row is safe without name alignment");
const primaryCancelled = applyCombinedSportScoreMetadata(tennisEvent, cancelledTennisMatch, ownTennisAlignment, NOW);
assert.equal(primaryCancelled?.state, "pre", "combined metadata must not change a primary event state");
assert.equal(primaryCancelled?.status, tennisEvent.status);

const emptyStateRefresh = { home: [], away: [], h2h: [], odds: null };
assert.equal(
  shouldKeepSportScoreFallback(emptyStateRefresh, true),
  true,
  "a state-only cancelled/finished response must survive the empty-data gate",
);
assert.equal(shouldKeepSportScoreFallback(emptyStateRefresh, false), false);
assert.equal(shouldKeepSportScoreFallback(null, true), false);

// Tennis providers use different display labels for the same tournament. The
// relaxed label comparison still requires both players and a nearby start.
assert.equal(tennisTournamentLabelsCompatible("M15 Bali Singles", "M15 Bali 5"), true);
assert.equal(tennisTournamentLabelsCompatible("W15 Antalya Singles", "W15 Antalya 13 (Turkey), clay"), true);
assert.equal(tennisTournamentLabelsCompatible("M15 Bali Doubles", "M15 Bali Singles"), false);
assert.equal(tennisTournamentLabelsCompatible("W15 Antalya 11", "W15 Antalya 12"), false);
assert.equal(tennisTournamentLabelsCompatible("M15 Bali Women Singles", "M15 Bali Men Singles"), false);
assert.equal(isGenericTennisTournamentLabel("Tennis"), true);
assert.equal(isGenericTennisTournamentLabel("Теннис"), true);
assert.equal(tennisTournamentLabelsCompatible("Tennis", "Tennis"), false, "a sport name is not a tournament identity");
const fallbackTennisEvent = event({
  cat: "tennis",
  sport: "tennis",
  league: "M15 Bali 5",
  home: "Ryuki Matsuda",
  away: "Thijs Boogaard",
  ts: Date.parse("2026-12-26T02:00:00Z"),
});
const fallbackTennisMatch = {
  id: undefined,
  sport: "tennis",
  home: "Ryuki Matsuda",
  away: "Thijs Boogaard",
  home_slug: "ryuki-matsuda",
  away_slug: "thijs-boogaard",
  time: "2026-12-26T02:00:00+00:00",
  competition: "M15 Bali Singles",
  status: "upcoming",
  url: "/tennis/match/ryuki-matsuda-vs-thijs-boogaard/",
};
assert.ok(alignCombinedSportScoreMatch(fallbackTennisMatch, fallbackTennisEvent));
assert.equal(
  alignCombinedSportScoreMatch(
    { ...fallbackTennisMatch, competition: "Tennis" },
    { ...fallbackTennisEvent, league: "Tennis" },
  ),
  null,
  "generic tennis labels cannot bypass tournament alignment",
);
assert.equal(
  alignCombinedSportScoreMatch({ ...fallbackTennisMatch, competition: "M15 Bali 6" }, fallbackTennisEvent),
  null,
  "different explicit tournament editions never align",
);
assert.equal(
  alignCombinedSportScoreMatch(
    { ...fallbackTennisMatch, competition: "M15 Bali Doubles" },
    { ...fallbackTennisEvent, league: "M15 Bali Singles" },
  ),
  null,
  "singles and doubles remain distinct",
);

const past = event({
  key: "fs-football-old-1",
  state: "post",
  ts: NOW - 2 * 86_400_000,
  hs: 2,
  as: 1,
});
const reversePast = event({
  key: "fs-football-old-2",
  state: "post",
  ts: NOW - 4 * 86_400_000,
  home: "Chelsea",
  away: "Arsenal",
  hs: 0,
  as: 3,
});
const future = event({ key: "fs-football-future", state: "post", ts: NOW + 86_400_000, hs: 9, as: 9 });
const archive = archiveEventForm([past, reversePast, future], football);
assert.equal(archive.found, true);
assert.equal(archive.home.length, 2);
assert.equal(archive.away.length, 2);
assert.equal(archive.h2h.length, 2);
assert.deepEqual(
  archive.home.map((game) => [game.home, game.gf, game.ga]),
  [
    [true, 2, 1],
    [false, 3, 0],
  ],
);
assert.ok(!archive.home.some((game) => game.ts === future.ts), "future events never enter form");
assert.equal(archiveEventForm([{ ...past, key: "ss-old", source: "SportScore" }], football).found, false, "SportScore never enters the model archive indirectly");

const aliasCurrent = event({ key: "fs-football-alias-current", home: "Man Utd", away: "Arsenal" });
const aliasPast = event({ key: "fs-football-alias-old", state: "post", ts: NOW - 86_400_000, home: "Manchester United", away: "Chelsea", hs: 1, as: 0 });
assert.equal(archiveEventForm([aliasPast], aliasCurrent).home.length, 1, "common team aliases are reconciled");
const misleadingCurrent = event({ key: "fs-football-misleading-current", home: "Manchester United", away: "Arsenal" });
const misleadingPast = event({ key: "fs-football-misleading-old", state: "post", ts: NOW - 86_400_000, home: "Manchester City", away: "Chelsea", hs: 4, as: 0 });
assert.equal(archiveEventForm([misleadingPast], misleadingCurrent).found, false, "different clubs with a shared token are not mixed");

const esportsPast = event({
  key: "od-old-1",
  kind: "esport",
  cat: "esports",
  game: "dota2",
  home: "Team A",
  away: "Team B",
  state: "post",
  ts: NOW - 86_400_000,
  hs: 2,
  as: 1,
});
const esportsCurrent = event({ key: "lp-current", kind: "esport", cat: "esports", game: "dota2", home: "Team A", away: "Team B" });
const esportsArchive = archiveEventForm([esportsPast], esportsCurrent);
assert.equal(esportsArchive.found, true);
assert.equal(esportsArchive.home[0].gf, 2);
assert.equal(esportsArchive.away[0].gf, 1);
assert.equal(esportsArchive.h2h.length, 1);
assert.equal(
  archiveEventForm([{ ...esportsPast, game: undefined }], { ...esportsCurrent, game: undefined }).found,
  false,
  "esports without a game identifier never mix unrelated disciplines",
);

assert.equal(hasSportScoreFallbackContext(event()), false, "an event without ref or selector has no search context");
assert.equal(hasSportScoreFallbackContext(event({ sportScoreId: "ss-1" })), true);
assert.equal(
  hasSportScoreFallbackContext(event({ cat: "tennis", sport: "tennis", source: "LiveTennisAPI" })),
  true,
  "API-only tennis may use a bounded aligned search",
);
assert.equal(
  hasSportScoreFallbackContext(event({ source: "LiveTennisAPI" })),
  false,
  "the API-only exception does not broaden other sports",
);
assert.equal(
  await fetchCombinedSportScoreFallback(event()),
  null,
  "no-context events fail closed without a fixture-date request",
);

const hockey = event({ cat: "hockey", sport: "ice-hockey" });
assert.equal(await fetchCombinedSportScoreFallback(hockey), null, "unsupported sports fail closed without a network request");
assert.deepEqual(archiveEventForm([], hockey), { home: [], away: [], h2h: [], found: false });

console.log("multi-source regressions: ok");
}

void main();
