import assert from "node:assert/strict";
import { dedupeEsportsEvents, esportsEventsMatch } from "../src/lib/esportsDedup";
import { LP_WIKIS, parseLiquipedia } from "../src/lib/esports";
import type { EvFull } from "../src/lib/types";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const event = (overrides: Partial<EvFull> = {}): EvFull =>
  ({
    key: "lp-dota2-old-team-a-team-b",
    kind: "esport",
    cat: "esports",
    game: "dota2",
    sport: "Dota 2",
    league: "CIS Battle 5",
    home: "Team A",
    away: "Team B",
    ts: NOW,
    state: "pre",
    source: "Liquipedia",
    hs: null,
    as: null,
    bo: 3,
    ...overrides,
  }) as EvFull;

const prediction = (eventKey: string, retro = false, sel = "2") => ({
  eventKey,
  status: retro ? "won" : "pending",
  retro,
  published: true,
  pickIdentity: `hcp:${sel}:1.5:null`,
});

// The reported Dota case: an old pending row and a newer completed row have
// different timestamp keys. A concrete result must win over a stale pending row.
const oldPending = event({ key: "lp-dota2-29973180-teamspiritacad-ggsel", home: "Team Spirit Academy", away: "ggsel", ts: NOW + 5 * 3_600_000 });
const newPost = event({
  key: "lp-dota2-29973195-teamspiritacad-ggsel",
  home: "Team Spirit Academy",
  away: "ggsel",
  ts: oldPending.ts + 15 * 60_000,
  state: "post",
  hs: 0,
  as: 2,
  esportsMatchId: "ID_AbC123_R02-M004",
});
assert.equal(esportsEventsMatch(oldPending, newPost), true, "legacy pre -> post with one provider id is safe");
const reported = dedupeEsportsEvents([oldPending, newPost], [prediction(oldPending.key), prediction(newPost.key, true)]);
assert.equal(reported.canonical.length, 1);
assert.equal(reported.canonical[0].key, newPost.key, "the concrete result is not hidden by the stale pending alias");
assert.equal(reported.canonical[0].state, "post");
assert.deepEqual([reported.canonical[0].hs, reported.canonical[0].as], [0, 2]);
assert.equal(reported.canonical[0].ts, newPost.ts, "the canonical row keeps its own commence time");
assert.equal(reported.aliases.get(oldPending.key), newPost.key);
assert.equal(oldPending.state, "pre", "the pure pass does not mutate source rows");

// When a retro row is still pending the original non-retro row wins; once it
// settles, the alias moves to the concrete result without losing either row.
const pendingRetro = dedupeEsportsEvents(
  [oldPending, newPost],
  [prediction(oldPending.key), { ...prediction(newPost.key, true), status: "pending" }],
);
assert.equal(pendingRetro.canonical[0].key, oldPending.key);
assert.equal(pendingRetro.aliases.get(newPost.key), oldPending.key);
const settledCanonical = dedupeEsportsEvents(
  [...pendingRetro.canonical, newPost],
  [prediction(oldPending.key), prediction(newPost.key, true)],
);
assert.equal(settledCanonical.canonical[0].key, newPost.key);
assert.equal(settledCanonical.aliases.get(oldPending.key), newPost.key);

