import type { EvFull, Odds } from "./types";
import { persisted } from "./cache";
import { UA, sleep } from "./http";
import { participantScore } from "./moviodds";

/**
 * Server-side OddsPapi v4 adapter for esports bookmaker prices.
 *
 * Only whole-match winner markets are accepted. In particular, live odds,
 * exchanges, prediction markets, player props and period-qualified markets are
 * never relabelled as pre-match bookmaker lines.
 */
const API = "https://api.oddspapi.io/v4";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;
const START_DELTA = 6 * HOUR;
const DISCOVERY_WINDOW = 6 * HOUR;

export const ODDS_PAPI_GAMES = ["dota2", "cs2", "lol", "valorant"] as const;
export type OddsPapiGame = (typeof ODDS_PAPI_GAMES)[number];

export interface OddsPapiFixture {
  fixtureId: string;
  sportId: number;
  statusId: number;
  startTime?: string;
  trueStartTime?: string | null;
  participant1Id?: number;
  participant2Id?: number;
  participant1Name?: string;
  participant1ShortName?: string;
  participant2Name?: string;
  participant2ShortName?: string;
  tournamentId?: number;
  tournamentName?: string;
  tournamentSlug?: string;
  [key: string]: unknown;
}

export interface OddsPapiMarketOutcome {
  outcomeId: number | string;
  outcomeName?: string;
}

export interface OddsPapiMarket {
  marketId: number | string;
  sportId?: number | string;
  playerProp?: boolean;
  period?: string;
  marketType?: string;
  marketName?: string;
  handicap?: number | string;
  outcomes?: OddsPapiMarketOutcome[];
}

export interface OddsPapiLookupResult {
  fixture: OddsPapiFixture;
  odds: Odds | null;
  historical: boolean;
}

/** Sanitized account data. The raw response contains api_key and is never returned. */
export interface OddsPapiAccountInfo {
  sportIds: number[] | null;
  bookmakers: string[];
  requestLimit: number | null;
  requestCount: number | null;
  active: boolean;
}

export class OddsPapiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code?: string,
    public readonly retryMs?: number,
  ) {
    super(`OddsPapi: HTTP ${httpStatus}${code ? ` ${code}` : ""}`);
    this.name = "OddsPapiError";
  }
}

type UnknownRecord = Record<string, unknown>;
type ParamValue = string | number | boolean | undefined;

