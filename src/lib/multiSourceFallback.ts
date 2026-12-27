import type { EvFull, Game, Odds } from "./types";
import { norm } from "./http";
import { recentGames } from "./game";
import { isGenericTennisTournamentLabel, tennisTournamentLabelsCompatible } from "./tennisTournament";
import {
  fetchSportScoreFixtures,
  fetchSportScoreH2H,
  fetchSportScoreMatch,
  fetchSportScoreTeam,
  sportScoreH2HToGames,
  sportScoreIncidents,
  sportScoreMatchId,
  sportScoreMatchSlug,
  sportScoreMatchToEvent,
  sportScoreMatchToGame,
  sportScoreOddsToOdds,
  sportScoreStats,
  type SportScoreEventSport,
  type SportScoreMatch,
  type SportScoreSource,
} from "./sportscore";
import {
  flipSportScoreIncidents,
  flipSportScoreOdds,
  flipSportScoreStats,
  reconcileSportScoreOwnState,
} from "./sportscoreFallback";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const words = (value: string): string[] =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ё/g, "е")
    .toLowerCase()
    .split(/[^a-zа-я0-9]+/i)
    .filter(Boolean);

/** SportScore supports these app categories; cricket has no app category. */
export function sportScoreEventSport(event: EvFull): SportScoreEventSport | null {
  return event.cat === "football" || event.cat === "basketball" || event.cat === "tennis" ? event.cat : null;
}

/**
 * Fixture-date searches need a bounded reason to exist: a primary Flashscore
 * ref, an existing SportScore selector, or an API-only tennis event. Other
 * events must not turn the enrichment queue into a provider date sweep.
 */
export function hasSportScoreFallbackContext(event: EvFull): boolean {
  const apiOnlyTennis =
    event.cat === "tennis" &&
    (event.source === "LiveTennisAPI" || event.source === "SportScore" || event.ltaId != null);
  return Boolean(event.ref || event.sportScoreId || event.sportScoreSlug || apiOnlyTennis);
}

const eventNames = (event: EvFull, side: "home" | "away"): string[] =>
  side === "home" ? [event.home, event.ref?.hs].filter((value): value is string => Boolean(value)) : [event.away, event.ref?.as].filter((value): value is string => Boolean(value));

const competitorScore = (match: SportScoreMatch, matchSide: "home" | "away", eventSide: "home" | "away", event: EvFull): number => {
  const matchNames = matchSide === "home" ? [match.home, match.home_slug] : [match.away, match.away_slug];
  let best = 0;
  for (const name of matchNames) for (const candidate of eventNames(event, eventSide)) {
    if (combinedTeamNameMatch(text(name), candidate)) best = 2;
  }
  return best;
};

const ARCHIVE_IGNORED_WORDS = new Set(["fc", "cf", "club", "team", "football", "soccer", "de", "the"]);
const ARCHIVE_NAME_ALIASES: Record<string, string> = {
  man: "manchester",
  utd: "united",
  barca: "barcelona",
  munchen: "munich",
  moskva: "moscow",
  dinamo: "dynamo",
};

function archiveWords(value: string): string[] {
  const phrase = words(value)
    .join(" ")
    .replace(/\blos angeles\b/g, " la ")
    .replace(/\bman utd\b/g, " manchester united ")
    .replace(/\bman city\b/g, " manchester city ")
    .replace(/\bac milan\b/g, " milan ");
  return phrase
    .split(" ")
    .filter(Boolean)
    .map((word) => ARCHIVE_NAME_ALIASES[word] ?? word);
}

/** Local archive/H2H matching is deliberately stricter than provider alignment. */
export function combinedTeamNameMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const an = norm(a);
  const bn = norm(b);
  if (!an || !bn) return false;
  if (an === bn) return true;
  const aw = archiveWords(a);
  const bw = archiveWords(b);
  const resolveInitial = (source: string[], target: string[]) =>
    source.map((word) => {
      if (word.length !== 1) return word;
      const candidates = target.filter((other) => other.length > 1 && other[0] === word);
      return candidates.length === 1 ? candidates[0] : word;
    });
  const ac = [...new Set(resolveInitial(aw, bw).filter((word) => !ARCHIVE_IGNORED_WORDS.has(word)))].sort();
  const bc = [...new Set(resolveInitial(bw, aw).filter((word) => !ARCHIVE_IGNORED_WORDS.has(word)))].sort();
  return ac.length > 0 && ac.length === bc.length && ac.every((word, index) => word === bc[index]);
}

