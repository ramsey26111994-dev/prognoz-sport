import type { Cat, EvFull, Game, Odds, SourceTag, TableRow } from "./types";
import { persisted, SourceError } from "./cache";
import { getJson, initials, norm } from "./http";
import { mergeGameSources } from "./game";
import {
  SPORTSCORE_ATTRIBUTION_TEXT,
  SPORTSCORE_ATTRIBUTION_URL,
  SPORTSCORE_NAME,
  SPORTSCORE_PROVIDER,
  type SportScoreAttribution,
} from "./sportscoreAttribution";

export {
  SPORTSCORE_ATTRIBUTION_TEXT,
  SPORTSCORE_ATTRIBUTION_URL,
  SPORTSCORE_NAME,
  SPORTSCORE_PROVIDER,
  type SportScoreAttribution,
} from "./sportscoreAttribution";

/**
 * SportScore — отдельный read-only адаптер для недостающих данных.
 *
 * Engine подключает его только как дополнительный fallback и не перезаписывает
 * primary score/ref/predictions. Вызывать его нужно после основного источника.
 * Официальный OpenAPI поддерживает football, basketball, cricket и tennis;
 * hockey/ice-hockey в этом списке нет, поэтому они не отправляются в API.
 */
export const SPORTSCORE_SUPPORTED_SPORTS = ["football", "basketball", "cricket", "tennis"] as const;

export type SportScoreSport = (typeof SPORTSCORE_SUPPORTED_SPORTS)[number];
export type SportScoreEventSport = Exclude<SportScoreSport, "cricket">;
export type SportScoreRequestKind = "list" | "detail" | "other";

export class SportScoreUnsupportedSportError extends Error {
  constructor(sport: string) {
    super(`SportScore does not support ${sport}; supported sports: ${SPORTSCORE_SUPPORTED_SPORTS.join(", ")}`);
    this.name = "SportScoreUnsupportedSportError";
  }
}

export function isSportScoreSport(value: string): value is SportScoreSport {
  return (SPORTSCORE_SUPPORTED_SPORTS as readonly string[]).includes(value);
}

export function assertSportScoreSport(value: string): SportScoreSport {
  if (!isSportScoreSport(value)) throw new SportScoreUnsupportedSportError(value);
  return value;
}

/** Cricket есть в API SportScore, но нет в Cat этого приложения. */
export function sportScoreCat(sport: SportScoreSport): Cat | null {
  return sport === "cricket" ? null : sport;
}

export interface SportScoreSource {
  provider: typeof SPORTSCORE_PROVIDER;
  /** Стабильный идентификатор запроса/источника, а не только название провайдера. */
  id: string;
  name: typeof SPORTSCORE_NAME;
  url: string;
  attribution: SportScoreAttribution;
}

export interface SportScoreResponse<T> {
  data: T;
  source: SportScoreSource;
  fetchedAt: number;
  providerUpdated?: string;
}

export function sportScoreSourceTag(status: SourceTag["status"] = "fallback"): SourceTag {
  return {
    name: SPORTSCORE_NAME,
    status,
    note: `Дополнительный источник для недостающих данных. ${SPORTSCORE_ATTRIBUTION_TEXT}: ${SPORTSCORE_ATTRIBUTION_URL}`,
  };
}

/** Сырые поля намеренно типизированы мягко: внешний JSON может отличаться от OpenAPI. */
export interface SportScoreMatch {
  sport?: string;
  id?: string;
  home?: string;
  away?: string;
  home_slug?: string;
  away_slug?: string;
  home_logo?: string;
  away_logo?: string;
  home_score?: unknown;
  away_score?: unknown;
  home_shootout_score?: unknown;
  away_shootout_score?: unknown;
  status?: string;
  status_text?: string;
  time?: string;
  competition?: string;
  competition_slug?: string;
  country?: string;
  url?: string;
  live_minute?: unknown;
  best_of?: unknown;
  periods?: unknown;
  stats?: unknown;
  incidents?: unknown;
  odds?: unknown;
  [key: string]: unknown;
}

