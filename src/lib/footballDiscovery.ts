import type { EvFull } from "./types";
import { norm } from "./http";
import { alignCombinedSportScoreMatch, combinedTeamNameMatch } from "./multiSourceFallback";
import { sportScoreMatchToEvent, type SportScoreMatch } from "./sportscore";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Additional football fixtures are capped per MSK day, not per refresh. */
export const FOOTBALL_EXTRA_DAILY_LIMIT = 50;

const mskDay = (ts: number) => Math.floor((ts + 3 * HOUR) / DAY);

/**
 * SportScore dates are UTC dates, while the feed uses MSK days. A MSK day
 * starts at 21:00 UTC on the previous date and ends at 21:00 UTC on its own
 * date, so both UTC dates are needed around midnight.
 */
export function sportScoreDatesForMskDay(day: number): string[] {
  const start = day * DAY - 3 * HOUR;
  const end = (day + 1) * DAY - 3 * HOUR;
  return [...new Set([start, end].map((ts) => new Date(ts).toISOString().slice(0, 10)))];
}

/** Remaining slots after earlier display-only fallback additions. */
export function remainingFootballExtraSlots(
  existing: readonly EvFull[],
  targetDay: number,
  limit = FOOTBALL_EXTRA_DAILY_LIMIT,
): number {
  const max = Math.max(0, Math.floor(limit));
  const alreadyAdded = existing.filter(
    (event) =>
      event.kind === "sport" &&
      event.cat === "football" &&
      event.source === "SportScore" &&
      (event.state === "pre" || event.state === "in") &&
      mskDay(event.ts) === targetDay,
  ).length;
  return Math.max(0, max - alreadyAdded);
}

const numericParts = (value: string) => value.match(/\d+/g) ?? [];

/** Keep the archive alias support, but never equate different numbered teams. */
const fixtureTeamMatch = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  if (JSON.stringify(numericParts(a)) !== JSON.stringify(numericParts(b))) return false;
  return combinedTeamNameMatch(a, b);
};

const leagueCompatible = (a: string, b: string): boolean => {
  const an = norm(a);
  const bn = norm(b);
  if (!an || !bn) return true;
  return an === bn || an.includes(bn) || bn.includes(an) || fixtureTeamMatch(a, b);
};

/** A conservative duplicate check for two independently converted fixtures. */
function sameFixture(a: EvFull, b: EvFull): boolean {
  if (a.cat !== "football" || b.cat !== "football" || Math.abs(a.ts - b.ts) > 12 * HOUR) return false;
  const direct = fixtureTeamMatch(a.home, b.home) && fixtureTeamMatch(a.away, b.away);
  const reversed = fixtureTeamMatch(a.home, b.away) && fixtureTeamMatch(a.away, b.home);
  return (direct || reversed) && leagueCompatible(a.league, b.league);
}

function sameCandidate(a: EvFull, b: EvFull): boolean {
  if (a.key === b.key || sameFixture(a, b)) return true;
  // Provider identity also catches rows with changed names or timestamps. It
  // must not bypass the fixture check above: different ids can still describe
  // the same real match returned twice by a source.
  if (a.sportScoreId && b.sportScoreId && a.sportScoreId === b.sportScoreId) return true;
  return Boolean(a.sportScoreSlug && b.sportScoreSlug && a.sportScoreSlug === b.sportScoreSlug);
}

/**
 * Select only new, upcoming football fixtures for one MSK day. Existing
 * Flashscore rows are never modified; a row already represented by a primary
 * event is skipped instead of creating a second card. SportScore-only rows
 * deliberately retain the existing no-prediction policy.
 */
export function selectSportScoreFootballAdditions(
  matches: readonly SportScoreMatch[],
  existing: readonly EvFull[],
  now: number,
  targetDay: number,
  limit = FOOTBALL_EXTRA_DAILY_LIMIT,
): EvFull[] {
  const requested = Math.max(0, Math.floor(limit));
  const max = Math.min(requested, remainingFootballExtraSlots(existing, targetDay, requested));
  if (!max) return [];
  const existingFootball = existing.filter((event) => event.kind === "sport" && event.cat === "football");
  const occupied = new Set(existing.map((event) => event.key));
  const additions: EvFull[] = [];

  for (const match of matches) {
    if (match.sport && match.sport.toLowerCase() !== "football") continue;
    const candidate = sportScoreMatchToEvent(match, now, "football");
    if (!candidate || candidate.state !== "pre" || mskDay(candidate.ts) !== targetDay) continue;
    if (occupied.has(candidate.key)) continue;

    const represented = existingFootball.some((event) => {
      if (event.state === "off") return false;
      if (alignCombinedSportScoreMatch(match, event)) return true;
      // Provider alignment is authoritative when it succeeds. The fixture
      // check also covers changed provider ids/names without letting a
      // second card appear for the same real match.
      return sameFixture(candidate, event);
    });
    if (represented) continue;
    if (additions.some((event) => sameCandidate(candidate, event))) continue;

    additions.push(candidate);
    occupied.add(candidate.key);
    if (additions.length >= max) break;
  }
  return additions;
}