const tournamentCompatible = (match: SportScoreMatch, event: EvFull): boolean => {
  const provider = text(match.competition);
  const a = norm(provider);
  const leagues = [event.league, event.ref?.stage].filter((value): value is string => Boolean(value));
  // Name-only alignment must fail closed when either side cannot confirm the
  // tournament. Exact provider ids/slugs are handled separately and remain
  // authoritative even when league labels differ.
  if (!a || !leagues.length) return false;
  if (event.cat === "tennis") {
    const specificLeagues = leagues.filter((league) => !isGenericTennisTournamentLabel(league));
    if (isGenericTennisTournamentLabel(provider) || !specificLeagues.length) return false;
    return specificLeagues.some((league) => {
      const b = norm(league);
      return a === b || a.includes(b) || b.includes(a) || tennisTournamentLabelsCompatible(provider, league);
    });
  }
  return leagues.some((league) => {
    const b = norm(league);
    return a === b || a.includes(b) || b.includes(a) || combinedTeamNameMatch(provider, league);
  });
};

export interface CombinedSportScoreAlignment {
  /** true means the provider home/away are reversed relative to the app event. */
  flip: boolean;
  score: number;
}

/** Match both participants and a nearby start; ambiguous orientations are rejected. */
export function alignCombinedSportScoreMatch(match: SportScoreMatch, event: EvFull): CombinedSportScoreAlignment | null {
  const sport = sportScoreEventSport(event);
  if (!sport || !text(match.home) || !text(match.away)) return null;
  if (text(match.sport) && text(match.sport) !== sport) return null;
  const matchId = sportScoreMatchId(match);
  const matchSlug = sportScoreMatchSlug(match);
  const idMatch = Boolean(event.sportScoreId && matchId && event.sportScoreId === matchId);
  const slugMatch = Boolean(event.sportScoreSlug && matchSlug && event.sportScoreSlug === matchSlug);
  if (event.sportScoreId && matchId && !idMatch) return null;
  if (event.sportScoreSlug && matchSlug && !slugMatch) return null;
  // Once the app knows a provider identifier, a row without a matching
  // identifier is not safe to identify by names alone.
  if ((event.sportScoreId || event.sportScoreSlug) && !idMatch && !slugMatch) return null;
  const identified = idMatch || slugMatch;
  const ts = Date.parse(text(match.time));
  if (!Number.isFinite(ts) || Math.abs(ts - event.ts) > 12 * HOUR || (!identified && !tournamentCompatible(match, event))) return null;
  const direct = [competitorScore(match, "home", "home", event), competitorScore(match, "away", "away", event)];
  const reverse = [competitorScore(match, "away", "home", event), competitorScore(match, "home", "away", event)];
  const options = [
    { flip: false, parts: direct },
    { flip: true, parts: reverse },
  ]
    .filter((option) => option.parts[0] > 0 && option.parts[1] > 0)
    .map((option) => ({ flip: option.flip, score: option.parts[0] + option.parts[1] + 1 }))
    .sort((a, b) => b.score - a.score);
  if (!options.length || options[0].score < 3) return null;
  if (options[1] && options[0].score === options[1].score) return null;
  return options[0];
}

/**
 * Provider ids/logos are metadata for primary events. A SportScore-owned tennis
 * row is different: it must also reconcile its own state/score, including a
 * cancelled fixture found through the combined fallback. Without an alignment,
 * only an explicitly identified cancelled row is safe to update; never guess
 * the orientation of a live/final score.
 */