export interface SportScoreFixtureOptions {
  date: string;
  competition?: string;
  team?: string;
  status?: "live" | "finished" | "upcoming" | "postponed" | "interrupted" | "abandoned" | "cancelled";
  limit?: number;
}

export interface SportScoreMatchSelector {
  id?: string;
  slug?: string;
}

export interface SportScoreH2HResponse {
  sport?: string;
  team1?: string;
  team2?: string;
  summary?: unknown;
  matches?: SportScoreMatch[];
  [key: string]: unknown;
}

export interface SportScoreStandingGroup {
  group: string;
  rows: TableRow[];
}

/** Локальный бюджет пилота: это не лимит самого SportScore. */
export interface SportScoreQuotaBudgets {
  total: number;
  list: number;
  detail: number;
}

export interface SportScoreQuotaSnapshot extends SportScoreQuotaBudgets {
  day: string;
  calls: number;
  listCalls: number;
  detailCalls: number;
}

const DEFAULT_QUOTA: SportScoreQuotaBudgets = { total: 900, list: 180, detail: 60 };

/**
 * Счетчик считаем до сети, а не после ответа: 403/429/таймаут тоже расходуют
 * попытку. Кэшированные ответы и отказ от кэшированного запроса не считаются.
 */
export class SportScoreQuota {
  private day = "";
  private calls = 0;
  private listCalls = 0;
  private detailCalls = 0;

  constructor(
    private readonly budgets: SportScoreQuotaBudgets = DEFAULT_QUOTA,
    private readonly now: () => number = Date.now,
  ) {}

  claim(kind: SportScoreRequestKind): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.calls = 0;
      this.listCalls = 0;
      this.detailCalls = 0;
    }
    this.calls += 1;
    if (kind === "list") this.listCalls += 1;
    if (kind === "detail") this.detailCalls += 1;
    if (this.calls > this.budgets.total || this.listCalls > this.budgets.list || this.detailCalls > this.budgets.detail) {
      throw new SourceError("rate");
    }
  }

  snapshot(): SportScoreQuotaSnapshot {
    return { ...this.budgets, day: this.day, calls: this.calls, listCalls: this.listCalls, detailCalls: this.detailCalls };
  }
}

const quotaGlobal = globalThis as typeof globalThis & { __prognozSportScoreQuota?: SportScoreQuota };
export const sportScoreQuota = (quotaGlobal.__prognozSportScoreQuota ??= new SportScoreQuota());

const API = "https://sportscore.com/api";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const displayText = (value: unknown): string =>
  typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