// A stable id also aligns a rescheduled fixture without relying on its time.
const rescheduled = { ...newPost, key: "lp-dota2-new-time", ts: oldPending.ts + 3 * 3_600_000, state: "pre" as const, hs: null, as: null };
assert.equal(esportsEventsMatch({ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, rescheduled), true);

// Different provider ids and different upcoming fixtures must never collapse.
const otherId = { ...newPost, key: "other-match", esportsMatchId: "ID_Different_R02-M005" };
assert.equal(esportsEventsMatch({ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, otherId), false);
assert.equal(dedupeEsportsEvents([{ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, otherId]).canonical.length, 2);
const distinctUpcoming = event({ key: "distinct-upcoming", ts: NOW + 30 * 60_000 });
assert.equal(esportsEventsMatch(oldPending, distinctUpcoming), false, "same teams alone are not identity");
assert.equal(dedupeEsportsEvents([oldPending, distinctUpcoming]).canonical.length, 2);
const ambiguousUpcoming = event({ key: "ambiguous-upcoming", ts: oldPending.ts + 5 * 60_000 });
assert.equal(esportsEventsMatch(oldPending, ambiguousUpcoming), false, "two upcoming legacy rows fail closed");

// Reversed provider sides are aligned only with a compatible score orientation.
const reversed = event({
  key: "reversed",
  home: "ggsel",
  away: "Team Spirit Academy",
  ts: oldPending.ts + 15 * 60_000,
  state: "post",
  hs: 2,
  as: 0,
  esportsMatchId: "ID_AbC123_R02-M004",
});
assert.equal(esportsEventsMatch({ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, reversed), true);
const reversedResult = dedupeEsportsEvents([{ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, reversed], [prediction(oldPending.key)]);
assert.deepEqual([reversedResult.canonical[0].hs, reversedResult.canonical[0].as], [0, 2]);

// Conflicting final scores are not a safe duplicate, even with the same id.
const conflicting = { ...newPost, key: "conflicting-score", hs: 1, as: 2 };
assert.equal(esportsEventsMatch({ ...oldPending, esportsMatchId: "ID_AbC123_R02-M004" }, { ...newPost, hs: 0, as: 2 }), true);
assert.equal(esportsEventsMatch({ ...newPost, hs: 0, as: 2 }, conflicting), false);

// Conflicting original forecasts remain visible instead of silently choosing one.
const conflictA = event({ key: "conflict-a", esportsMatchId: "ID_Conflict" });
const conflictB = event({ key: "conflict-b", esportsMatchId: "ID_Conflict", ts: NOW + 60_000 });
const conflictResult = dedupeEsportsEvents([conflictA, conflictB], [prediction(conflictA.key, false, "1"), prediction(conflictB.key, false, "2")]);
assert.equal(conflictResult.canonical.length, 2);
assert.equal(conflictResult.aliases.size, 0);
assert.deepEqual(conflictResult.ambiguous.sort(), ["conflict-a", "conflict-b"]);

const retroConflictA = event({ key: "retro-conflict-a", esportsMatchId: "ID_ConflictRetro" });
const retroConflictB = event({ key: "retro-conflict-b", ts: NOW + 60_000, esportsMatchId: "ID_ConflictRetro" });
const retroConflict = dedupeEsportsEvents(
  [retroConflictA, retroConflictB],
  [prediction(retroConflictA.key, false, "1"), prediction(retroConflictB.key, true, "2")],
);
assert.equal(retroConflict.canonical.length, 2, "a different retro bet is still a conflict");
assert.equal(retroConflict.aliases.size, 0);

const outcomeA = event({ key: "outcome-a", state: "post", hs: 0, as: 2, esportsMatchId: "ID_Outcome" });
const outcomeB = event({ key: "outcome-b", state: "post", hs: 0, as: 2, ts: NOW + 60_000, esportsMatchId: "ID_Outcome" });
const oppositeOutcomes = dedupeEsportsEvents(
  [outcomeA, outcomeB],
  [{ ...prediction(outcomeA.key), status: "won" }, { ...prediction(outcomeB.key), status: "lost" }],
);
assert.equal(oppositeOutcomes.canonical.length, 2, "opposite settled outcomes fail closed");
assert.equal(oppositeOutcomes.aliases.size, 0);

const staleSettled = event({ key: "stale-settled", esportsMatchId: "ID_Stale" });
const livePending = event({ key: "live-pending", ts: NOW + 60_000, state: "post", hs: 0, as: 2, esportsMatchId: "ID_Stale" });
const inconsistentState = dedupeEsportsEvents(
  [staleSettled, livePending],
  [{ ...prediction(staleSettled.key), status: "won" }, prediction(livePending.key)],
);
assert.equal(inconsistentState.canonical.length, 2, "a settled prediction cannot hide a live pending row");
assert.equal(inconsistentState.aliases.size, 0);

const incompleteSettled = event({ key: "incomplete-settled" });
const invalidSingleOutcome = dedupeEsportsEvents(
  [incompleteSettled],
  [{ ...prediction(incompleteSettled.key), status: "won" }],
);
assert.equal(invalidSingleOutcome.canonical.length, 1);
assert.equal(invalidSingleOutcome.aliases.size, 0, "a settled prediction requires a complete terminal event");

const cancelledSettled = event({ key: "cancelled-settled", state: "post", hs: 0, as: 2, status: "Неявка" });
const cancelledOutcome = dedupeEsportsEvents(
  [cancelledSettled, { ...cancelledSettled, key: "cancelled-other", ts: NOW + 60_000 }],
  [{ ...prediction(cancelledSettled.key), status: "won" }, prediction("cancelled-other")],
);
assert.equal(cancelledOutcome.aliases.size, 0, "a cancelled event cannot settle a normal forecast");

const voidOld = { ...oldPending, key: "void-old" };
const wonNew = { ...newPost, key: "won-new" };
const voidThenWon = dedupeEsportsEvents(
  [voidOld, wonNew],
  [{ ...prediction(voidOld.key), status: "void" }, { ...prediction(wonNew.key, true), status: "won" }],
);
assert.equal(voidThenWon.canonical.length, 1);
assert.equal(voidThenWon.canonical[0].key, wonNew.key, "void cannot hide the only concrete result");
assert.equal(voidThenWon.aliases.get(voidOld.key), wonNew.key);

// A~B and B~C must not transitively collapse A and C when A/C conflict.
const chainA = event({ key: "chain-a", state: "post", hs: 0, as: 2, ts: NOW });
const chainB = event({ key: "chain-b", state: "in", hs: null, as: null, ts: NOW + 5 * 60_000 });
const chainC = event({ key: "chain-c", state: "post", hs: 1, as: 2, ts: NOW + 10 * 60_000 });
assert.equal(esportsEventsMatch(chainA, chainB), true);
assert.equal(esportsEventsMatch(chainB, chainC), true);
assert.equal(esportsEventsMatch(chainA, chainC), false);
const chainResult = dedupeEsportsEvents([chainA, chainB, chainC]);
assert.equal(chainResult.aliases.has(chainC.key), false, "C must remain a separate fixture");
assert.ok(chainResult.canonical.some((item) => item.key === chainC.key));

// Different provider namespaces can be aligned only by completed, identical
// score/Bo evidence; they are not treated as conflicting ids by themselves.
const liquipediaPost = event({ key: "lp-cross", state: "post", hs: 2, as: 1, esportsMatchId: "ID_Cross" });
const openDotaPost = event({ key: "od-s1", source: "OpenDota", state: "post", hs: 2, as: 1, ts: NOW + 60_000, esportsMatchId: "OpenDota:s1" });
assert.equal(esportsEventsMatch(liquipediaPost, openDotaPost), true);
const crossResult = dedupeEsportsEvents([liquipediaPost, openDotaPost]);
assert.equal(crossResult.canonical.length, 1);
assert.equal(crossResult.aliases.get(openDotaPost.key), liquipediaPost.key);

// Forecast identity follows the backed team when a provider reverses sides.
const forecastA = event({ key: "forecast-a", home: "Team A", away: "Team B", esportsMatchId: "ID_Reverse" });
const forecastB = event({ key: "forecast-b", home: "Team B", away: "Team A", ts: NOW + 60_000, esportsMatchId: "ID_Reverse" });
const sameBet = dedupeEsportsEvents(
  [forecastA, forecastB],
  [prediction(forecastA.key, false, "2"), prediction(forecastB.key, false, "1")],
);
assert.equal(sameBet.canonical.length, 1, "the same team bet remains compatible after reversal");
assert.equal(sameBet.ambiguous.length, 0);
const differentBet = dedupeEsportsEvents(
  [forecastA, forecastB],
  [prediction(forecastA.key, false, "2"), prediction(forecastB.key, false, "2")],
);
assert.equal(differentBet.canonical.length, 2, "sel=2 on reversed sides is a different bet");
assert.equal(differentBet.aliases.size, 0);
assert.deepEqual(differentBet.ambiguous.sort(), ["forecast-a", "forecast-b"]);

// Provider namespaces are not interchangeable, including the Leaguepedia
// fallback label which mentions Liquipedia in its human-readable source name.
const namespaceLp = event({ key: "namespace-lp", source: "Liquipedia", esportsMatchId: "ID_Shared" });
const namespaceFallback = event({ key: "namespace-fallback", source: "Leaguepedia (резерв после Liquipedia)", esportsMatchId: "ID_Shared" });
assert.equal(esportsEventsMatch(namespaceLp, namespaceFallback), false, "cross-source upcoming rows fail closed");
const idFormA = event({ key: "id-form-a", esportsMatchId: "Match:ID_AbC123_R02-M004" });
const idFormB = event({ key: "id-form-b", ts: NOW + 60_000, esportsMatchId: "Liquipedia:ID_AbC123_R02-M004" });
assert.equal(esportsEventsMatch(idFormA, idFormB), true, "Match:/provider prefixes normalize to one stable id");

// Cross-source historical alignment still requires every strict evidence field.
const crossBase = event({ key: "cross-base", state: "post", hs: 2, as: 1, bo: 3, esportsMatchId: "ID_Cross" });
const crossOther = (key: string, overrides: Partial<EvFull> = {}) =>
  event({ ...crossBase, ...overrides, key, source: "OpenDota", esportsMatchId: "OpenDota:other" });
assert.equal(esportsEventsMatch(crossBase, crossOther("cross-league", { league: "Other" })), false);
assert.equal(esportsEventsMatch(crossBase, crossOther("cross-bo", { bo: 5 })), false);
assert.equal(esportsEventsMatch(crossBase, crossOther("cross-score", { hs: 1, as: 2 })), false);
assert.equal(esportsEventsMatch(crossBase, crossOther("cross-time", { ts: NOW + 6 * 60_000 })), false);
assert.equal(esportsEventsMatch(crossBase, crossOther("cross-upcoming", { state: "pre", hs: null, as: null })), false);

// A cancellation must not be turned into a normal completed match during merge.
const cancelPre = event({ key: "cancel-pre" });
const cancelOff = event({ key: "cancel-off", ts: NOW + 15 * 60_000, state: "off", status: "Отказ", hs: null, as: null });
assert.equal(esportsEventsMatch(cancelPre, cancelOff), true, "legacy pre -> cancelled is a state transition");
const cancelledResult = dedupeEsportsEvents([cancelPre, cancelOff], [prediction(cancelPre.key)]);
assert.equal(cancelledResult.canonical[0].status, "Отказ");
const normalPost = event({ key: "normal-post", state: "post", hs: 2, as: 1, status: "Завершён", esportsMatchId: "ID_Terminal" });
const conflictingCancel = event({ key: "conflicting-cancel", state: "post", hs: null, as: null, status: "Отказ", esportsMatchId: "ID_Terminal" });
assert.equal(esportsEventsMatch(normalPost, conflictingCancel), false, "normal score and cancellation conflict");

// Missing display metadata is filled without changing the forecast timestamp.
const metadataOld = event({ key: "metadata-old", ts: NOW + 5 * 3_600_000 });
const metadataNew = event({
  key: "metadata-new",
  ts: metadataOld.ts + 15 * 60_000,
  state: "post",
  hs: 0,
  as: 2,
  esportsMatchId: "ID_Metadata",
  homeAbbr: "TA",
  awayAbbr: "GGS",
  country: "Dota 2",
  leagueKey: "es:dota2:CIS Battle 5",
  prio: 50,
  homeLogo: "/home.png",
  awayLogo: "/away.png",
  surface: "map",
  finishedAt: NOW + 6 * 3_600_000,
});
const metadataResult = dedupeEsportsEvents([metadataOld, metadataNew], [prediction(metadataOld.key)]);
const metadata = metadataResult.canonical[0];
assert.equal(metadata.key, metadataOld.key);
assert.equal(metadata.ts, metadataOld.ts);
assert.equal(metadata.homeAbbr, "TA");
assert.equal(metadata.awayAbbr, "GGS");
assert.equal(metadata.country, "Dota 2");
assert.equal(metadata.leagueKey, "es:dota2:CIS Battle 5");
assert.equal(metadata.prio, 50);
assert.equal(metadata.homeLogo, "/home.png");
assert.equal(metadata.awayLogo, "/away.png");
assert.equal(metadata.surface, "map");
assert.equal(metadata.finishedAt, NOW + 6 * 3_600_000);

// Re-running over the merged canonical row and its retained alias is stable.
const once = dedupeEsportsEvents([oldPending, newPost], [prediction(oldPending.key), prediction(newPost.key, true)]);
const twice = dedupeEsportsEvents([...once.canonical, oldPending], [prediction(oldPending.key), prediction(newPost.key, true)]);
assert.equal(twice.canonical.length, 1);
assert.equal(twice.canonical[0].key, once.canonical[0].key);
assert.equal(twice.canonical[0].ts, once.canonical[0].ts);
assert.deepEqual([twice.canonical[0].hs, twice.canonical[0].as], [0, 2]);
assert.equal(twice.aliases.get(oldPending.key), once.canonical[0].key);

// Repeated keys are state-safe even when the input array order is reversed.
const repeatedPost = event({ key: "repeated-key", state: "post", hs: 0, as: 2 });
const repeatedPre = event({ key: "repeated-key", state: "pre", hs: null, as: null });
const repeatedResult = dedupeEsportsEvents([repeatedPost, repeatedPre]);
assert.equal(repeatedResult.canonical[0].state, "post");
assert.deepEqual([repeatedResult.canonical[0].hs, repeatedResult.canonical[0].as], [0, 2]);
const liveOld = event({ key: "repeated-live", state: "in", hs: 0, as: 0 });
const liveNew = event({ key: "repeated-live", state: "in", hs: 1, as: 0 });
assert.deepEqual([dedupeEsportsEvents([liveOld, liveNew]).canonical[0].hs, dedupeEsportsEvents([liveOld, liveNew]).canonical[0].as], [1, 0]);
const terminalOld = event({ key: "terminal-key", state: "post", hs: 0, as: 2 });
const terminalConflict = event({ key: "terminal-key", state: "post", hs: 1, as: 2 });
assert.deepEqual([dedupeEsportsEvents([terminalOld, terminalConflict]).canonical[0].hs, dedupeEsportsEvents([terminalOld, terminalConflict]).canonical[0].as], [0, 2]);

// Parser keeps the stable id out of the public key but retains it internally.
const upcomingTs = Math.floor((Date.now() + 3_600_000) / 1000);
const html = `<div class="match-ticker-card" data-match-timestamp="${upcomingTs}" data-match-ticker-type="upcoming">
  <div class="match-ticker-card__header-info">Bo3</div>
  <div class="match-ticker-card-tournament-name"><span>CIS Battle 5</span></div>
  <div class="match-ticker-card__opponent"><div class="team-name">Team Spirit Academy</div></div>
  <div class="match-ticker-card__opponent"><div class="team-name">ggsel</div></div>
  <a href="/dota2/index.php?title=Match:ID_AbC123_R02-M004&action=edit">+ Add details</a>
</div>`;
const parsed = parseLiquipedia(html, LP_WIKIS[0]);
assert.equal(parsed.length, 1);
assert.equal(parsed[0].esportsMatchId, "ID_AbC123_R02-M004");
assert.ok(!parsed[0].key.includes("AbC123"));

console.log("esports dedup regressions: ok");
