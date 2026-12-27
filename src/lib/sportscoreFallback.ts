import type { Enrich, EvFull, Game, Odds } from "./types";
import { norm } from "./http";
import { recentGames } from "./game";
import { isGenericTennisTournamentLabel, tennisTournamentLabelsCompatible } from "./tennisTournament";
import {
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
  type SportScoreMatch,
  type SportScoreSource,
} from "./sportscore";

const HOUR = 3_600_000;

const stringField = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const words = (value: string): string[] =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ё/g, "е")
    .toLowerCase()
    .split(/[^a-zа-я0-9]+/i)
    .filter(Boolean);

/** Conservative player-name comparison: shared surname alone is not enough. */
function nameScore(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0;
  const an = norm(a);
  const bn = norm(b);
  if (!an || !bn) return 0;
  if (an === bn) return 2;
  const aw = words(a).filter((word) => word.length > 1);
  const bw = words(b).filter((word) => word.length > 1);
  const shared = aw.filter((word) => word.length >= 4 && bw.includes(word));
  if (!shared.length) {
    const contained = aw.some((word) => word.length >= 5 && bw.some((other) => other.includes(word) || word.includes(other)));
    return contained ? 1 : 0;
  }
  const aInitials = words(a).filter((word) => word.length === 1);
  const bInitials = words(b).filter((word) => word.length === 1);
  const explicit = [...aInitials, ...bInitials];
  const ai = new Set(aInitials.map((word) => word[0]));
  const bi = new Set(bInitials.map((word) => word[0]));
  if (explicit.some((initial) => (aInitials.includes(initial) ? !bi.has(initial) : !ai.has(initial)))) return 0;
  return explicit.length ? 2 : 1;
}

const eventNames = (event: EvFull, side: "home" | "away"): string[] =>
  side === "home" ? [event.home, event.ref?.hs].filter((value): value is string => Boolean(value)) : [event.away, event.ref?.as].filter((value): value is string => Boolean(value));

const playerScore = (match: SportScoreMatch, matchSide: "home" | "away", eventSide: "home" | "away", event: EvFull): number => {
  const matchNames = matchSide === "home" ? [match.home, match.home_slug] : [match.away, match.away_slug];
  const eventNamesForSide = eventNames(event, eventSide);
  let best = 0;
  for (const name of matchNames) for (const candidate of eventNamesForSide) best = Math.max(best, nameScore(stringField(name), candidate));
  return best;
};

const tournamentCompatible = (match: SportScoreMatch, event: EvFull): boolean => {
  const provider = stringField(match.competition);
  const a = norm(provider);
  const leagues = [event.league, event.ref?.stage]
    .filter((value): value is string => Boolean(value))
    .filter((value) => !isGenericTennisTournamentLabel(value));
  if (!a || isGenericTennisTournamentLabel(provider) || !leagues.length) return false;
  return leagues.some((league) => {
    const b = norm(league);
    return a === b || a.includes(b) || b.includes(a) || tennisTournamentLabelsCompatible(provider, league);
  });
};

export interface SportScoreAlignment {
  /** true means SportScore home/away are reversed relative to the app event. */
  flip: boolean;
  score: number;
}

const hasBookmakerLines = (odds?: Odds | null): boolean =>
  Boolean(odds && [odds.books, odds.ot, odds.dc, odds.btts, odds.totals, odds.hcps].some((list) => list?.length));

/**
 * True when SportScore data must keep the old conservative model behavior.
 *
 * New enrichments separate display odds (`odds`) from model input (`modelOdds`).
 * A SportScore supplement therefore does not disable a prediction when a primary
 * line exists. SportScore-only lines and SportScore form/H2H keep the legacy
 * no-recalculation guard. Old cache records have no modelOdds and retain the
 * original behavior exactly.
 */
