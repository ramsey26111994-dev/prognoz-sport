import type { EvFull } from "./types";
import { persisted } from "./cache";
import { countryFlagUrl, getJson, initials, norm } from "./http";

/**
 * LiveTennisAPI (https://livetennisapi.com/subscribe/free).
 *
 * Используем только FREE current-state REST endpoints: /matches?status=live|upcoming,
 * /matches/{id} для сверки известного матча и /matches/{id}/score. Ключ читается только на сервере и отправляется в header,
 * а не в URL. Список матчей уже содержит latest score, поэтому фоновый поллинг
 * не обязан делать отдельный запрос scores для каждой карточки.
 *
 * Free tariff: 30 requests/minute and 100/day. The caches and the small per-process
 * daily budget are intentional: a serverless refresh must not turn a user visit
 * into hundreds of paid-looking requests. Responses are shared through `persisted`
 * when DATABASE_URL is available.
 */
const API = "https://api.livetennisapi.com/api/public/v1";
const MINUTE = 60_000;
const HOUR = 3_600_000;
// The free daily allowance is finite: discovery is polled every 20 minutes,
// while an explicit detail read is reserved for reconciliation/on-demand use.
const LIVE_TTL = 20 * MINUTE;
const UPCOMING_TTL = 12 * HOUR;
const SCORE_TTL = 20 * MINUTE;
const DAILY_BUDGET = 95;
const LIVE_LIST_DAILY_BUDGET = 70;
const DETAIL_DAILY_BUDGET = 20;

export type LiveTennisStatus = "live" | "upcoming";

export interface LiveTennisPlayer {
  id?: number;
  name?: string;
  short?: string;
  display_name?: string;
  country?: string | null;
}

export interface LiveTennisScore {
  sets?: unknown;
  games?: unknown;
  points?: unknown;
  server?: 1 | 2 | null;
  is_tiebreak?: boolean | null;
  sequence?: number | null;
  timestamp?: string | null;
}

export interface LiveTennisMatch {
  id: number;
  tournament?: string;
  tournament_id?: string | null;
  tour?: string | null;
  surface?: "hard" | "clay" | "grass" | null;
  indoor?: boolean | null;
  format?: "BO3" | "BO5" | null;
  round?: string | null;
  round_code?: string | null;
  status?: string;
  event_status?: string | null;
  outcome?: string | null;
  winner?: 1 | 2 | null;
  scheduled_time?: string | null;
  live_at?: string | null;
  updated_at?: string | null;
  players?: { p1?: LiveTennisPlayer; p2?: LiveTennisPlayer };
  score?: LiveTennisScore | null;
}

interface LiveTennisPage {
  data?: LiveTennisMatch[];
  meta?: { has_more?: boolean; count?: number; total?: number | null };
}

export interface LiveTennisAlignment {
  /** API p1/p2 are not necessarily our home/away; invert the score when needed. */
  flip: boolean;
  /** Higher is safer; the caller chooses the best event and rejects ties. */
  score: number;
}

const quotaGlobal = globalThis as typeof globalThis & {
  __prognozLiveTennisQuota?: { day: string; calls: number; liveCalls: number; detailCalls: number };
};
const quota = (quotaGlobal.__prognozLiveTennisQuota ??= { day: "", calls: 0, liveCalls: 0, detailCalls: 0 });
// Keep hot-reloaded processes compatible with an older in-memory quota object.
quota.calls ??= 0;
quota.liveCalls ??= 0;
quota.detailCalls ??= 0;

export const liveTennisApiKey = () => process.env.LIVETENNISAPI_KEY?.trim() ?? "";
export const hasLiveTennisApi = () => Boolean(liveTennisApiKey());

/** Count attempted network calls, not cache hits. Refused calls are counted too. */
function claimRequest(path: string, params: Record<string, string | number>): void {
  const day = new Date().toISOString().slice(0, 10);
  if (quota.day !== day) {
    quota.day = day;
    quota.calls = 0;
    quota.liveCalls = 0;
    quota.detailCalls = 0;
  }
  if (quota.calls >= DAILY_BUDGET) throw new Error("LiveTennisAPI: дневной бюджет запросов исчерпан");
  const detail = /^\/matches\/\d+(?:\/score)?$/.test(path);
  if (detail && quota.detailCalls >= DETAIL_DAILY_BUDGET) throw new Error("LiveTennisAPI: дневной бюджет сверок исчерпан");
  const liveList = path === "/matches" && params.status === "live";
  if (liveList && quota.liveCalls >= LIVE_LIST_DAILY_BUDGET) throw new Error("LiveTennisAPI: дневной бюджет live-ленты исчерпан");
  quota.calls++;
  if (liveList) quota.liveCalls++;
  if (detail) quota.detailCalls++;
}