export function applyCombinedSportScoreMetadata(
  current: EvFull,
  match: SportScoreMatch,
  alignment: CombinedSportScoreAlignment | null,
  now = Date.now(),
): EvFull | null {
  const sport = sportScoreEventSport(current);
  if (!sport) return null;
  const candidate = sportScoreMatchToEvent(match, now, sport);
  if (!candidate) return null;
  const matchId = sportScoreMatchId(match);
  const matchSlug = sportScoreMatchSlug(match);
  if (current.sportScoreId && matchId && current.sportScoreId !== matchId) return null;
  if (current.sportScoreSlug && matchSlug && current.sportScoreSlug !== matchSlug) return null;
  const explicitOwnMatch = Boolean(
    (current.sportScoreId && matchId === current.sportScoreId) ||
      (current.sportScoreSlug && matchSlug === current.sportScoreSlug),
  );
  const ownTennis = current.source === "SportScore" && sport === "tennis";
  if (!alignment && (!ownTennis || !explicitOwnMatch || candidate.state !== "off")) return null;

  const next: EvFull = { ...current };
  if (ownTennis) {
    const ownState = reconcileSportScoreOwnState(current, candidate, alignment?.flip ?? false, now);
    if (!ownState) return null;
    Object.assign(next, ownState);
  }
  next.sportScoreId ??= candidate.sportScoreId;
  next.sportScoreSlug ??= candidate.sportScoreSlug;
  next.sportScoreUrl ??= candidate.sportScoreUrl;
  if (alignment) {
    const fillLogo = (existing: string | null | undefined, provider: string | null | undefined) =>
      existing && !existing.startsWith("data:image/") ? existing : provider ?? existing ?? null;
    next.homeLogo = fillLogo(next.homeLogo, alignment.flip ? candidate.awayLogo : candidate.homeLogo);
    next.awayLogo = fillLogo(next.awayLogo, alignment.flip ? candidate.homeLogo : candidate.awayLogo);
  }
  if (!next.surface && text(match.surface)) next.surface = text(match.surface);
  if (sport === "tennis" && !next.bo && candidate.bo) next.bo = candidate.bo;
  const note = "SportScore: метаданные";
  next.fallbackNote = next.fallbackNote?.includes(note) ? next.fallbackNote : [next.fallbackNote, note].filter(Boolean).join("; ");
  if (JSON.stringify(next) === JSON.stringify(current)) return null;
  return next;
}

interface FoundSportScoreMatch {
  match: SportScoreMatch;
  source: SportScoreSource;
}

const fixtureDates = (event: EvFull): string[] => {
  if (!Number.isFinite(event.ts)) return [];
  const date = new Date(event.ts).toISOString().slice(0, 10);
  const day = Date.parse(`${date}T00:00:00Z`);
  const nearMidnight = Math.min(event.ts - day, day + DAY - event.ts) <= 6 * HOUR;
  return nearMidnight
    ? [date, new Date(day - DAY).toISOString().slice(0, 10), new Date(day + DAY).toISOString().slice(0, 10)]
    : [date];
};

interface FindSportScoreMatchOptions {
  search?: boolean;
  detail?: boolean;
}

async function findSportScoreMatch(event: EvFull, sport: SportScoreEventSport, options: FindSportScoreMatchOptions = {}): Promise<FoundSportScoreMatch | null> {
  const selector = event.sportScoreId ? { id: event.sportScoreId } : event.sportScoreSlug ? { slug: event.sportScoreSlug } : null;
  if (selector) {
    // A known provider selector is precise enough to justify one detail read.
    const detail = await fetchSportScoreMatch(sport, selector);
    return { match: detail.data, source: detail.source };
  }
  if (options.search === false) return null;
  // Search only the event day first. Adjacent days are used around UTC midnight;
  // no broad date sweep is performed, keeping SportScore request volume bounded.
  for (const date of fixtureDates(event)) {
    const response = await fetchSportScoreFixtures(sport, { date, limit: 200 });
    const candidates = response.data.flatMap((match) => {
      const alignment = alignCombinedSportScoreMatch(match, event);
      return alignment ? [{ match, alignment }] : [];
    });
    if (!candidates.length) continue;
    candidates.sort((a, b) => b.alignment.score - a.alignment.score);
    if (candidates[1] && candidates[0].alignment.score === candidates[1].alignment.score) return null;
    const selected = candidates[0];
    let match = selected.match;
    let source = response.source;
    const id = sportScoreMatchId(match);
    const slug = sportScoreMatchSlug(match);
    if (options.detail !== false && (id || slug)) {
      try {
        const detail = await fetchSportScoreMatch(sport, id ? { id } : { slug: slug! });
        match = detail.data;
        source = detail.source;
      } catch {
        // The list row still contains enough information for form/H2H.
      }
    }
    return { match, source };
  }
  return null;
}