const asRecord = (value: unknown): UnknownRecord | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
const text = (value: unknown): string => (value == null ? "" : String(value).trim());
const finiteNumber = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const timestamp = (value: unknown): number | null => {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const normalized = (value: unknown): string =>
  text(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");

export function oddsPapiKey(): string {
  // This is the variable name used by the official OddsPapi quickstart.
  return process.env.ODDSPAPI_KEY?.trim() ?? "";
}

export function hasOddsPapiApi(): boolean {
  return Boolean(oddsPapiKey());
}

function gameForEvent(ev: EvFull): OddsPapiGame | null {
  if (ev.kind !== "esport") return null;
  return ev.game && (ODDS_PAPI_GAMES as readonly string[]).includes(ev.game) ? (ev.game as OddsPapiGame) : null;
}

function isOddsPapiFixtureId(value: string): boolean {
  return /^(id|pn)[a-zA-Z0-9_-]+$/.test(value);
}

/** Do not put the key in a cache key, log, URL error, or persisted value. */
function keyNamespace(): string {
  const key = oddsPapiKey();
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const RATE_LIMIT_MS: Record<string, number> = {
  odds: 250,
  fixture: 250,
  fixtures: 500,
  "odds-by-tournaments": 500,
  sports: 500,
  tournaments: 500,
  bookmakers: 500,
  markets: 500,
  participants: 500,
  account: 500,
  "historical-odds": 3_000,
};
const endpointQueues = new Map<string, Promise<void>>();
const endpointNextAt = new Map<string, number>();

/**
 * Calls to one endpoint are serialized. There is deliberately no automatic
 * retry: a billable error (including RATE_LIMITED) can consume quota, and the
 * next normal refresh is safer than a tight retry loop.
 */
async function request<T>(path: string, params: Record<string, ParamValue> = {}): Promise<T> {
  const apiKey = oddsPapiKey();
  if (!apiKey) throw new OddsPapiError(401, "MISSING_API_KEY");
  const endpoint = path.split("/").filter(Boolean).at(-1) ?? path;
  const previous = endpointQueues.get(endpoint) ?? Promise.resolve();
  const run = previous.then(async () => {
    const wait = (endpointNextAt.get(endpoint) ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    endpointNextAt.set(endpoint, Date.now() + (RATE_LIMIT_MS[endpoint] ?? 500));

    const url = new URL(`${API}${path}`);
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    url.searchParams.set("apiKey", apiKey);
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = asRecord(asRecord(body)?.error);
      const retryMs = finiteNumber(error?.retryMs) ?? undefined;
      throw new OddsPapiError(response.status, text(error?.code) || undefined, retryMs);
    }
    return body as T;
  });
  endpointQueues.set(
    endpoint,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function cached<T>(
  key: string,
  ttl: number,
  path: string,
  params: Record<string, ParamValue>,
  failTtl = 2 * MINUTE,
): Promise<T> {
  return persisted<T>(`oddspapi:${keyNamespace()}:${key}`, ttl, () => request<T>(path, params), failTtl);
}

function fixtureFrom(value: unknown): OddsPapiFixture | null {
  const raw = asRecord(value);
  if (!raw || !text(raw.fixtureId) || finiteNumber(raw.sportId) == null || finiteNumber(raw.statusId) == null) return null;
  return raw as unknown as OddsPapiFixture;
}

function fixturesFrom(value: unknown): OddsPapiFixture[] {
  const raw = asRecord(value);
  const list = Array.isArray(value) ? value : Array.isArray(raw?.data) ? raw.data : [];
  return list.map(fixtureFrom).filter((item): item is OddsPapiFixture => Boolean(item));
}

function marketsFrom(value: unknown): OddsPapiMarket[] {
  const raw = asRecord(value);
  const list = Array.isArray(value) ? value : Array.isArray(raw?.data) ? raw.data : [];
  return list.flatMap((item) => {
    const market = asRecord(item);
    return market && market.marketId != null && Array.isArray(market.outcomes)
      ? [(market as unknown as OddsPapiMarket)]
      : [];
  });
}

interface Sport {
  sportId: number;
  slug?: string;
  sportName?: string;
}

function sportFrom(value: unknown): Sport | null {
  const raw = asRecord(value);
  const id = finiteNumber(raw?.sportId);
  return raw && id != null ? { sportId: id, slug: text(raw.slug), sportName: text(raw.sportName) } : null;
}

function gameSportScore(game: OddsPapiGame, sport: Sport): number {
  const slug = normalized(sport.slug);
  const name = normalized(sport.sportName);
  const exact: Record<OddsPapiGame, string[]> = {
    dota2: ["dota2", "esportdota2"],
    cs2: ["cs2", "counterstrike2", "esportcounterstrike2"],
    lol: ["lol", "leagueoflegends", "esportleagueoflegends"],
    valorant: ["valorant", "esportvalorant"],
  };
  if (exact[game].includes(slug) || exact[game].includes(name)) return 4;
  if (game === "dota2" && (slug.includes("dota") || name.includes("dota"))) return 2;
  if (game === "cs2" && (["counterstrike", "esportcounterstrike"].includes(slug) || ["counterstrike", "esportcounterstrike"].includes(name))) return 3;
  if (game === "cs2" && (slug.includes("counterstrike") || name.includes("counterstrike") || slug.includes("csgo"))) return 2;
  if (game === "lol" && (slug.includes("leagueoflegends") || name.includes("leagueoflegends"))) return 2;
  if (game === "valorant" && (slug.includes("valorant") || name.includes("valorant"))) return 2;
  return 0;
}

let sportsCache: { namespace: string; at: number; value: Sport[] } | null = null;

async function sports(): Promise<Sport[]> {
  const namespace = keyNamespace();
  if (sportsCache?.namespace === namespace && Date.now() - sportsCache.at < DAY) return sportsCache.value;
  const value = await cached<unknown>("sports", 7 * DAY, "/sports", { language: "en" }, 2 * HOUR);
  const raw = asRecord(value);
  const list = Array.isArray(value) ? value : Array.isArray(raw?.data) ? raw.data : [];
  const result = list.map(sportFrom).filter((item): item is Sport => Boolean(item));
  sportsCache = { namespace, at: Date.now(), value: result };
  return result;
}

async function sportIdFor(game: OddsPapiGame): Promise<number> {
  const candidates = (await sports())
    .map((sport) => ({ sport, score: gameSportScore(game, sport) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!candidates.length) throw new OddsPapiError(403, "SPORT_NOT_COVERED");
  const best = candidates[0].score;
  const ids = [...new Set(candidates.filter((item) => item.score === best).map((item) => item.sport.sportId))];
  if (ids.length !== 1) throw new OddsPapiError(403, "AMBIGUOUS_SPORT");
  return ids[0];
}

let marketsCache: { namespace: string; at: number; value: OddsPapiMarket[] } | null = null;

async function marketCatalogue(): Promise<OddsPapiMarket[]> {
  const namespace = keyNamespace();
  if (marketsCache?.namespace === namespace && Date.now() - marketsCache.at < DAY) return marketsCache.value;
  const value = await cached<unknown>("markets", 7 * DAY, "/markets", { language: "en" }, 2 * HOUR);
  const result = marketsFrom(value);
  if (!result.length) throw new Error("OddsPapi: empty markets catalogue");
  marketsCache = { namespace, at: Date.now(), value: result };
  return result;
}

let accountCache: { namespace: string; at: number; value: OddsPapiAccountInfo } | null = null;

async function accountInfo(): Promise<OddsPapiAccountInfo> {
  const namespace = keyNamespace();
  if (accountCache?.namespace === namespace && Date.now() - accountCache.at < 5 * MINUTE) return accountCache.value;
  const raw = asRecord(await request<unknown>("/account"));
  const subscriptions = Array.isArray(raw?.subscriptions)
    ? raw.subscriptions.map(asRecord).filter((item): item is UnknownRecord => Boolean(item))
    : [];
  const activeSubscriptions = subscriptions.filter((item) => item.is_active === true);
  const currentSubscriptionId = text(raw?.current_subscription_id);
  const active = currentSubscriptionId
    ? activeSubscriptions.find((item) => text(item.subscription_id) === currentSubscriptionId)
    : activeSubscriptions.length === 1
      ? activeSubscriptions[0]
      : undefined;
  if (!active) throw new OddsPapiError(403, activeSubscriptions.length > 1 ? "AMBIGUOUS_SUBSCRIPTION" : "SUBSCRIPTION_INACTIVE");
  const sportIds = Array.isArray(active.sport_ids)
    ? active.sport_ids.map(finiteNumber).filter((id): id is number => id != null)
    : null;
  const bookmakers = asRecord(active.bookmakers) ? Object.keys(asRecord(active.bookmakers)!) : [];
  const value: OddsPapiAccountInfo = {
    sportIds,
    bookmakers,
    requestLimit: finiteNumber(active.request_limit),
    requestCount: finiteNumber(active.request_count),
    active: true,
  };
  // Never retain the raw account response: it contains api_key.
  accountCache = { namespace, at: Date.now(), value };
  return value;
}

/** Public, sanitized account check for a read-only pilot/verification script. */
export async function oddspapiAccount(): Promise<OddsPapiAccountInfo> {
  if (!hasOddsPapiApi()) throw new OddsPapiError(401, "MISSING_API_KEY");
  return accountInfo();
}

const EXCLUDED_BOOK = /polymarket|kalshi|betfair-ex|betfair_exchange|exchange|predictions?/i;

function selectBookmakers(account: OddsPapiAccountInfo): string[] {
  const available = account.bookmakers.filter((slug) => slug && !EXCLUDED_BOOK.test(slug));
  const preferred = ["pinnacle+30", "bet365", "1xbet"];
  const selected = [
    ...preferred.filter((slug) => available.includes(slug)),
    ...available.filter((slug) => !preferred.includes(slug)),
  ].filter((slug, index, list) => list.indexOf(slug) === index);
  if (!selected.length) throw new OddsPapiError(403, "NO_BOOKMAKERS_AVAILABLE");
  // /historical-odds accepts at most three bookmakers.
  return selected.slice(0, 3);
}

function assertAccountAccess(account: OddsPapiAccountInfo, sportId: number): void {
  if (account.sportIds !== null && !account.sportIds.includes(sportId)) {
    throw new OddsPapiError(403, "RESTRICTED_ACCESS");
  }
  if (
    account.requestLimit != null &&
    account.requestLimit > 0 &&
    account.requestCount != null &&
    account.requestCount >= account.requestLimit
  ) {
    throw new OddsPapiError(429, "REQUEST_LIMIT_EXCEEDED");
  }
}

function scheduledStart(fixture: OddsPapiFixture): number | null {
  return timestamp(fixture.startTime) ?? timestamp(fixture.trueStartTime);
}

function participantNames(fixture: OddsPapiFixture, side: 1 | 2): string[] {
  return [
    text(side === 1 ? fixture.participant1Name : fixture.participant2Name),
    text(side === 1 ? fixture.participant1ShortName : fixture.participant2ShortName),
  ].filter(Boolean);
}

function nameScore(value: unknown, names: string[]): number {
  return names.reduce((best, name) => Math.max(best, participantScore(value, name)), 0);
}

function leagueCompatible(a: unknown, b: unknown): boolean {
  const left = normalized(a);
  const right = normalized(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;
  return shorter.length >= 4 && longer.includes(shorter);
}

/**
 * Require both participants and a nearby start. If a provider id is already
 * known it remains authoritative; otherwise a conflicting league is rejected.
 */
export function alignOddsPapiFixture(
  ev: EvFull,
  fixture: OddsPapiFixture,
  sportId: number,
): { flip: boolean } | null {
  if (!gameForEvent(ev) || Number(fixture.sportId) !== sportId) return null;
  const identified = Boolean(ev.oddspapiFixtureId && ev.oddspapiFixtureId === fixture.fixtureId);
  if (ev.oddspapiFixtureId && !identified) return null;
  const start = scheduledStart(fixture);
  if (start == null || !Number.isFinite(ev.ts) || Math.abs(start - ev.ts) > (identified ? 12 * HOUR : START_DELTA)) return null;
  const providerLeague = text(fixture.tournamentName) || text(fixture.tournamentSlug);
  if (!identified && (!providerLeague || !ev.league || !leagueCompatible(providerLeague, ev.league))) return null;
  const first = participantNames(fixture, 1);
  const second = participantNames(fixture, 2);
  if (!first.length || !second.length) return null;
  const direct = [nameScore(ev.home, first), nameScore(ev.away, second)];
  const reverse = [nameScore(ev.home, second), nameScore(ev.away, first)];
  const options = [
    { flip: false, parts: direct, score: direct[0] + direct[1] },
    { flip: true, parts: reverse, score: reverse[0] + reverse[1] },
  ]
    .filter((option) => option.parts.every((score) => score >= 2))
    .sort((a, b) => b.score - a.score);
  if (!options.length) return null;
  if (options[1] && options[0].score === options[1].score) return null;
  return { flip: options[0].flip };
}

async function findFixture(
  ev: EvFull,
  game: OddsPapiGame,
  sportId: number,
): Promise<OddsPapiFixture | null> {
  if (ev.state !== "pre" && ev.state !== "post") return null;
  if (ev.oddspapiFixtureId) {
    if (!isOddsPapiFixtureId(ev.oddspapiFixtureId)) return null;
    const value = await cached<unknown>(`fixture:${ev.oddspapiFixtureId}:${ev.state}`, ev.state === "post" ? 7 * DAY : 5 * MINUTE, "/fixture", {
      fixtureId: ev.oddspapiFixtureId,
      language: "en",
    });
    const fixture = fixtureFrom(value);
    return fixture && alignOddsPapiFixture(ev, fixture, sportId) ? fixture : null;
  }
  if (!Number.isFinite(ev.ts)) return null;
  const statusId = ev.state === "post" ? 2 : 0;
  const bucket = Math.floor(ev.ts / DISCOVERY_WINDOW);
  const from = bucket * DISCOVERY_WINDOW - DISCOVERY_WINDOW;
  const to = from + DAY;
  const value = await cached<unknown>(
    // v2 changes the discovery parameters; do not reuse the old selected-book
    // filtered response after deployment.
    `fixtures:v2:${game}:${statusId}:${bucket}`,
    ev.state === "post" ? 7 * DAY : 15 * MINUTE,
    "/fixtures",
    {
      sportId,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      statusId,
      language: "en",
      // Do not use the selected bookmaker list as a discovery filter. A
      // fixture priced only by another bookmaker would otherwise be invisible
      // before we ever get a chance to read its aligned winner line. The
      // bounded sport/status/time window keeps this lookup small; bookmaker
      // filtering is applied only to the subsequent odds request.
    },
    ev.state === "post" ? 2 * HOUR : 2 * MINUTE,
  );
  const matches = fixturesFrom(value).flatMap((fixture) => {
    const alignment = alignOddsPapiFixture(ev, fixture, sportId);
    return alignment ? [{ fixture, alignment }] : [];
  });
  const unique = [...new Map(matches.map((match) => [match.fixture.fixtureId, match])).values()];
  // Never choose the first of several equally plausible fixtures.
  return unique.length === 1 ? unique[0].fixture : null;
}

function outcomeSide(outcome: OddsPapiMarketOutcome, fixture: OddsPapiFixture): 1 | 2 | null {
  const name = text(outcome.outcomeName);
  const key = normalized(name);
  if (["1", "home", "participant1", "team1", "participant1home", "homeparticipant1", "team1home"].includes(key)) return 1;
  if (["2", "away", "participant2", "team2", "participant2away", "awayparticipant2", "team2away"].includes(key)) return 2;
  const first = nameScore(name, participantNames(fixture, 1));
  const second = nameScore(name, participantNames(fixture, 2));
  if (first >= 2 && first > second) return 1;
  if (second >= 2 && second > first) return 2;
  return null;
}

function winnerMarket(market: OddsPapiMarket, sportId: number): boolean {
  if (Number(market.sportId) !== sportId || market.playerProp === true) return false;
  const period = normalized(market.period);
  if (period !== "result" && period !== "fulltime") return false;
  const type = normalized(market.marketType);
  if (type !== "moneyline" && type !== "1x2") return false;
  const handicap = finiteNumber(market.handicap);
  if (handicap != null && handicap !== 0) return false;
  return Array.isArray(market.outcomes) && market.outcomes.length === 2;
}

function bookEntries(value: unknown): [string, UnknownRecord][] {
  const raw = asRecord(value);
  if (!raw) return [];
  return Object.entries(raw).flatMap(([slug, item]) => {
    const book = asRecord(item);
    return book ? [[slug, book] as [string, UnknownRecord]] : [];
  });
}

function bookPriority(slug: string): number {
  if (/pinnacle/i.test(slug)) return 1;
  if (/bet365/i.test(slug)) return 2;
  return 3;
}

function source(historical: boolean) {
  return {
    name: "OddsPapi",
    status: "ok" as const,
    note: historical
      ? "OddsPapi: первый и последний активный снимок до scheduled start; это не гарантированные официальные opening/closing"
      : "OddsPapi: только активные предматчевые bookmaker-линии whole-match winner",
  };
}

function emptyOdds(historical: boolean): Odds {
  return { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [], source: source(historical) };
}

function priceFromPlayer(player: UnknownRecord | null | undefined): number | null {
  if (!player || player.active !== true || player.exchangeMeta != null) return null;
  const price = finiteNumber(player.price);
  return price != null && price > 1 ? price : null;
}

interface CurrentSides {
  first: number;
  second: number;
}

function currentSides(market: UnknownRecord, meta: OddsPapiMarket, fixture: OddsPapiFixture): CurrentSides | null {
  const outcomes = asRecord(market.outcomes);
  if (!outcomes) return null;
  const sides = new Map<1 | 2, number>();
  for (const [outcomeId, rawOutcome] of Object.entries(outcomes)) {
    const metaOutcome = meta.outcomes?.find((item) => String(item.outcomeId) === outcomeId);
    if (!metaOutcome) continue;
    const side = outcomeSide(metaOutcome, fixture);
    if (!side) continue;
    if (sides.has(side)) return null;
    const outcome = asRecord(rawOutcome);
    const players = asRecord(outcome?.players);
    const price = priceFromPlayer(asRecord(players?.["0"]));
    if (price == null) return null;
    sides.set(side, price);
  }
  const first = sides.get(1);
  const second = sides.get(2);
  return first != null && second != null ? { first, second } : null;
}

function uniqueCurrentLines(lines: { h: number; a: number }[]): { h: number; a: number }[] {
  return lines.filter((line, index) => lines.findIndex((other) => other.h === line.h && other.a === line.a) === index);
}

/** Parse the documented /v4/odds nesting using the stable market catalogue. */
export function parseOddsPapiCurrent(
  fixture: OddsPapiFixture,
  payload: unknown,
  catalogue: OddsPapiMarket[],
  flip: boolean,
  now = Date.now(),
): Odds | null {
  if (Number(fixture.statusId) !== 0) return null;
  const start = scheduledStart(fixture);
  // statusId=0 is not enough by itself: a stale upcoming row must never turn
  // an in-play price into a pre-match bookmaker line.
  if (start == null || start <= now) return null;
  const metas = new Map(catalogue.map((market) => [String(market.marketId), market]));
  const out = emptyOdds(false);
  for (const [slug, book] of bookEntries(asRecord(payload)?.bookmakerOdds)) {
    if (EXCLUDED_BOOK.test(slug) || book.bookmakerIsActive !== true || book.suspended !== false) continue;
    const lines: { h: number; a: number }[] = [];
    for (const [marketId, rawMarket] of Object.entries(asRecord(book.markets) ?? {})) {
      const meta = metas.get(marketId);
      if (!meta || !winnerMarket(meta, Number(fixture.sportId))) continue;
      const market = asRecord(rawMarket);
      if (!market || market.marketActive !== true) continue;
      const sides = currentSides(market, meta, fixture);
      if (!sides) continue;
      lines.push(flip ? { h: sides.second, a: sides.first } : { h: sides.first, a: sides.second });
    }
    const unique = uniqueCurrentLines(lines);
    // Conflicting duplicate lines are omitted instead of choosing one arbitrarily.
    if (unique.length === 1 && lines.length === unique.length) {
      out.books.push({ book: slug, prio: bookPriority(slug), d: null, ...unique[0] });
    }
  }
  out.books.sort((a, b) => a.prio - b.prio || a.book.localeCompare(b.book));
  return out.books.length ? out : null;
}

interface HistoryPoint {
  at: number;
  price: number;
  active: boolean;
}

interface HistorySide {
  open: number;
  close: number;
}

function historicalSides(
  market: UnknownRecord,
  meta: OddsPapiMarket,
  fixture: OddsPapiFixture,
  cutoff: number,
): Map<1 | 2, HistorySide> | null {
  const outcomes = asRecord(market.outcomes);
  if (!outcomes) return null;
  const result = new Map<1 | 2, HistorySide>();
  for (const [outcomeId, rawOutcome] of Object.entries(outcomes)) {
    const metaOutcome = meta.outcomes?.find((item) => String(item.outcomeId) === outcomeId);
    if (!metaOutcome) continue;
    const side = outcomeSide(metaOutcome, fixture);
    if (!side || result.has(side)) return null;
    const outcome = asRecord(rawOutcome);
    const players = asRecord(outcome?.players);
    const rawPoints = players?.["0"];
    if (!Array.isArray(rawPoints)) return null;
    const points: HistoryPoint[] = [];
    for (const rawPoint of rawPoints) {
      const point = asRecord(rawPoint);
      const at = timestamp(point?.createdAt);
      const price = finiteNumber(point?.price);
      if (at == null || at >= cutoff || price == null || price <= 1 || point?.exchangeMeta != null) continue;
      points.push({ at, price, active: point?.active === true });
    }
    points.sort((a, b) => a.at - b.at);
    for (let i = 1; i < points.length; i++) {
      if (points[i].at === points[i - 1].at && points[i].price !== points[i - 1].price) return null;
    }
    const active = points.filter((point) => point.active);
    if (!active.length) return null;
    result.set(side, { open: active[0].price, close: active[active.length - 1].price });
  }
  return result.size === 2 && result.has(1) && result.has(2) ? result : null;
}

/**
 * Parse /v4/historical-odds without treating the newest entry as an opening
 * line. Only active, pre-start entries are used; incomplete markets are omitted.
 */
export function parseOddsPapiHistorical(
  fixture: OddsPapiFixture,
  payload: unknown,
  catalogue: OddsPapiMarket[],
  flip: boolean,
): Odds | null {
  if (Number(fixture.statusId) !== 2) return null;
  // The scheduled start is the safe pre-match cutoff. trueStartTime can be
  // later and already contain in-play prices, so it is only a fallback.
  const cutoff = timestamp(fixture.startTime) ?? timestamp(fixture.trueStartTime);
  if (cutoff == null) return null;
  const metas = new Map(catalogue.map((market) => [String(market.marketId), market]));
  const out = emptyOdds(true);
  for (const [slug, book] of bookEntries(asRecord(payload)?.bookmakers)) {
    if (EXCLUDED_BOOK.test(slug)) continue;
    const lines: { h: number; a: number; openH: number; openA: number }[] = [];
    for (const [marketId, rawMarket] of Object.entries(asRecord(book.markets) ?? {})) {
      const meta = metas.get(marketId);
      if (!meta || !winnerMarket(meta, Number(fixture.sportId))) continue;
      const market = asRecord(rawMarket);
      if (!market) continue;
      const sides = historicalSides(market, meta, fixture, cutoff);
      if (!sides) continue;
      const first = sides.get(1)!;
      const second = sides.get(2)!;
      lines.push(
        flip
          ? { h: second.close, a: first.close, openH: second.open, openA: first.open }
          : { h: first.close, a: second.close, openH: first.open, openA: second.open },
      );
    }
    const unique = lines.filter(
      (line, index) =>
        lines.findIndex(
          (other) => other.h === line.h && other.a === line.a && other.openH === line.openH && other.openA === line.openA,
        ) === index,
    );
    if (unique.length === 1 && lines.length === unique.length) {
      out.books.push({ book: slug, prio: bookPriority(slug), d: null, ...unique[0] });
    }
  }
  out.books.sort((a, b) => a.prio - b.prio || a.book.localeCompare(b.book));
  return out.books.length ? out : null;
}

/**
 * Optional server-side lookup. Without ODDSPAPI_KEY no request is made.
 * Current pre-match lines and settled-fixture history use separate endpoints.
 */
export async function oddspapiLookup(ev: EvFull, now = Date.now()): Promise<OddsPapiLookupResult | null> {
  if (!hasOddsPapiApi()) return null;
  const game = gameForEvent(ev);
  if (!game || (ev.state !== "pre" && ev.state !== "post")) return null;
  if (ev.oddspapiFixtureId && !isOddsPapiFixtureId(ev.oddspapiFixtureId)) return null;
  const account = await accountInfo();
  const sportId = await sportIdFor(game);
  assertAccountAccess(account, sportId);
  const bookmakers = selectBookmakers(account);
  const fixture = await findFixture(ev, game, sportId);
  if (!fixture) return null;
  const alignment = alignOddsPapiFixture(ev, fixture, sportId);
  if (!alignment) return null;
  const statusId = Number(fixture.statusId);
  if (statusId !== 0 && statusId !== 2) return { fixture, odds: null, historical: ev.state === "post" };
  if (ev.state === "post" && statusId !== 2) return { fixture, odds: null, historical: true };
  const start = scheduledStart(fixture);
  if (statusId === 0 && (start == null || start <= now)) {
    return { fixture, odds: null, historical: false };
  }
  const catalogue = await marketCatalogue();
  const bookmakerParam = bookmakers.join(",");
  if (statusId === 2) {
    const history = await cached<unknown>(
      `history:${fixture.fixtureId}:${bookmakerParam}`,
      7 * DAY,
      "/historical-odds",
      { fixtureId: fixture.fixtureId, bookmakers: bookmakerParam },
      2 * HOUR,
    );
    return { fixture, odds: parseOddsPapiHistorical(fixture, history, catalogue, alignment.flip), historical: true };
  }
  const current = await cached<unknown>(
    `current:${fixture.fixtureId}:${bookmakerParam}`,
    5 * MINUTE,
    "/odds",
    { fixtureId: fixture.fixtureId, language: "en", bookmakers: bookmakerParam },
  );
  return { fixture, odds: parseOddsPapiCurrent(fixture, current, catalogue, alignment.flip, now), historical: false };
}