const numberValue = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const integerValue = (value: unknown): number | null => {
  const n = numberValue(value);
  return n != null && Number.isInteger(n) && n >= 0 ? n : null;
};
const timestampValue = (value: unknown): number | null => {
  if (typeof value !== "string" || !value.trim()) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : null;
};
const slugValue = (value: unknown, label: string, max = 160): string => {
  const s = text(value);
  if (!s || s.length > max || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(s)) throw new Error(`SportScore: invalid ${label}`);
  return s;
};
const dateValue = (value: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("SportScore: date must be YYYY-MM-DD");
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("SportScore: invalid date");
  return value;
};
const limitValue = (value: number | undefined, max: number): number => {
  const n = value ?? 20;
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`SportScore: limit must be 1..${max}`);
  return n;
};
const slugify = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const safeLogo = (value: unknown): string | null => {
  const raw = text(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "img.thesports.com" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
};

export function sportScoreMatchId(match: SportScoreMatch): string | null {
  if (!match || typeof match !== "object") return null;
  const explicit = text(match.id);
  if (explicit && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(explicit)) return explicit;
  const rawUrl = text(match.url);
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl, SPORTSCORE_ATTRIBUTION_URL);
    if (url.hostname !== "sportscore.com") return null;
    const candidate = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    // Не принимаем slug вида team-a-vs-team-b за stable match id.
    return candidate && !candidate.includes("-vs-") && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

const matchUrl = (match: SportScoreMatch): string | null => {
  const raw = text(match.url);
  if (!raw) return null;
  try {
    const url = new URL(raw, SPORTSCORE_ATTRIBUTION_URL);
    return url.protocol === "https:" && url.hostname === "sportscore.com" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
};

export function sportScoreMatchSlug(match: SportScoreMatch): string | null {
  const explicit = text(match.slug);
  if (explicit && explicit.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(explicit)) return explicit;
  const url = matchUrl(match);
  if (!url) return null;
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const candidate = parts.filter((part) => part.includes("-vs-")).at(-1) ?? null;
  return candidate && candidate.length <= 160 ? candidate : null;
}

const sameTeam = (a: string, b: string): boolean => {
  const x = norm(a);
  const y = norm(b);
  return Boolean(x && y) && x === y;
};

/** Не выдумываем результат для unknown/старого события без подтверждённого статуса. */
export function sportScoreState(status: unknown, ts: number, now: number): EvFull["state"] | null {
  const value = text(status).toLowerCase();
  if (["finished", "post", "ended"].includes(value)) return "post";
  if (["live", "in_play", "in-progress"].includes(value)) return "in";
  if (["upcoming", "scheduled", "pre"].includes(value)) return "pre";
  if (["postponed", "cancelled", "canceled", "abandoned", "off"].includes(value)) return "off";
  if (!value && ts > now) return "pre";
  return null;
}

const scores = (match: SportScoreMatch, state: EvFull["state"]): { hs: number | null; as: number | null } => {
  if (state === "pre" || state === "off") return { hs: null, as: null };
  return { hs: integerValue(match.home_score), as: integerValue(match.away_score) };
};

const periods = (value: unknown): [number, number][] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out: [number, number][] = [];
  for (const item of value) {
    const row = record(item);
    const home = integerValue(row?.home);
    const away = integerValue(row?.away);
    if (home != null && away != null) out.push([home, away]);
  }
  return out.length ? out : undefined;
};

/** Нормализует только события football/basketball/tennis; cricket остаётся сырым API-данным. */
export function sportScoreMatchToEvent(match: SportScoreMatch, now = Date.now(), sportValue?: string): EvFull | null {
  if (!match || typeof match !== "object") return null;
  const requestedSport = sportValue || text(match.sport);
  // Не угадываем football для сырой строки без sport: сетевые методы
  // проставляют sport из envelope, а pure caller может передать третий аргумент.
  if (!requestedSport) return null;
  const sport = assertSportScoreSport(requestedSport);
  const cat = sportScoreCat(sport);
  const id = sportScoreMatchId(match);
  const slug = sportScoreMatchSlug(match);
  const home = text(match.home);
  const away = text(match.away);
  const ts = timestampValue(match.time);
  // A fixture list row may have only a -vs- slug. Keep that row usable with
  // a local key, but never present the slug as a provider match id.
  const localId = id ?? (slug && ts != null ? `slug:${slug}:${ts}` : null);
  if (!cat || !localId || !home || !away || ts == null) return null;
  const state = sportScoreState(match.status, ts, now);
  if (!state) return null;
  const score = scores(match, state);
  const league = text(match.competition) || sport;
  const competitionSlug = text(match.competition_slug) || slugify(league) || "unknown";
  const bestOf = integerValue(match.best_of);
  const event: EvFull = {
    key: `ss:${sport}:${localId}`,
    sportScoreId: id ?? undefined,
    sportScoreSlug: slug ?? undefined,
    sportScoreUrl: matchUrl(match) ?? undefined,
    kind: "sport",
    cat,
    sport,
    league,
    country: text(match.country),
    leagueKey: `ss:${sport}:${competitionSlug}`,
    prio: 50,
    home,
    away,
    homeAbbr: initials(home),
    awayAbbr: initials(away),
    homeLogo: safeLogo(match.home_logo),
    awayLogo: safeLogo(match.away_logo),
    ts,
    state,
    status: text(match.status_text) || match.status || state,
    hs: score.hs,
    as: score.as,
    periods: periods(match.periods),
    bo: sport === "tennis" && bestOf != null && bestOf > 0 ? bestOf : null,
    source: SPORTSCORE_NAME,
    fallbackNote: "SportScore: добавлено только при отсутствии данных основным источником",
  };
  // reg — счёт основного времени/сет для расчёта исхода. Не переносим
  // home_score футбола с овертаймом в reg и не заполняем линию/прогноз.
  if (sport === "tennis" && state === "post" && score.hs != null && score.as != null) event.reg = [score.hs, score.as];
  return event;
}

/** Одна история матча со стороны home или away; для формы и H2H. */
export function sportScoreMatchToGame(match: SportScoreMatch, perspective: "home" | "away", now = Date.now()): Game | null {
  if (!match || typeof match !== "object") return null;
  const id = sportScoreMatchId(match);
  const slug = sportScoreMatchSlug(match);
  const ts = timestampValue(match.time);
  const home = text(match.home);
  const away = text(match.away);
  // The timestamp distinguishes repeated meetings between the same players.
  // This is a local deduplication key, not a fabricated SportScore id.
  const localId = id ?? (slug && ts != null ? `slug:${slug}:${ts}` : null);
  if (!localId || ts == null || !home || !away || sportScoreState(match.status, ts, now) !== "post") return null;
  const hs = integerValue(match.home_score);
  const as = integerValue(match.away_score);
  if (hs == null || as == null) return null;
  const isHome = perspective === "home";
  const gf = isHome ? hs : as;
  const ga = isHome ? as : hs;
  return {
    id: `ss:${localId}`,
    ts,
    opp: isHome ? away : home,
    oppLogo: safeLogo(isHome ? match.away_logo : match.home_logo),
    home: isHome,
    gf,
    ga,
    r: gf > ga ? "W" : gf < ga ? "L" : "D",
    league: text(match.competition),
  };
}

/** H2Hteam1/team2 должны совпасть с обеими сторонами матча, иначе пропускаем запись. */
export function sportScoreH2HToGames(
  payload: unknown,
  team1: string,
  team2: string,
  now = Date.now(),
  matchesTeam: (a: string, b: string) => boolean = sameTeam,
): Game[] {
  const root = record(payload);
  const rows = Array.isArray(root?.matches) ? (root.matches as SportScoreMatch[]) : [];
  const out: Game[] = [];
  const seen = new Set<string>();
  for (const match of rows) {
    if (!match || typeof match !== "object") continue;
    const homeSlug = text(match.home_slug);
    const awaySlug = text(match.away_slug);
    const home = text(match.home);
    const away = text(match.away);
    const firstHome = matchesTeam(team1, homeSlug) || matchesTeam(team1, home);
    const firstAway = matchesTeam(team1, awaySlug) || matchesTeam(team1, away);
    const secondHome = matchesTeam(team2, homeSlug) || matchesTeam(team2, home);
    const secondAway = matchesTeam(team2, awaySlug) || matchesTeam(team2, away);
    const perspective = firstHome && secondAway ? "home" : firstAway && secondHome ? "away" : null;
    if (!perspective) continue;
    const game = sportScoreMatchToGame(match, perspective, now);
    if (game && !seen.has(game.id)) {
      seen.add(game.id);
      out.push(game);
    }
  }
  return out.sort((a, b) => b.ts - a.ts).slice(0, 20);
}

/** Таблицы сохраняем по группам: не смешиваем конференции/группы разных турниров. */
export function sportScoreStandingGroups(payload: unknown): SportScoreStandingGroup[] {
  const root = record(payload);
  if (!Array.isArray(root?.tables)) return [];
  const out: SportScoreStandingGroup[] = [];
  for (const rawTable of root.tables) {
    const table = record(rawTable);
    if (!table || !Array.isArray(table.rows)) continue;
    const rows: TableRow[] = [];
    for (const rawRow of table.rows) {
      const row = record(rawRow);
      const team = text(row?.team);
      const id = text(row?.team_slug) || slugify(team);
      const pos = numberValue(row?.pos);
      if (!team || !id || pos == null || !Number.isInteger(pos) || pos < 1) continue;
      const gf = integerValue(row?.gf);
      const ga = integerValue(row?.ga);
      rows.push({
        pos,
        team,
        id,
        logo: safeLogo(row?.team_logo),
        played: integerValue(row?.p) ?? 0,
        w: integerValue(row?.w) ?? 0,
        d: integerValue(row?.d) ?? 0,
        l: integerValue(row?.l) ?? 0,
        goals: gf != null && ga != null ? `${gf}:${ga}` : "",
        pts: integerValue(row?.pts) ?? 0,
      });
    }
    if (rows.length) out.push({ group: text(table.group), rows });
  }
  return out;
}

export function selectSportScoreTable(groups: SportScoreStandingGroup[], homeId: string, awayId: string): TableRow[] | null {
  const group = groups.find((g) => g.rows.some((r) => r.id === homeId) && g.rows.some((r) => r.id === awayId));
  return group?.rows ?? null;
}

export function sportScoreStats(payload: unknown): { label: string; h: string; a: string; hv: number; av: number }[] {
  const match = matchFromPayload(payload);
  // Tennis details commonly put the protocol in tennis_stats while leaving
  // the generic stats array empty. Generic stats keep priority when present.
  const generic = Array.isArray(match?.stats) ? match.stats : [];
  const tennis = Array.isArray(match?.tennis_stats) ? match.tennis_stats : [];
  const rows = generic.length ? generic : tennis;
  const out: { label: string; h: string; a: string; hv: number; av: number }[] = [];
  for (const raw of rows) {
    const row = record(raw);
    const label = text(row?.label);
    const h = displayText(row?.home);
    const a = displayText(row?.away);
    const hv = numberValue(row?.home) ?? Number.parseFloat(h);
    const av = numberValue(row?.away) ?? Number.parseFloat(a);
    if (!label || (!Number.isFinite(hv) && !Number.isFinite(av))) continue;
    out.push({ label, h, a, hv: Number.isFinite(hv) ? hv : 0, av: Number.isFinite(av) ? av : 0 });
  }
  return out.slice(0, 30);
}

export function sportScoreIncidents(payload: unknown): { side: 1 | 2; min: string; type: string; name: string }[] {
  const match = matchFromPayload(payload);
  if (!Array.isArray(match?.incidents)) return [];
  const out: { side: 1 | 2; min: string; type: string; name: string }[] = [];
  for (const raw of match.incidents) {
    const row = record(raw);
    const side = text(row?.side);
    const type = text(row?.type);
    if ((side !== "home" && side !== "away") || !type) continue;
    out.push({ side: side === "away" ? 2 : 1, min: text(row?.time) || String(numberValue(row?.time) ?? ""), type, name: text(row?.player) });
  }
  return out.slice(0, 24);
}

const oddsValue = (value: unknown): number | null => {
  const n = numberValue(value);
  return n != null && n > 1 ? n : null;
};
const bookName = (value: unknown): string | null => {
  const name = text(value);
  if (!name || /sportscore|predictor|ai\s*model|\bmodel\b/i.test(name)) return null;
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (key.includes("bet365")) return "bet365";
  if (key.includes("williamhill")) return "William Hill";
  if (key.includes("pinnacle")) return "Pinnacle";
  if (key.includes("fonbet")) return "Fonbet";
  return name;
};

/**
 * Берём только реальные bookmaker rows из match.odds. AI Predictor SportScore
 * не является букмекерской линией; corners/cards/fouls не смешиваем с голами.
 */
export function sportScoreOddsToOdds(payload: unknown): Odds | null {
  const match = matchFromPayload(payload);
  const odds = record(match?.odds);
  if (!Array.isArray(odds?.markets)) return null;
  const out: Odds = { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [], source: sportScoreSourceTag() };
  const seen = new Set<string>();
  const add = <T extends { book: string }>(list: T[], item: T, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    list.push(item);
  };
  for (const rawMarket of odds.markets) {
    const market = record(rawMarket);
    const key = text(market?.key).toLowerCase();
    const label = text(market?.label).toLowerCase();
    if (!Array.isArray(market?.rows) || /corner|card|foul/.test(`${key} ${label}`)) continue;
    for (const rawRow of market.rows) {
      const row = record(rawRow);
      const book = bookName(row?.company);
      if (!book) continue;
      const open = (value: unknown) => oddsValue(value);
      if (key === "1x2" || key === "ml") {
        const h = oddsValue(row?.home);
        const d = oddsValue(row?.draw);
        const a = oddsValue(row?.away);
        if (h && a && (d || market?.type === "2way")) {
          add(out.books, { book, prio: 8, h, d: d ?? null, a, openH: open(row?.open_home), openD: open(row?.open_draw), openA: open(row?.open_away) }, `ml:${book}:${d ? "3" : "2"}`);
        }
      } else if (key === "ah") {
        const line = numberValue(row?.line);
        const h = oddsValue(row?.home);
        const a = oddsValue(row?.away);
        if (line != null && h && a) add(out.hcps, { book, prio: 8, line, unit: null, h, a, openH: open(row?.open_home), openA: open(row?.open_away) }, `ah:${book}:${line}`);
      } else if (key === "ou") {
        const line = numberValue(row?.line);
        const over = oddsValue(row?.over);
        const under = oddsValue(row?.under);
        if (line != null && line > 0 && over && under) add(out.totals, { book, prio: 8, line, unit: null, over, under, openOver: open(row?.open_over), openUnder: open(row?.open_under) }, `ou:${book}:${line}`);
      } else if (key === "btts") {
        const yes = oddsValue(row?.yes);
        const no = oddsValue(row?.no);
        if (yes && no) add(out.btts, { book, prio: 8, yes, no, openYes: open(row?.open_yes), openNo: open(row?.open_no) }, `btts:${book}`);
      } else if (key === "dc") {
        const hx = oddsValue(row?.hx);
        const xa = oddsValue(row?.xa);
        if (hx && xa) add(out.dc, { book, prio: 8, hx, xa }, `dc:${book}`);
      } else if (key === "ot") {
        const h = oddsValue(row?.home);
        const a = oddsValue(row?.away);
        if (h && a) add(out.ot, { book, prio: 8, h, a, openH: open(row?.open_home), openA: open(row?.open_away) }, `ot:${book}`);
      }
    }
  }
  return out.books.length || out.ot.length || out.dc.length || out.btts.length || out.totals.length || out.hcps.length ? out : null;
}

/** Primary остаётся приоритетным; SportScore добивает только отсутствующую форму/H2H. */
export function fillSportScoreGames(primary: Game[] | undefined, fallback: Game[] | undefined, limit = 10): Game[] {
  return mergeGameSources(primary, fallback, limit);
}

/** Не заменяем существующую линию целиком: fallback используется только при пустом primary. */
export function fillSportScoreOdds(primary: Odds | null | undefined, fallback: Odds | null | undefined): Odds | null {
  const hasLines = (value: Odds | null | undefined) =>
    Boolean(value && [value.books, value.ot, value.dc, value.btts, value.totals, value.hcps].some((list) => Array.isArray(list) && list.length > 0));
  return hasLines(primary) ? primary! : fallback ?? primary ?? null;
}

const matchFromPayload = (payload: unknown): Record<string, unknown> | null => {
  const root = record(payload);
  if (!root) return null;
  const nested = record(root.match);
  if (nested) return nested;
  // Network functions return the match itself; pure parsers also accept the
  // original { match: ... } envelope for convenient fixture diagnostics.
  return root.home || root.away || root.odds || root.stats || root.incidents ? root : null;
};

const requiredRecord = (raw: unknown): Record<string, unknown> => {
  const value = record(raw);
  if (!value) throw new SourceError("error");
  return value;
};
const requiredMatches = (raw: unknown): SportScoreMatch[] => {
  const value = requiredRecord(raw);
  if (!Array.isArray(value.matches)) throw new SourceError("error");
  return value.matches.filter((match) => Boolean(record(match))) as SportScoreMatch[];
};
const requiredMatch = (raw: unknown): SportScoreMatch => {
  const value = requiredRecord(raw);
  const match = record(value.match);
  if (!match) throw new SourceError("error");
  return match as SportScoreMatch;
};
const withSport = (match: SportScoreMatch, sport: SportScoreSport): SportScoreMatch => ({
  ...match,
  sport: text(match.sport) || sport,
});
const withSports = (matches: SportScoreMatch[], sport: SportScoreSport): SportScoreMatch[] => matches.map((match) => withSport(match, sport));

async function cached<T>(
  key: string,
  url: string,
  kind: SportScoreRequestKind,
  ttl: number | ((value: SportScoreResponse<T>) => number),
  validate: (raw: unknown) => T,
): Promise<SportScoreResponse<T>> {
  return persisted(`sportscore:v1:${key}`, ttl, async () => {
    sportScoreQuota.claim(kind);
    const raw = await getJson<unknown>(url, {
      headers: { Accept: "application/json" },
      retries: 0,
      timeout: 10_000,
    });
    const data = validate(raw);
    const source: SportScoreSource = {
      provider: SPORTSCORE_PROVIDER,
      id: `sportscore:${key}`,
      name: SPORTSCORE_NAME,
      url,
      attribution: { text: SPORTSCORE_ATTRIBUTION_TEXT, url: SPORTSCORE_ATTRIBUTION_URL },
    };
    return { data, source, fetchedAt: Date.now(), providerUpdated: text(requiredRecord(raw).updated) || undefined };
  }, 5 * MINUTE);
}

const apiUrl = (path: string, params: Record<string, string | number>): string => {
  const url = new URL(`${API}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  return url.toString();
};

const fixturesTtl = (response: SportScoreResponse<SportScoreMatch[]>): number => {
  if (response.data.some((m) => text(m.status).toLowerCase() === "live")) return MINUTE;
  if (response.data.some((m) => ["upcoming", "scheduled"].includes(text(m.status).toLowerCase()))) return 15 * MINUTE;
  return DAY;
};
const matchTtl = (response: SportScoreResponse<SportScoreMatch>): number => {
  const status = text(response.data.status).toLowerCase();
  if (status === "live") return MINUTE;
  if (["finished", "post", "ended"].includes(status)) return DAY;
  return 15 * MINUTE;
};

export async function fetchSportScoreFixtures(sportValue: string, options: SportScoreFixtureOptions): Promise<SportScoreResponse<SportScoreMatch[]>> {
  const sport = assertSportScoreSport(sportValue);
  const date = dateValue(options.date);
  const limit = limitValue(options.limit, 200);
  const competition = options.competition ? slugValue(options.competition, "competition") : undefined;
  const team = options.team ? slugValue(options.team, "team") : undefined;
  const params: Record<string, string | number> = { sport, date, limit };
  if (competition) params.competition = competition;
  if (team) params.team = team;
  if (options.status) params.status = options.status;
  const key = `fixtures:${sport}:${date}:${competition ?? ""}:${team ?? ""}:${options.status ?? ""}:${limit}`;
  return cached(key, apiUrl("/v1/fixtures/", params), "list", fixturesTtl, (raw) => withSports(requiredMatches(raw), sport));
}

export async function fetchSportScoreMatches(sportValue: string, limitValueInput = 20): Promise<SportScoreResponse<SportScoreMatch[]>> {
  const sport = assertSportScoreSport(sportValue);
  const limit = limitValue(limitValueInput, 50);
  const key = `widget-matches:${sport}:${limit}`;
  return cached(key, apiUrl("/widget/matches/", { sport, limit }), "list", fixturesTtl, (raw) => withSports(requiredMatches(raw), sport));
}

export async function fetchSportScoreMatch(sportValue: string, selector: SportScoreMatchSelector): Promise<SportScoreResponse<SportScoreMatch>> {
  const sport = assertSportScoreSport(sportValue);
  const id = selector.id ? slugValue(selector.id, "match id", 128) : undefined;
  const slug = !id && selector.slug ? slugValue(selector.slug, "match slug") : undefined;
  if (!id && !slug) throw new Error("SportScore: match id or slug is required");
  const params: Record<string, string | number> = { sport, ...(id ? { id } : { slug: slug! }) };
  const key = `match:${sport}:${id ?? slug}`;
  return cached(key, apiUrl("/v1/match/", params), "detail", matchTtl, (raw) => withSport(requiredMatch(raw), sport));
}

export async function fetchSportScoreH2H(
  sportValue: string,
  team1Value: string,
  team2Value: string,
  limitInput = 20,
): Promise<SportScoreResponse<SportScoreH2HResponse>> {
  const sport = assertSportScoreSport(sportValue);
  const team1 = slugValue(team1Value, "team1");
  const team2 = slugValue(team2Value, "team2");
  const limit = limitValue(limitInput, 50);
  const key = `h2h:${sport}:${team1}:${team2}:${limit}`;
  return cached(key, apiUrl("/v1/h2h/", { sport, team1, team2, limit }), "other", 6 * HOUR, (raw) => {
    const value = requiredRecord(raw);
    if (!Array.isArray(value.matches)) throw new SourceError("error");
    return value as SportScoreH2HResponse;
  });
}

export async function fetchSportScoreStandings(sportValue: string, slug: string): Promise<SportScoreResponse<unknown>> {
  const sport = assertSportScoreSport(sportValue);
  const competition = slugValue(slug, "competition");
  const key = `standings:${sport}:${competition}`;
  return cached(key, apiUrl("/v1/standings/", { sport, slug: competition }), "other", HOUR, (raw) => {
    const value = requiredRecord(raw);
    if (!Array.isArray(value.tables)) throw new SourceError("error");
    return value;
  });
}

export async function fetchSportScoreSearch(
  sportValue: string,
  query: string,
  limitInput = 8,
): Promise<SportScoreResponse<unknown>> {
  const sport = assertSportScoreSport(sportValue);
  const q = text(query);
  if (q.length < 2 || q.length > 100) throw new Error("SportScore: query must contain 2..100 characters");
  const limit = limitValue(limitInput, 20);
  const key = `search:${sport}:${q.toLowerCase()}:${limit}`;
  return cached(key, apiUrl("/v1/search/", { sport, q, limit }), "other", 6 * HOUR, requiredRecord);
}

export async function fetchSportScoreTeam(
  sportValue: string,
  team: string,
  limitInput = 20,
): Promise<SportScoreResponse<SportScoreMatch[]>> {
  const sport = assertSportScoreSport(sportValue);
  const slug = slugValue(team, "team");
  const limit = limitValue(limitInput, 30);
  const key = `team:${sport}:${slug}:${limit}`;
  return cached(key, apiUrl("/v1/team/", { sport, slug, limit }), "list", 30 * MINUTE, (raw) => withSports(requiredMatches(raw), sport));
}