async function request<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  const key = liveTennisApiKey();
  if (!key) throw new Error("LiveTennisAPI: ключ не задан");
  claimRequest(path, params);
  const url = new URL(`${API}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  return getJson<T>(url.toString(), {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    timeout: 10_000,
    // A retry is another call against an already small daily allowance.
    retries: 0,
  });
}

function validMatch(row: LiveTennisMatch): boolean {
  const id = Number(row?.id);
  return Boolean(row && Number.isInteger(id) && id > 0 && row.players?.p1?.name && row.players?.p2?.name);
}

/** Safe result for the explicit LiveTennisAPI health check. */
export interface LiveTennisApiCheckResult {
  ok: boolean;
  configured: boolean;
  matches: number;
  error?: string;
}

/**
 * Explicit, uncached health check for the protected operations workflow.
 * It returns only status/count information and never returns the API key.
 */
export async function checkLiveTennisApi(): Promise<LiveTennisApiCheckResult> {
  if (!hasLiveTennisApi()) {
    return { ok: false, configured: false, matches: 0, error: "LIVETENNISAPI_KEY is not configured" };
  }
  try {
    const response = await request<LiveTennisPage>("/matches", { status: "live", limit: 1, offset: 0 });
    if (!Array.isArray(response?.data)) {
      return { ok: false, configured: true, matches: 0, error: "Invalid LiveTennisAPI response" };
    }
    return { ok: true, configured: true, matches: response.data.length };
  } catch (e) {
    const key = liveTennisApiKey();
    const message = String(e).split(key).join("[redacted]").slice(0, 300);
    return { ok: false, configured: true, matches: 0, error: message };
  }
}

/**
 * Current-state match lists. Live responses are short-lived; upcoming responses
 * are cached for half a day. The live slate is normally below 200 rows; upcoming
 * gets at most two pages so a busy calendar cannot consume the whole budget.
 */
export async function fetchLiveTennisMatches(
  status: LiveTennisStatus,
  window: { from?: string; to?: string } = {},
): Promise<LiveTennisMatch[]> {
  if (!hasLiveTennisApi()) return [];
  const suffix = `${window.from ?? ""}:${window.to ?? ""}`;
  const ttl = status === "live" ? LIVE_TTL : UPCOMING_TTL;
  return persisted(`lta-matches-v1:${status}:${suffix}`, ttl, async () => {
    const rows = new Map<number, LiveTennisMatch>();
    const pages = status === "live" ? 1 : 2;
    for (let page = 0; page < pages; page++) {
      const response = await request<LiveTennisPage>("/matches", {
        status,
        limit: 200,
        offset: page * 200,
        ...(window.from ? { from: window.from } : {}),
        ...(window.to ? { to: window.to } : {}),
      });
      const data = Array.isArray(response?.data) ? response.data : [];
      for (const row of data) if (validMatch(row) && row.status === status) rows.set(Number(row.id), row);
      if (!response?.meta?.has_more || data.length === 0) break;
    }
    return [...rows.values()];
  }, 15 * MINUTE).catch(() => [] as LiveTennisMatch[]);
}

/** Full known match, including a settled status when the free detail route serves it. */
export async function fetchLiveTennisMatch(matchId: number): Promise<LiveTennisMatch | null> {
  if (!hasLiveTennisApi() || !Number.isInteger(matchId) || matchId <= 0) return null;
  return persisted(
    `lta-detail-v1:${matchId}`,
    5 * MINUTE,
    () => request<LiveTennisMatch>(`/matches/${matchId}`),
    5 * MINUTE,
  ).then((row) => (validMatch(row) ? row : null)).catch(() => null);
}

/** Low-latency score read for an explicit on-demand refresh, not a polling loop. */
export async function fetchLiveTennisScore(matchId: number): Promise<LiveTennisScore | null> {
  if (!hasLiveTennisApi() || !Number.isInteger(matchId) || matchId <= 0) return null;
  return persisted(
    `lta-score-v1:${matchId}`,
    SCORE_TTL,
    () => request<LiveTennisScore | null>(`/matches/${matchId}/score`),
    5 * MINUTE,
  ).catch(() => null);
}

const timestamp = (value?: string | null): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const integer = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/** Convert the API's player-major score to our set score and per-set game pairs. */
export function liveTennisScoreParts(score: LiveTennisScore | null | undefined, flip = false): {
  hs: number | null;
  as: number | null;
  periods: [number, number][] | undefined;
} {
  const sets = Array.isArray(score?.sets) ? score.sets : [];
  const games = Array.isArray(score?.games) ? score.games : [];
  const p1Sets = integer(sets[flip ? 1 : 0]);
  const p2Sets = integer(sets[flip ? 0 : 1]);
  const side = (index: number): unknown[] | null => (Array.isArray(games[index]) ? games[index] : null);
  const first = side(flip ? 1 : 0);
  const second = side(flip ? 0 : 1);
  // A ragged or partially null games spine cannot be zipped safely: dropping a
  // middle set would shift every later set onto the wrong opponent.
  if (games.length && (!first || !second || first.length !== second.length)) {
    return { hs: p1Sets, as: p2Sets, periods: undefined };
  }
  const periods: [number, number][] = [];
  for (let i = 0; i < (first?.length ?? 0); i++) {
    const h = integer(first![i]);
    const a = integer(second![i]);
    // Do not invent a missing side of a set or turn null into zero.
    if (h == null || a == null) return { hs: p1Sets, as: p2Sets, periods: undefined };
    periods.push([h, a]);
  }
  return { hs: p1Sets, as: p2Sets, periods: periods.length ? periods : undefined };
}

const surfaceRu = (surface?: string | null): string | null =>
  surface === "hard" ? "Хард" : surface === "clay" ? "Грунт" : surface === "grass" ? "Трава" : null;

/** A LiveTennisAPI-only event deliberately has no Flashscore ref. */
export function liveTennisToEvent(match: LiveTennisMatch): EvFull | null {
  if (!validMatch(match) || (match.status !== "live" && match.status !== "upcoming")) return null;
  const p1 = match.players!.p1!;
  const p2 = match.players!.p2!;
  const live = match.status === "live";
  const scheduled = timestamp(match.scheduled_time) ?? timestamp(match.live_at);
  const ts = scheduled ?? (live ? Date.now() : null);
  if (ts == null) return null;
  const score = live ? liveTennisScoreParts(match.score) : { hs: null, as: null, periods: undefined };
  const surface = surfaceRu(match.surface);
  const tour = match.tour?.toUpperCase() || "TENNIS";
  const homeFlag = countryFlagUrl(p1.country);
  const awayFlag = countryFlagUrl(p2.country);
  return {
    key: `lta-${Number(match.id)}`,
    ltaId: Number(match.id),
    kind: "sport",
    cat: "tennis",
    sport: "Теннис",
    league: match.tournament || "Теннис",
    country: surface ?? tour,
    leagueKey: `tennis:${match.tournament_id ?? match.tournament ?? match.id}`,
    prio: match.tour === "atp" || match.tour === "wta" ? 70 : match.tour === "challenger" ? 58 : 48,
    home: p1.name!,
    away: p2.name!,
    homeAbbr: initials(p1.name!),
    awayAbbr: initials(p2.name!),
    homeLogo: homeFlag,
    awayLogo: awayFlag,
    homeFlag,
    awayFlag,
    homeCountry: p1.country ?? null,
    awayCountry: p2.country ?? null,
    surface,
    ts,
    state: live ? "in" : "pre",
    status: live ? (match.event_status === "Interrupted" ? "Пауза" : "Идёт") : "",
    hs: score.hs,
    as: score.as,
    periods: score.periods,
    bo: match.format === "BO5" ? 5 : match.format === "BO3" ? 3 : null,
    source: "LiveTennisAPI",
    reg: null,
  };
}

const words = (value: string): string[] =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ё/g, "е")
    .toLowerCase()
    .split(/[^a-zа-я0-9]+/i)
    .filter(Boolean);

/**
 * Flashscore often prints "Sinner J." while LiveTennisAPI prints
 * "Jannik Sinner". Compare surnames and explicit initials, not just substrings.
 */
function nameScore(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0;
  const an = norm(a);
  const bn = norm(b);
  if (!an || !bn) return 0;
  if (an === bn) return 2;
  const aw = words(a);
  const bw = words(b);
  const aNames = aw.filter((w) => w.length > 1);
  const bNames = bw.filter((w) => w.length > 1);
  const shared = aNames.filter((w) => w.length >= 4 && bNames.includes(w));
  if (!shared.length) {
    const contained = aNames.some((w) => w.length >= 5 && bNames.some((v) => v.includes(w) || w.includes(v)));
    return contained ? 1 : 0;
  }
  const aInitials = aw.filter((w) => w.length === 1);
  const bInitials = bw.filter((w) => w.length === 1);
  const explicit = [...aInitials, ...bInitials];
  const initialsOf = (list: string[]) => new Set(list.map((w) => w[0]));
  const ai = initialsOf(aNames);
  const bi = initialsOf(bNames);
  // A contradictory initial is stronger evidence than a shared surname.
  if (explicit.some((initial) => (aInitials.includes(initial) ? !bi.has(initial) : !ai.has(initial)))) return 0;
  return explicit.length ? 2 : 1;
}

const playerNames = (player?: LiveTennisPlayer): string[] =>
  [player?.name, player?.short, player?.display_name].filter((x): x is string => Boolean(x));

const eventNames = (event: EvFull, side: "home" | "away"): string[] =>
  side === "home" ? [event.home, event.ref?.hs].filter((x): x is string => Boolean(x)) : [event.away, event.ref?.as].filter((x): x is string => Boolean(x));

const playerScore = (player: LiveTennisPlayer | undefined, event: EvFull, side: "home" | "away"): number => {
  const names = playerNames(player);
  const candidates = eventNames(event, side);
  let best = 0;
  for (const name of names) for (const candidate of candidates) best = Math.max(best, nameScore(name, candidate));
  return best;
};

const tournamentCompatible = (match: LiveTennisMatch, event: EvFull): boolean => {
  const a = norm(match.tournament ?? "");
  const b = norm(event.league);
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
};

const timeCompatible = (match: LiveTennisMatch, event: EvFull): boolean | null => {
  const times = [timestamp(match.scheduled_time), timestamp(match.live_at)].filter((x): x is number => x != null);
  if (!times.length || !event.ts) return null;
  return times.some((time) => Math.abs(time - event.ts) <= 12 * HOUR);
};

/** Find a safe p1/p2 orientation for an existing Flashscore event. */
export function alignLiveTennisMatch(match: LiveTennisMatch, event: EvFull): LiveTennisAlignment | null {
  if (event.cat !== "tennis" || !match.players?.p1 || !match.players?.p2) return null;
  const id = Number(match.id);
  if (!Number.isInteger(id) || id <= 0 || (event.ltaId != null && event.ltaId !== id)) return null;
  if (timeCompatible(match, event) === false || !tournamentCompatible(match, event)) return null;
  const direct = [playerScore(match.players.p1, event, "home"), playerScore(match.players.p2, event, "away")];
  const reverse = [playerScore(match.players.p2, event, "home"), playerScore(match.players.p1, event, "away")];
  const options = [
    { flip: false, parts: direct },
    { flip: true, parts: reverse },
  ]
    .filter((option) => option.parts[0] > 0 && option.parts[1] > 0)
    .map((option) => ({
      flip: option.flip,
      score: option.parts[0] + option.parts[1] + (timeCompatible(match, event) == null ? 0 : 1),
    }))
    .sort((a, b) => b.score - a.score);
  if (!options.length || options[0].score < 2) return null;
  // Equal orientations are not safe enough for a live score update.
  if (options[1] && options[0].score === options[1].score) return null;
  return options[0];
}

function withFallbackNote(event: EvFull, note: string): string {
  if (event.fallbackNote?.includes(note)) return event.fallbackNote;
  return [event.fallbackNote, note].filter(Boolean).join("; ");
}

/**
 * Apply only fallback data to an existing event. A good Flashscore score is
 * never replaced by a possibly stale secondary score. Metadata may fill holes.
 */
export function applyLiveTennisMatch(
  current: EvFull,
  match: LiveTennisMatch,
  alignment: LiveTennisAlignment,
): EvFull | null {
  if (current.cat !== "tennis" || current.state === "post" || current.state === "off") return null;
  if (match.status !== "live" && match.status !== "upcoming") return null;
  const id = Number(match.id);
  if (!Number.isInteger(id) || id <= 0 || (current.ltaId != null && current.ltaId !== id)) return null;
  const live = match.status === "live";
  if (!live && current.state !== "pre") return null;
  const next: EvFull = { ...current };
  const p1 = match.players?.p1;
  const p2 = match.players?.p2;
  const surface = surfaceRu(match.surface);
  if (!next.surface && surface) next.surface = surface;
  if (!next.bo && match.format) next.bo = match.format === "BO5" ? 5 : 3;
  if (!next.homeCountry && p1?.country) next.homeCountry = p1.country;
  if (!next.awayCountry && p2?.country) next.awayCountry = p2.country;
  if (!next.homeFlag) next.homeFlag = countryFlagUrl(p1?.country);
  if (!next.awayFlag) next.awayFlag = countryFlagUrl(p2?.country);

  const fromLta = current.source === "LiveTennisAPI" || Boolean(current.fallbackNote?.includes("LiveTennisAPI"));
  const hasScore = current.hs != null && current.as != null;
  let usedScore = false;
  let usedStatus = false;
  if (live) {
    // Preserve a primary Flashscore score; it is more complete than a fallback.
    if (!fromLta && hasScore && current.state === "in") return null;
    const parts = liveTennisScoreParts(match.score, alignment.flip);
    if ((fromLta || !hasScore) && parts.hs != null && parts.as != null) {
      next.hs = parts.hs;
      next.as = parts.as;
      next.periods = parts.periods ?? (current.hs === parts.hs && current.as === parts.as ? current.periods : undefined);
      usedScore = true;
    }
    if (current.state === "pre" || fromLta || !hasScore) {
      next.state = "in";
      next.status = match.event_status === "Interrupted" ? "Пауза" : "Идёт";
      usedStatus = true;
    }
  }
  if ((usedScore || usedStatus) && current.source !== "LiveTennisAPI") {
    next.fallbackNote = withFallbackNote(current, usedScore ? "Статус и счёт: LiveTennisAPI" : "Статус: LiveTennisAPI");
  }
  return JSON.stringify(next) === JSON.stringify(current) ? null : next;
}

function finalSetsClinched(hs: number, as: number, format: "BO3" | "BO5" | null): boolean {
  if (!format || !Number.isInteger(hs) || !Number.isInteger(as)) return false;
  const target = format === "BO5" ? 3 : 2;
  const high = Math.max(hs, as);
  const low = Math.min(hs, as);
  // A live/truncated tape such as 1:0 is not a final BO3 result. The
  // declared format, not a guessed winner, decides whether the tape is final.
  return high === target && low >= 0 && low < target;
}

function finalPeriods(periods: [number, number][] | undefined, hs: number, as: number): [number, number][] | undefined {
  if (!periods || periods.length !== hs + as) return undefined;
  let homeSets = 0;
  let awaySets = 0;
  for (const [home, away] of periods) {
    if (!Number.isInteger(home) || !Number.isInteger(away) || home < 0 || away < 0 || home === away) return undefined;
    if (home > away) homeSets++;
    else awaySets++;
  }
  return homeSets === hs && awaySets === as ? periods : undefined;
}

function winnerAgrees(winner: 1 | 2 | null | undefined, flip: boolean, hs: number, as: number): boolean {
  if (winner == null) return true;
  if (winner !== 1 && winner !== 2) return false;
  const homeWon = flip ? winner === 2 : winner === 1;
  return homeWon ? hs > as : as > hs;
}

function finishTerminal(
  current: EvFull,
  match: LiveTennisMatch,
  alignment: LiveTennisAlignment,
  finishedAt: number,
  kind: "completed" | "retired" | "walkover",
): EvFull | null {
  const next: EvFull = { ...current, ltaId: Number(match.id) };
  const parts = liveTennisScoreParts(match.score, alignment.flip);
  if (kind === "completed") {
    const hs = parts.hs;
    const as = parts.as;
    const format = match.format === "BO3" || match.format === "BO5" ? match.format : current.bo === 5 ? "BO5" : current.bo === 3 ? "BO3" : null;
    if (hs == null || as == null || !finalSetsClinched(hs, as, format) || !winnerAgrees(match.winner, alignment.flip, hs, as)) return null;
    next.hs = hs;
    next.as = as;
    // If games were withheld or inconsistent, do not reuse a different live
    // tape. A matching, complete primary tape is safe for games-based markets.
    next.periods = finalPeriods(parts.periods, hs, as) ?? finalPeriods(current.hs === hs && current.as === as ? current.periods : undefined, hs, as);
    next.reg = [hs, as];
    next.status = "Завершён";
  } else {
    // Retirement/walkover is an explicit refund, not permission to invent a
    // final score. Fill only an actually reported partial score when we do not
    // already have a primary score; settlement remains void via notPlayed.
    const hasScore = current.hs != null && current.as != null;
    if (parts.hs != null && parts.as != null && (current.source === "LiveTennisAPI" || !hasScore)) {
      next.hs = parts.hs;
      next.as = parts.as;
      next.periods = parts.periods ?? (current.hs === parts.hs && current.as === parts.as ? current.periods : undefined);
    }
    next.reg = null;
    next.status = kind === "retired" ? "Отказ" : "Неявка";
  }
  next.state = "post";
  next.finishedAt = current.finishedAt ?? finishedAt;
  next.fallbackNote = withFallbackNote(current, "Результат: LiveTennisAPI");
  return JSON.stringify(next) === JSON.stringify(current) ? null : next;
}

function cancelTerminal(current: EvFull, match: LiveTennisMatch, finishedAt: number): EvFull | null {
  const next: EvFull = {
    ...current,
    ltaId: Number(match.id),
    state: "off",
    status: match.event_status === "Postponed" ? "Перенесён" : "Отменён",
    reg: null,
    finishedAt: current.finishedAt ?? finishedAt,
  };
  next.fallbackNote = withFallbackNote(current, "Статус: LiveTennisAPI");
  return JSON.stringify(next) === JSON.stringify(current) ? null : next;
}

/**
 * Reconcile a known id after it disappears from the live slate. Only the free
 * detail route for an id already captured from live/upcoming is used; no
 * completed-history listing or name-based archive search is involved.
 *
 * A normal final needs a clinched final set score in the declared/current
 * format. Retirement and walkover are explicit not-played outcomes and never
 * require a final score. Unresolved/abandoned/default records are deliberately
 * left untouched rather than turning a truncated tape into a result.
 */
export function applyLiveTennisResult(
  current: EvFull,
  match: LiveTennisMatch,
  alignment: LiveTennisAlignment,
  finishedAt = Date.now(),
): EvFull | null {
  if (current.cat !== "tennis" || current.state === "post" || current.state === "off") return null;
  const id = Number(match.id);
  if (!Number.isInteger(id) || id <= 0 || (current.ltaId != null && current.ltaId !== id)) return null;
  if (match.status !== "completed" && match.status !== "cancelled") {
    if (match.status !== "live" && match.status !== "upcoming") return null;
    return applyLiveTennisMatch(current, match, alignment);
  }

  const outcome = match.outcome ?? null;
  const eventStatus = match.event_status ?? null;
  const retired = outcome === "retired" || (outcome == null && eventStatus === "Retired");
  const walkover = outcome === "walkover" || (outcome == null && eventStatus === "Walk Over");
  const unresolved =
    outcome === "unresolved" || outcome === "abandoned" || outcome === "default" ||
    (outcome == null && (eventStatus === "Unresolved" || eventStatus === "Defaulted" || eventStatus === "Awarded"));

  // Branch on outcome, as the API specifies, and reject contradictory legacy
  // payloads instead of guessing which field to trust.
  if (retired && eventStatus && eventStatus !== "Retired") return null;
  if (walkover && eventStatus && eventStatus !== "Walk Over") return null;
  if (unresolved) return null;

  if (match.status === "cancelled") {
    if (retired || walkover) return finishTerminal(current, match, alignment, finishedAt, retired ? "retired" : "walkover");
    if (outcome != null || (eventStatus && eventStatus !== "Cancelled" && eventStatus !== "Postponed")) return null;
    return cancelTerminal(current, match, finishedAt);
  }

  if (retired || walkover) return finishTerminal(current, match, alignment, finishedAt, retired ? "retired" : "walkover");
  // For a completed row, outcome=completed is authoritative. Older rows may
  // omit outcome; then Finished/null plus a clinched final tape is sufficient.
  if (outcome != null && outcome !== "completed") return null;
  if (eventStatus && eventStatus !== "Finished") return null;
  return finishTerminal(current, match, alignment, finishedAt, "completed");
}