const rowMatches = (match: SportScoreMatch, side: "home" | "away", slug: string, displayName: string): boolean => {
  const providerSlug = text(side === "home" ? match.home_slug : match.away_slug);
  const providerName = text(side === "home" ? match.home : match.away);
  if (slug && providerSlug && norm(slug) === norm(providerSlug)) return true;
  return combinedTeamNameMatch(displayName || slug, providerName) || Boolean(slug && combinedTeamNameMatch(slug, providerName));
};

function teamGames(rows: SportScoreMatch[] | undefined, slug: string, displayName: string, eventTs: number, now: number): Game[] {
  const games: Game[] = [];
  for (const match of rows ?? []) {
    if (!match || typeof match !== "object") continue;
    const home = rowMatches(match, "home", slug, displayName);
    const away = rowMatches(match, "away", slug, displayName);
    if (home === away) continue;
    const game = sportScoreMatchToGame(match, home ? "home" : "away", now);
    // The current meeting is not part of a player's or team's previous form.
    if (game && game.ts < eventTs - HOUR) games.push(game);
  }
  return recentGames(games, 10);
}

export interface CombinedSportScoreFallbackOptions {
  /** Load only missing display datasets; defaults preserve the full fallback. */
  homeForm?: boolean;
  awayForm?: boolean;
  h2h?: boolean;
  /** Set false for detail-only callers that must not search by fixture date. */
  search?: boolean;
  /** List rows are sufficient for form; detail is optional for search results. */
  detail?: boolean;
}

export interface CombinedSportScoreFallback {
  match: SportScoreMatch;
  alignment: CombinedSportScoreAlignment | null;
  home: Game[];
  away: Game[];
  h2h: Game[];
  odds: Odds | null;
  stats: ReturnType<typeof sportScoreStats>;
  incidents: ReturnType<typeof sportScoreIncidents>;
  source: SportScoreSource;
}

/**
 * A state refresh is useful even when the provider row has no form or odds:
 * a cancelled/finished fixture still has to reach the owned-state reconciler.
 * Other lookups retain the old "only return data that can be displayed" gate.
 */
export function shouldKeepSportScoreFallback(
  result: Pick<CombinedSportScoreFallback, "home" | "away" | "h2h" | "odds"> | null,
  stateRequested: boolean,
): boolean {
  return Boolean(
    result &&
      (stateRequested || result.home.length || result.away.length || result.h2h.length || result.odds),
  );
}

/**
 * Read-only multi-sport SportScore fallback. It never replaces the primary
 * event or creates a prediction; callers merge only the returned display data.
 */