export function usesSportScoreEnrich(
  en?: Pick<Enrich, "formChecks" | "oddsChecks" | "odds" | "modelOdds" | "sportScoreOdds"> | null,
): boolean {
  const formUsed = Boolean(en?.formChecks?.some((check) => check.name.includes("SportScore") && check.status === "ok"));
  if (en?.modelOdds === undefined) {
    return Boolean(
      formUsed ||
        en?.oddsChecks?.some((check) => check.name.includes("SportScore") && check.status === "ok") ||
        en?.odds?.source?.name?.includes("SportScore") ||
        (en?.sportScoreOdds && !en?.odds),
    );
  }
  if (formUsed) return true;
  return Boolean(en?.sportScoreOdds && !hasBookmakerLines(en.modelOdds));
}

/** Match both players and a nearby start; ambiguous orientations are rejected. */
export function alignSportScoreMatch(match: SportScoreMatch, event: EvFull): SportScoreAlignment | null {
  if (event.cat !== "tennis" || !stringField(match.home) || !stringField(match.away)) return null;
  const matchId = sportScoreMatchId(match);
  const matchSlug = sportScoreMatchSlug(match);
  const idMatch = Boolean(event.sportScoreId && matchId && event.sportScoreId === matchId);
  const slugMatch = Boolean(event.sportScoreSlug && matchSlug && event.sportScoreSlug === matchSlug);
  if (event.sportScoreId && matchId && !idMatch) return null;
  if (event.sportScoreSlug && matchSlug && !slugMatch) return null;
  // Once a provider identifier is known, a name-only slugless row must not
  // attach a different match to the existing event.
  if ((event.sportScoreId || event.sportScoreSlug) && !idMatch && !slugMatch) return null;
  const identified = idMatch || slugMatch;
  const ts = Date.parse(stringField(match.time));
  if (!Number.isFinite(ts) || Math.abs(ts - event.ts) > 12 * HOUR || (!identified && !tournamentCompatible(match, event))) return null;
  const direct = [playerScore(match, "home", "home", event), playerScore(match, "away", "away", event)];
  const reverse = [playerScore(match, "away", "home", event), playerScore(match, "home", "away", event)];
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
 * SportScore owns the state only for rows that it created itself. Primary
 * Flashscore/LiveTennisAPI rows remain metadata-only here. The guards prevent a
 * delayed list response from moving a live/post event backwards or replacing a
 * newer score with an older one.
 */
export function reconcileSportScoreOwnState(
  current: EvFull,
  candidate: EvFull,
  flip: boolean,
  now: number,
): Partial<EvFull> | null {
  if (current.state === "off") return null;
  if (current.state === "post" && candidate.state !== "post") return null;
  if (current.state === "in" && candidate.state === "pre") return null;

  const sameState = current.state === candidate.state;
  const candidateHs = flip ? candidate.as : candidate.hs;
  const candidateAs = flip ? candidate.hs : candidate.as;
  let hs = candidateHs;
  let as = candidateAs;
  let preserveScore = false;
  if (candidate.state === "pre") {
    // An upcoming row has no score; never erase a score already received from
    // another response while the provider is still saying "Not started".
    hs = current.hs;
    as = current.as;
  } else if (candidate.state === "off") {
    hs = null;
    as = null;
  } else if (
    current.hs != null &&
    current.as != null &&
    (candidateHs == null ||
      candidateAs == null ||
      (current.state !== "pre" && candidateHs + candidateAs < current.hs + current.as))
  ) {
    hs = current.hs;
    as = current.as;
    preserveScore = true;
  }

  const next: Partial<EvFull> = {
    state: candidate.state,
    status: candidate.status || current.status,
    hs,
    as,
  };
  if (preserveScore) {
    next.periods = current.periods;
  } else if (candidate.state === "in" || candidate.state === "post") {
    next.periods = candidate.periods?.map(([home, away]): [number, number] => (flip ? [away, home] : [home, away])) ??
      (sameState ? current.periods : undefined);
  } else if (!sameState) {
    next.periods = undefined;
  }
  if (candidate.state === "post") {
    const reg = candidate.reg ? (flip ? ([candidate.reg[1], candidate.reg[0]] as [number, number]) : candidate.reg) : null;
    next.reg = preserveScore ? current.reg ?? reg : reg ?? (sameState ? current.reg : null);
    if (current.state !== "post") {
      next.finishedAt = current.finishedAt ?? (now - current.ts < 5 * HOUR ? now : current.ts + 2 * HOUR);
    }
  } else if (!sameState) {
    next.reg = null;
  }
  return next;
}

/**
 * Fill provider metadata and, for SportScore-only rows, their own live/final
 * state. It never changes source, ref, line, prediction, or a primary event's
 * state/score. A data-URI placeholder is replaced when a real provider logo is
 * available; valid existing photos are retained.
 */
export function applySportScoreMetadata(
  current: EvFull,
  match: SportScoreMatch,
  alignment: SportScoreAlignment,
  now = Date.now(),
): EvFull | null {
  if (current.cat !== "tennis") return null;
  const candidate = sportScoreMatchToEvent(match, now, "tennis");
  if (!candidate) return null;
  const next: EvFull = { ...current };
  if (current.source === "SportScore") {
    const ownState = reconcileSportScoreOwnState(current, candidate, alignment.flip, now);
    if (!ownState) return null;
    Object.assign(next, ownState);
  }
  next.sportScoreId ??= candidate.sportScoreId;
  next.sportScoreSlug ??= candidate.sportScoreSlug;
  next.sportScoreUrl ??= candidate.sportScoreUrl;
  const homeLogo = alignment.flip ? candidate.awayLogo : candidate.homeLogo;
  const awayLogo = alignment.flip ? candidate.homeLogo : candidate.awayLogo;
  const fillLogo = (existing: string | null | undefined, provider: string | null | undefined) =>
    existing && !existing.startsWith("data:image/") ? existing : provider ?? existing ?? null;
  next.homeLogo = fillLogo(next.homeLogo, homeLogo);
  next.awayLogo = fillLogo(next.awayLogo, awayLogo);
  if (!next.surface && stringField(match.surface)) next.surface = stringField(match.surface);
  if (!next.bo && candidate.bo) next.bo = candidate.bo;
  if (JSON.stringify(next) === JSON.stringify(current)) return null;
  const note = "SportScore: метаданные";
  next.fallbackNote = next.fallbackNote?.includes(note) ? next.fallbackNote : [next.fallbackNote, note].filter(Boolean).join("; ");
  return next;
}

/** Reverse home/away orientation without changing totals or BTTS. */
export function flipSportScoreOdds(odds: Odds): Odds {
  return {
    ...odds,
    books: odds.books.map((book) => ({ ...book, h: book.a, a: book.h, openH: book.openA, openA: book.openH })),
    ot: odds.ot.map((book) => ({ ...book, h: book.a, a: book.h, openH: book.openA, openA: book.openH })),
    dc: odds.dc.map((book) => ({ ...book, hx: book.xa, xa: book.hx })),
    hcps: odds.hcps.map((book) => ({ ...book, line: -book.line, h: book.a, a: book.h, openH: book.openA, openA: book.openH })),
  };
}

export interface SportScoreTennisFallback {
  match: SportScoreMatch;
  home: Game[];
  away: Game[];
  h2h: Game[];
  odds: Odds | null;
  stats: ReturnType<typeof sportScoreStats>;
  incidents: ReturnType<typeof sportScoreIncidents>;
  source: SportScoreSource;
}

export function flipSportScoreStats(stats: SportScoreTennisFallback["stats"]): SportScoreTennisFallback["stats"] {
  return stats.map((row) => ({ ...row, h: row.a, a: row.h, hv: row.av, av: row.hv }));
}

export function flipSportScoreIncidents(incidents: SportScoreTennisFallback["incidents"]): SportScoreTennisFallback["incidents"] {
  return incidents.map((row) => ({ ...row, side: row.side === 1 ? 2 : 1 }));
}

const samePlayer = (slug: string, matchSlug: string, matchName: string): boolean => {
  const a = norm(slug);
  const b = norm(matchSlug || matchName);
  return Boolean(a && b) && (a === b || a === norm(matchName));
};

function teamGames(rows: SportScoreMatch[] | undefined, slug: string, eventTs: number, now: number): Game[] {
  const games: Game[] = [];
  for (const match of rows ?? []) {
    if (!match || typeof match !== "object") continue;
    const home = samePlayer(slug, stringField(match.home_slug), stringField(match.home));
    const away = samePlayer(slug, stringField(match.away_slug), stringField(match.away));
    if (home === away) continue;
    const game = sportScoreMatchToGame(match, home ? "home" : "away", now);
    // The current meeting is not part of a player's previous form.
    if (game && game.ts < eventTs - HOUR) games.push(game);
  }
  return recentGames(games, 10);
}

/**
 * Read-only SportScore detail + optional form/H2H reads. The caller decides
 * whether primary data is missing; terminal events deliberately skip form/H2H
 * to avoid turning fallback ingestion into retroactive model recalculation.
 */
export async function fetchSportScoreTennisFallback(event: EvFull): Promise<SportScoreTennisFallback | null> {
  const selector = event.sportScoreId
    ? { id: event.sportScoreId }
    : event.sportScoreSlug
      ? { slug: event.sportScoreSlug }
      : null;
  if (event.cat !== "tennis" || !selector) return null;
  const detail = await fetchSportScoreMatch("tennis", selector);
  const match = detail.data;
  const alignment = alignSportScoreMatch(match, event);
  const returnedId = sportScoreMatchId(match);
  const ownEvent = event.source === "SportScore" && (!returnedId || !event.sportScoreId || returnedId === event.sportScoreId);
  if (event.sportScoreId && returnedId && returnedId !== event.sportScoreId) return null;
  if (!alignment && !ownEvent) return null;

  const homeSlug = stringField(match.home_slug);
  const awaySlug = stringField(match.away_slug);
  const flip = Boolean(alignment?.flip);
  const appHomeSlug = flip ? awaySlug : homeSlug;
  const appAwaySlug = flip ? homeSlug : awaySlug;
  const includeForm = (event.state === "pre" || event.state === "in") && Boolean(homeSlug && awaySlug);
  let h2hRows: Awaited<ReturnType<typeof fetchSportScoreH2H>> | null = null;
  let homeRows: Awaited<ReturnType<typeof fetchSportScoreTeam>> | null = null;
  let awayRows: Awaited<ReturnType<typeof fetchSportScoreTeam>> | null = null;
  if (includeForm) {
    const [h2h, home, away] = await Promise.allSettled([
      fetchSportScoreH2H("tennis", homeSlug, awaySlug, 20),
      fetchSportScoreTeam("tennis", homeSlug, 30),
      fetchSportScoreTeam("tennis", awaySlug, 30),
    ]);
    h2hRows = h2h.status === "fulfilled" ? h2h.value : null;
    homeRows = home.status === "fulfilled" ? home.value : null;
    awayRows = away.status === "fulfilled" ? away.value : null;
  }

  const h2hGames = h2hRows && appHomeSlug && appAwaySlug
    ? sportScoreH2HToGames(h2hRows.data, appHomeSlug, appAwaySlug, Date.now()).filter((game) => game.ts < event.ts - HOUR)
    : [];
  const fallback: SportScoreTennisFallback = {
    match,
    home: includeForm ? teamGames((flip ? awayRows : homeRows)?.data, appHomeSlug, event.ts, Date.now()) : [],
    away: includeForm ? teamGames((flip ? homeRows : awayRows)?.data, appAwaySlug, event.ts, Date.now()) : [],
    h2h: recentGames(h2hGames, 20),
    odds: sportScoreOddsToOdds(match),
    stats: sportScoreStats(match),
    incidents: sportScoreIncidents(match),
    source: detail.source,
  };
  return {
    ...fallback,
    odds: flip && fallback.odds ? flipSportScoreOdds(fallback.odds) : fallback.odds,
    stats: flip ? flipSportScoreStats(fallback.stats) : fallback.stats,
    incidents: flip ? flipSportScoreIncidents(fallback.incidents) : fallback.incidents,
  };
}