export async function fetchCombinedSportScoreFallback(
  event: EvFull,
  options: CombinedSportScoreFallbackOptions = {},
): Promise<CombinedSportScoreFallback | null> {
  const sport = sportScoreEventSport(event);
  if (!sport || !hasSportScoreFallbackContext(event)) return null;
  const found = await findSportScoreMatch(event, sport, options);
  if (!found) return null;
  const { match } = found;
  const alignment = alignCombinedSportScoreMatch(match, event);
  const returnedId = sportScoreMatchId(match);
  const returnedSlug = sportScoreMatchSlug(match);
  const explicitOwnMatch = Boolean(
    (event.sportScoreId && returnedId && returnedId === event.sportScoreId) ||
      (event.sportScoreSlug && returnedSlug && returnedSlug === event.sportScoreSlug),
  );
  const ownEvent = event.source === "SportScore" && explicitOwnMatch;
  if (event.sportScoreId && returnedId && returnedId !== event.sportScoreId) return null;
  if (event.sportScoreSlug && returnedSlug && returnedSlug !== event.sportScoreSlug) return null;
  if (!alignment && !ownEvent) return null;

  const homeSlug = text(match.home_slug);
  const awaySlug = text(match.away_slug);
  const flip = Boolean(alignment?.flip);
  const appHomeSlug = flip ? awaySlug : homeSlug;
  const appAwaySlug = flip ? homeSlug : awaySlug;
  const appHomeName = flip ? text(match.away) : text(match.home);
  const appAwayName = flip ? text(match.home) : text(match.away);
  const includeForm = event.state === "pre" || event.state === "in";
  const wantHome = options.homeForm !== false;
  const wantAway = options.awayForm !== false;
  const wantH2H = options.h2h !== false;
  const canHome = includeForm && wantHome && Boolean(appHomeSlug);
  const canAway = includeForm && wantAway && Boolean(appAwaySlug);
  const canH2H = includeForm && wantH2H && Boolean(appHomeSlug && appAwaySlug);
  const [h2hRows, homeRows, awayRows] = await Promise.all([
    canH2H ? fetchSportScoreH2H(sport, appHomeSlug, appAwaySlug, 20).catch(() => null) : Promise.resolve(null),
    canHome ? fetchSportScoreTeam(sport, appHomeSlug, 30).catch(() => null) : Promise.resolve(null),
    canAway ? fetchSportScoreTeam(sport, appAwaySlug, 30).catch(() => null) : Promise.resolve(null),
  ]);

  const h2hGames = h2hRows
    ? sportScoreH2HToGames(h2hRows.data, appHomeSlug, appAwaySlug, Date.now(), combinedTeamNameMatch).filter((game) => game.ts < event.ts - HOUR)
    : [];
  const fallback: CombinedSportScoreFallback = {
    match,
    alignment,
    home: canHome ? teamGames((flip ? awayRows : homeRows)?.data, appHomeSlug, appHomeName, event.ts, Date.now()) : [],
    away: canAway ? teamGames((flip ? homeRows : awayRows)?.data, appAwaySlug, appAwayName, event.ts, Date.now()) : [],
    h2h: recentGames(h2hGames, 20),
    odds: sportScoreOddsToOdds(match),
    stats: sportScoreStats(match),
    incidents: sportScoreIncidents(match),
    source: found.source,
  };
  return {
    ...fallback,
    odds: flip && fallback.odds ? flipSportScoreOdds(fallback.odds) : fallback.odds,
    stats: flip ? flipSportScoreStats(fallback.stats) : fallback.stats,
    incidents: flip ? flipSportScoreIncidents(fallback.incidents) : fallback.incidents,
  };
}

export interface ArchiveEventForm {
  home: Game[];
  away: Game[];
  h2h: Game[];
  found: boolean;
}

const sameArchiveCategory = (candidate: EvFull, event: EvFull): boolean => {
  if (event.kind === "esport") return candidate.kind === "esport" && Boolean(event.game) && candidate.game === event.game;
  return candidate.kind === "sport" && candidate.cat === event.cat;
};

function archiveGame(candidate: EvFull, target: string, opponent?: string): Game | null {
  if (candidate.hs == null || candidate.as == null) return null;
  const targetHome = combinedTeamNameMatch(candidate.home, target);
  const targetAway = combinedTeamNameMatch(candidate.away, target);
  if (targetHome === targetAway) return null;
  if (opponent) {
    const opponentHome = combinedTeamNameMatch(candidate.home, opponent);
    const opponentAway = combinedTeamNameMatch(candidate.away, opponent);
    if (targetHome ? !opponentAway : !opponentHome) return null;
  }
  const home = targetHome;
  const gf = home ? candidate.hs : candidate.as;
  const ga = home ? candidate.as : candidate.hs;
  return {
    id: candidate.key,
    ts: candidate.ts,
    opp: home ? candidate.away : candidate.home,
    oppLogo: home ? candidate.awayLogo : candidate.homeLogo,
    home,
    gf,
    ga,
    r: gf > ga ? "W" : gf < ga ? "L" : "D",
    league: candidate.league,
  };
}

/**
 * Uses the already downloaded event archive as another source. This is
 * especially useful for esports and for sports not supported by SportScore.
 */
export function archiveEventForm(events: EvFull[], event: EvFull): ArchiveEventForm {
  const past = events.filter(
    (candidate) =>
      candidate.key !== event.key &&
      candidate.source !== "SportScore" &&
      candidate.state === "post" &&
      candidate.ts < event.ts - HOUR &&
      sameArchiveCategory(candidate, event),
  );
  const home = recentGames(past.map((candidate) => archiveGame(candidate, event.home)).filter((game): game is Game => Boolean(game)), 10);
  const away = recentGames(past.map((candidate) => archiveGame(candidate, event.away)).filter((game): game is Game => Boolean(game)), 10);
  const h2h = recentGames(past.map((candidate) => archiveGame(candidate, event.home, event.away)).filter((game): game is Game => Boolean(game)), 20);
  return { home, away, h2h, found: Boolean(home.length || away.length || h2h.length) };
}
