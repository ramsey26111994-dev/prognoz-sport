import type { EvFull, Odds } from "./types";
import { getJson } from "./http";

const API = "https://moviodds.com/odds";
const HOUR = 3_600_000;
const BOARD_TTL = 15 * 60_000;
const MAX_START_DELTA = 6 * HOUR;
const BOOK = "bet365";
const BOOK_PRIO = 3;

// Temporary Preview diagnostics: never log the API key, headers, names, or response body.
const debug = (message: string, fields: Record<string, unknown> = {}) =>
  console.log(`[moviodds] ${message}`, JSON.stringify(fields));

export type MovioddsSport = "tennis" | "esports";

export interface MovioddsQuote {
  group_id?: string | number;
  group_name?: string;
  market_id?: string | number;
  market_key?: string;
  period?: string;
  label?: string;
  side?: string;
  line?: string | number;
  handicap?: string | number;
  n2?: string;
  odds_dec?: string | number;
  suspended?: boolean;
  phase?: string;
  sel_id?: string | number;
}

export interface MovioddsMatch {
  id?: string;
  sport?: string;
  home: string;
  away: string;
  league?: string;
  kickoff_utc?: string;
  in_play?: boolean;
  quotes?: MovioddsQuote[];
  group_status?: Record<string, { stale?: boolean }>;
}

export interface MovioddsMatchHit {
  match: MovioddsMatch;
  /** Источник назвал гостей хозяевами относительно нашего события. */
  flip: boolean;
  nameScore: number;
  delta: number;
}

interface MovioddsBoard {
  matches?: MovioddsMatch[];
}

export function hasMovioddsApi(): boolean {
  return Boolean(process.env.MOVIODDS_API_KEY?.trim());
}

const text = (value: unknown) => (value == null ? "" : String(value));
const plain = (value: unknown) =>
  text(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ё/g, "е")
    .toLowerCase();
const words = (value: unknown) => plain(value).split(/[^a-zа-я0-9]+/i).filter(Boolean);
const key = (value: unknown) => words(value).join("");

// bet365 и вики иногда используют разные короткие названия команд.
const TEAM_ALIASES: Record<string, string> = {
  navi: "natusvincere",
  natusvincere: "natusvincere",
  faze: "fazeclan",
  fazeclan: "fazeclan",
  g2: "g2esports",
  g2esports: "g2esports",
  vitality: "teamvitality",
  teamvitality: "teamvitality",
  spirit: "teamspirit",
  teamspirit: "teamspirit",
  liquid: "teamliquid",
  teamliquid: "teamliquid",
  heroic: "heroicesports",
  heroicesports: "heroicesports",
};

function canonicalTeam(value: unknown): string {
  const k = key(value);
  return TEAM_ALIASES[k] ?? k;
}

const GENERIC_TEAM_WORDS = new Set(["team", "esport", "esports", "club", "academy"]);

/**
 * Сравнение имён conservative: нужны оба участника, а не одна похожая подстрока.
 * Поддерживаем «Sinner J.» ↔ «Jannik Sinner» и короткие названия команд.
 */
export function participantScore(a: unknown, b: unknown): number {
  if (!text(a) || !text(b)) return 0;
  const ak = key(a);
  const bk = key(b);
  if (!ak || !bk) return 0;
  if (ak === bk || (canonicalTeam(a) === canonicalTeam(b) && canonicalTeam(a).length > 1)) return 4;

  const aw = words(a);
  const bw = words(b);
  // "Team" alone is not evidence that two different esports teams match.
  const ac = aw.filter((w) => w.length > 1 && !GENERIC_TEAM_WORDS.has(w));
  const bc = bw.filter((w) => w.length > 1 && !GENERIC_TEAM_WORDS.has(w));
  const shared = ac.filter((w) => w.length >= 4 && bc.includes(w));
  if (!shared.length) {
    // Containment is only a weak fallback; it still needs a meaningful length.
    if ((ak.length >= 5 && bk.includes(ak)) || (bk.length >= 5 && ak.includes(bk))) return 2;
    return 0;
  }

  const aInitials = aw.filter((w) => w.length === 1).map((w) => w[0]);
  const bInitials = bw.filter((w) => w.length === 1).map((w) => w[0]);
  const aGiven = ac.filter((w) => !shared.includes(w));
  const bGiven = bc.filter((w) => !shared.includes(w));
  const ai = new Set(aGiven.map((w) => w[0]));
  const bi = new Set(bGiven.map((w) => w[0]));
  // Противоречащие инициалы не дают совпадения, даже если фамилия одна.
  if ([...aInitials, ...bInitials].some((initial) => (aInitials.includes(initial) ? !bi.has(initial) : !ai.has(initial)))) return 0;
  return shared.some((w) => w.length >= 5) ? 3 : 2;
}

function gameFromLeague(league: unknown): string | null {
  const k = key(league);
  if (!k) return null;
  if (/^(cs2|csgo|counterstrike)/.test(k) || k.includes("counterstrike")) return "cs2";
  if (/^(dota2|dota)/.test(k)) return "dota2";
  if (/^(lol|leagueoflegends)/.test(k)) return "lol";
  if (/^(valorant|val)/.test(k)) return "valorant";
  if (/^(pubg|battlegrounds)/.test(k)) return "pubg";
  if (/^(r6|rainbow6)/.test(k)) return "r6";
  if (/^(rl|rocketleague)/.test(k)) return "rl";
  return null;
}

function compatibleGame(ev: EvFull, match: MovioddsMatch): boolean {
  if (ev.kind !== "esport" || !ev.game) return true;
  const providerGame = gameFromLeague(match.league);
  // The provider documents the game at the start of the league name. If it
  // cannot be identified, do not guess that two similarly named teams are the
  // same Dota/CS/LoL fixture.
  return providerGame === ev.game;
}

function startOf(match: MovioddsMatch): number | null {
  if (!match.kickoff_utc) return null;
  const ts = Date.parse(match.kickoff_utc);
  return Number.isFinite(ts) ? ts : null;
}

function leagueBonus(ev: EvFull, match: MovioddsMatch): number {
  const a = key(ev.league);
  const b = key(match.league);
  if (!a || !b) return 0;
  return a === b || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b)) ? 2 : 0;
}

/**
 * Сопоставляем именно пару участников и стартовое время. Два равных кандидата
 * не угадываем: возвращаем null, а не случайные коэффициенты.
 */
export function matchMovioddsEvent(ev: EvFull, matches: MovioddsMatch[]): MovioddsMatchHit | null {
  if (ev.state !== "pre" || !Number.isFinite(ev.ts) || ev.ts < Date.now() - 5 * 60_000) return null;
  const sport: MovioddsSport | null = ev.cat === "tennis" ? "tennis" : ev.kind === "esport" ? "esports" : null;
  if (!sport) return null;
  const candidates: MovioddsMatchHit[] = [];
  const seen = new Set<string>();
  const rejections: Record<string, number> = {};
  const samples: Record<string, unknown>[] = [];
  const reject = (
    index: number,
    reason: string,
    match: MovioddsMatch,
    extra: Record<string, unknown> = {},
  ) => {
    rejections[reason] = (rejections[reason] ?? 0) + 1;
    if (samples.length < 8) {
      samples.push({
        index,
        reason,
        providerSport: match.sport,
        providerLeague: match.league,
        kickoffUtc: match.kickoff_utc,
        ...extra,
      });
    }
  };
  const logMatch = (extra: Record<string, unknown> = {}) =>
    debug("match", {
      sport,
      eventGame: ev.game,
      eventLeague: ev.league,
      boardMatches: matches.length,
      candidates: candidates.length,
      rejections,
      samples,
      ...extra,
    });

  for (const [index, match] of matches.entries()) {
    if (!match || match.in_play === true || !match.home || !match.away) {
      if (match) reject(index, match.in_play === true ? "in_play" : "missing_participants", match);
      continue;
    }
    if (match.sport && key(match.sport) !== sport) {
      reject(index, "sport_mismatch", match);
      continue;
    }
    if (!compatibleGame(ev, match)) {
      reject(index, "game_mismatch", match);
      continue;
    }
    const identity = match.id ?? `${match.home}|${match.away}|${match.kickoff_utc ?? ""}`;
    if (seen.has(identity)) {
      reject(index, "duplicate", match);
      continue;
    }
    seen.add(identity);
    const ts = startOf(match);
    if (ts == null) {
      reject(index, "missing_kickoff", match);
      continue;
    }
    const delta = Math.abs(ts - ev.ts);
    if (delta > MAX_START_DELTA) {
      reject(index, "time_delta", match, { deltaHours: Math.round((delta / HOUR) * 10) / 10 });
      continue;
    }

    const direct = [participantScore(ev.home, match.home), participantScore(ev.away, match.away)];
    const reverse = [participantScore(ev.home, match.away), participantScore(ev.away, match.home)];
    const options = [
      { flip: false, parts: direct, score: direct[0] + direct[1] },
      { flip: true, parts: reverse, score: reverse[0] + reverse[1] },
    ]
      .filter((option) => option.parts.every((score) => score >= 2))
      .sort((a, b) => b.score - a.score);
    if (!options.length) {
      reject(index, "participant_mismatch", match, { direct, reverse });
      continue;
    }
    if (options[1] && options[0].score === options[1].score) {
      reject(index, "ambiguous_orientation", match, { direct, reverse });
      continue;
    }
    const option = options[0];
    candidates.push({
      match,
      flip: option.flip,
      nameScore: option.score + leagueBonus(ev, match),
      delta,
    });
  }

  if (!candidates.length) {
    logMatch();
    return null;
  }
  candidates.sort((a, b) => b.nameScore - a.nameScore || a.delta - b.delta);
  const best = candidates[0];
  // Похожие пары в близкое время не должны становиться «лучшей» линией.
  if (candidates.slice(1).some((c) => c.nameScore === best.nameScore && Math.abs(c.delta - best.delta) < 30 * 60_000)) {
    logMatch({ ambiguous: true });
    return null;
  }
  logMatch();
  return best;
}

const price = (quote: MovioddsQuote): number | null => {
  const value = Number(quote.odds_dec);
  return Number.isFinite(value) && value > 1 ? value : null;
};

function usableQuotes(match: MovioddsMatch): MovioddsQuote[] {
  if (!Array.isArray(match.quotes)) return [];
  return match.quotes.filter((quote) => {
    if (!quote || quote.suspended === true || price(quote) == null) return false;
    // No phase means pre-match. Any explicit non-prematch phase is not a
    // current pre-match line, even if the fixture flag is inconsistent.
    const phase = text(quote.phase).toLowerCase();
    if (phase && phase !== "prematch") return false;
    // stale — последняя известная цена, а не подтверждённая текущая линия.
    return !match.group_status?.[text(quote.group_id)]?.stale;
  });
}

function marketKey(quote: MovioddsQuote): string {
  // market_key is derived from group_id + period. Do not use it as an
  // additional grouping key: a response may omit it on only one selection.
  return [quote.group_id, quote.group_name, quote.market_id, quote.period]
    .map((value) => text(value))
    .join("|");
}

function groupQuotes(quotes: MovioddsQuote[], predicate: (quote: MovioddsQuote) => boolean): Map<string, MovioddsQuote[]> {
  const groups = new Map<string, MovioddsQuote[]>();
  for (const quote of quotes) {
    if (!predicate(quote)) continue;
    const k = marketKey(quote);
    groups.set(k, [...(groups.get(k) ?? []), quote]);
  }
  return groups;
}

function explicitSide(quote: MovioddsQuote): 0 | 1 | null {
  const side = key(quote.side);
  if (side === "h" || side === "home" || side === "1") return 0;
  if (side === "a" || side === "away" || side === "2") return 1;
  // Full Time Result uses n2=1/X/2 while its label contains the team name.
  const resultSide = key(quote.n2);
  if (resultSide === "1") return 0;
  if (resultSide === "2") return 1;
  // A numeric label such as "+1.5" is a handicap, not a 1/2 side.
  const label = key(quote.label);
  if (label === "h" || label === "home") return 0;
  if (label === "a" || label === "away") return 1;
  return null;
}

function bestSide(value: unknown, first: unknown, second: unknown): 0 | 1 | null {
  if (!text(value)) return null;
  const a = participantScore(value, first);
  const b = participantScore(value, second);
  if (a >= 2 && a > b) return 0;
  if (b >= 2 && b > a) return 1;
  return null;
}

function quoteSide(quote: MovioddsQuote, ev: EvFull, hit: MovioddsMatchHit): 0 | 1 | null {
  const explicit = explicitSide(quote);
  if (explicit != null) return explicit;
  for (const value of [quote.label, quote.side, quote.n2]) {
    const fromProvider = bestSide(value, hit.match.home, hit.match.away);
    if (fromProvider != null) return fromProvider;
    // Иногда quote использует имя из нашего расписания, а match — alias.
    const fromEvent = bestSide(value, ev.home, ev.away);
    if (fromEvent != null) return hit.flip ? (fromEvent === 0 ? 1 : 0) : fromEvent;
  }
  return null;
}

function uniqueSide(
  quotes: MovioddsQuote[],
  side: 0 | 1,
  ev: EvFull,
  hit: MovioddsMatchHit,
): MovioddsQuote | null {
  const found = quotes.filter((quote) => quoteSide(quote, ev, hit) === side);
  return found.length === 1 ? found[0] : null;
}

function isWinner(quote: MovioddsQuote, ev: EvFull): boolean {
  const group = key(quote.group_name);
  const line = key(quote.line);
  const fullMatch = !key(quote.period);
  const gridWinner = fullMatch && line === "towin" && (group === "game" || group === "match" || group === "matchlines");
  if (ev.cat === "tennis") return fullMatch && (text(quote.group_id) === "83" || group === "towinmatch" || line === "towinmatch" || gridWinner);
  return fullMatch && (
    (group === "matchlines" && (line === "towin" || !line)) ||
    group === "towinmatch" ||
    line === "towinmatch" ||
    gridWinner
  );
}

function hasWord(value: unknown, word: string): boolean {
  return words(value).includes(word);
}

function numberFrom(value: unknown): number | null {
  const match = text(value).replace(",", ".").match(/[-+]?\d+(?:\.\d+)?/);
  if (!match) return null;
  const valueNumber = Number(match[0]);
  return Number.isFinite(valueNumber) ? valueNumber : null;
}

function signedNumber(value: unknown): number | null {
  const match = text(value).replace(",", ".").match(/([+-])\s*(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const n = Number(match[2]);
  return Number.isFinite(n) ? (match[1] === "-" ? -n : n) : null;
}

// Bet365 uses both integer and half-integer lines for games/maps. Do not
// restrict the adapter to .5 lines and silently discard real markets.
function lineNumber(value: unknown): number | null {
  const n = numberFrom(value);
  if (n == null || n <= 0) return null;
  const fraction = Math.abs(n - Math.round(n));
  const half = Math.abs(n - (Math.floor(n) + 0.5));
  return fraction < 1e-9 || half < 1e-9 ? n : null;
}

function totalPart(quote: MovioddsQuote): { side: "over" | "under"; line: number } | null {
  const sideValues = [quote.side, quote.label, quote.line];
  const over = sideValues.some((value) => hasWord(value, "over") || words(value).includes("o")) || key(quote.side) === "o";
  const under = sideValues.some((value) => hasWord(value, "under") || words(value).includes("u")) || key(quote.side) === "u";
  if (over === under) return null;
  for (const value of [quote.line, quote.handicap, quote.label, quote.side]) {
    const line = lineNumber(value);
    if (line != null) return { side: over ? "over" : "under", line };
  }
  return null;
}

function isFullMatchTotal(quote: MovioddsQuote, ev: EvFull): boolean {
  if (key(quote.period)) return false;
  const group = key(quote.group_name);
  const line = key(quote.line);
  const unitText = key([quote.group_name, quote.line, quote.label, quote.handicap].join(" "));
  const gridTotal = line === "total" && (group === "game" || group === "match" || group === "matchlines");
  if (ev.cat === "tennis") {
    const named = group === "totalgames" || group === "matchtotalgames" ||
      (group === "total" && unitText.includes("game") && !unitText.includes("set"));
    return named || gridTotal;
  }
  const named = group === "totalmaps" || group === "matchtotalmaps" ||
    (group === "total" && unitText.includes("map"));
  return named || gridTotal;
}

function isFullMatchHandicap(quote: MovioddsQuote, ev: EvFull): boolean {
  if (key(quote.period)) return false;
  const group = key(quote.group_name);
  const line = key(quote.line);
  const unitText = key([quote.group_name, quote.line, quote.label, quote.handicap].join(" "));
  const gridHandicap = (line === "line" || line === "handicap" || line === "handicaps") &&
    (group === "game" || group === "match" || group === "matchlines");
  if (ev.cat === "tennis") {
    const named = group === "gamehandicap" || group === "gamehandicaps" || group === "matchhandicap" || group === "matchhandicaps" ||
      ((group === "handicap" || group === "asianhandicap") && unitText.includes("game") && !unitText.includes("set"));
    return named || gridHandicap;
  }
  const named = group === "maphandicap" || group === "maphandicaps" || group === "matchhandicap" || group === "matchhandicaps" ||
    ((group === "handicap" || group === "asianhandicap") && unitText.includes("map"));
  return named || gridHandicap || (group === "matchlines" && (line === "maphandicap" || line === "matchhandicap"));
}

function handicapPart(quote: MovioddsQuote): number | null {
  for (const value of [quote.handicap, quote.line, quote.label, quote.side]) {
    const line = signedNumber(value);
    if (line != null && line !== 0 && lineNumber(Math.abs(line)) != null) return line;
  }
  return null;
}

function emptyOdds(): Odds {
  return { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] };
}

/** Преобразует документированный board MoviOdds в внутренний формат Odds. */
export function parseMovioddsOdds(ev: EvFull, hit: MovioddsMatchHit): Odds | null {
  if (ev.state !== "pre" || ev.ts < Date.now() - 5 * 60_000 || hit.match.in_play === true) return null;
  const quotes = usableQuotes(hit.match);
  const out = emptyOdds();
  const side = (quote: MovioddsQuote) => quoteSide(quote, ev, hit);

  // Match winner: только полный матч, не map/set winner.
  const winnerLines: { h: number; a: number }[] = [];
  for (const group of groupQuotes(quotes, (quote) => isWinner(quote, ev)).values()) {
    const home = uniqueSide(group, 0, ev, hit);
    const away = uniqueSide(group, 1, ev, hit);
    const h = home ? price(home) : null;
    const a = away ? price(away) : null;
    if (h == null || a == null) continue;
    winnerLines.push(hit.flip ? { h: a, a: h } : { h, a });
  }
  // Named and grid representations can contain the same complete market.
  // Deduplicate identical pairs, but never choose between conflicting grids.
  const uniqueWinnerLines = winnerLines.filter((line, index) =>
    winnerLines.findIndex((other) => other.h === line.h && other.a === line.a) === index,
  );
  if (uniqueWinnerLines.length === 1) out.books.push({ book: BOOK, prio: BOOK_PRIO, d: null, ...uniqueWinnerLines[0] });

  // Total games для тенниса и total maps для киберспорта.
  const totalGroups = groupQuotes(quotes, (quote) => isFullMatchTotal(quote, ev));
  for (const group of totalGroups.values()) {
    const parts = group.map((quote) => ({ quote, part: totalPart(quote) })).filter((x): x is { quote: MovioddsQuote; part: NonNullable<ReturnType<typeof totalPart>> } => Boolean(x.part));
    const byLine = new Map<number, { over?: MovioddsQuote; under?: MovioddsQuote; ambiguous: boolean }>();
    for (const { quote, part } of parts) {
      const current = byLine.get(part.line) ?? { ambiguous: false };
      if (current[part.side]) current.ambiguous = true;
      else current[part.side] = quote;
      byLine.set(part.line, current);
    }
    for (const [line, pair] of byLine) {
      if (line > (ev.cat === "tennis" ? 100 : 20)) continue;
      const over = pair.over ? price(pair.over) : null;
      const under = pair.under ? price(pair.under) : null;
      if (pair.ambiguous || over == null || under == null) continue;
      out.totals.push({
        book: BOOK,
        prio: BOOK_PRIO,
        line,
        // Accepted esports grids are full-match map-series markets; period-qualified
        // per-map rows were filtered above. "sets" keeps the stat guard while
        // display and settlement use maps.
        unit: ev.cat === "tennis" ? "games" : "sets",
        over,
        under,
      });
    }
  }

  // Asian/game/map handicap: нужны обе стороны с противоположными знаками.
  const handicapGroups = groupQuotes(quotes, (quote) => isFullMatchHandicap(quote, ev));
  for (const group of handicapGroups.values()) {
    const entries = group
      .map((quote) => ({ quote, side: side(quote), line: handicapPart(quote) }))
      .filter((x): x is { quote: MovioddsQuote; side: 0 | 1; line: number } => x.side != null && x.line != null);
    const byLine = new Map<number, typeof entries>();
    for (const entry of entries) {
      const k = Math.abs(entry.line);
      byLine.set(k, [...(byLine.get(k) ?? []), entry]);
    }
    for (const [absolute, pair] of byLine) {
      if (absolute > (ev.cat === "tennis" ? 7.5 : 4.5)) continue;
      const home = pair.filter((entry) => entry.side === 0 && entry.line === absolute);
      const away = pair.filter((entry) => entry.side === 1 && entry.line === -absolute);
      // Также допускаем обратную запись: хозяева получают отрицательную фору.
      const reverseHome = pair.filter((entry) => entry.side === 0 && entry.line === -absolute);
      const reverseAway = pair.filter((entry) => entry.side === 1 && entry.line === absolute);
      const choices = [
        ...(home.length === 1 && away.length === 1 ? [{ h: home[0], a: away[0], line: absolute }] : []),
        ...(reverseHome.length === 1 && reverseAway.length === 1 ? [{ h: reverseHome[0], a: reverseAway[0], line: -absolute }] : []),
      ];
      if (choices.length !== 1) continue;
      const choice = choices[0];
      const h = price(choice.h.quote);
      const a = price(choice.a.quote);
      if (h == null || a == null) continue;
      out.hcps.push({
        book: BOOK,
        prio: BOOK_PRIO,
        line: hit.flip ? -choice.line : choice.line,
        unit: ev.cat === "tennis" ? "games" : "sets",
        h: hit.flip ? a : h,
        a: hit.flip ? h : a,
      });
    }
  }

  // A board can expose the same line in both a named market and a grid.
  // Keep one identical quote; if prices disagree for the same internal line,
  // omit that line instead of averaging or arbitrarily choosing a feed.
  const dedupeTotalGroups = new Map<string, Odds["totals"]>();
  for (const line of out.totals) {
    const id = `${line.unit ?? ""}:${line.line}`;
    dedupeTotalGroups.set(id, [...(dedupeTotalGroups.get(id) ?? []), line]);
  }
  out.totals = [...dedupeTotalGroups.values()].flatMap((group) => {
    const first = group[0];
    return group.every((line) => line.unit === first.unit && line.over === first.over && line.under === first.under) ? [first] : [];
  });
  const dedupeHandicapGroups = new Map<string, Odds["hcps"]>();
  for (const line of out.hcps) {
    const id = `${line.unit ?? ""}:${line.line}`;
    dedupeHandicapGroups.set(id, [...(dedupeHandicapGroups.get(id) ?? []), line]);
  }
  out.hcps = [...dedupeHandicapGroups.values()].flatMap((group) => {
    const first = group[0];
    return group.every((line) => line.unit === first.unit && line.h === first.h && line.a === first.a) ? [first] : [];
  });

  if (!out.books.length && !out.totals.length && !out.hcps.length) return null;
  out.books.sort((a, b) => a.prio - b.prio);
  out.totals.sort((a, b) => a.prio - b.prio || a.line - b.line);
  out.hcps.sort((a, b) => a.prio - b.prio || Math.abs(a.line) - Math.abs(b.line));
  out.source = {
    name: "bet365 · MoviOdds",
    status: "ok",
    note: "Только подтверждённые предматчевые коэффициенты bet365; другой источник не имитируется",
  };
  return out;
}

const boards = new Map<string, { at: number; ttl: number; value: Promise<MovioddsMatch[]> }>();

async function fetchBoard(sport: MovioddsSport): Promise<MovioddsMatch[]> {
  // Check the key before consulting the cache so a no-key response can never
  // mask a key that has since been configured in the server environment.
  const apiKey = process.env.MOVIODDS_API_KEY?.trim();
  if (!apiKey) {
    debug("missing API key", { sport });
    return [];
  }
  const cacheKey = `moviodds:${sport}`;
  const hit = boards.get(cacheKey);
  if (hit && Date.now() - hit.at < hit.ttl) {
    debug("cache hit", { sport });
    return hit.value;
  }
  debug("request", { sport });
  const value = (async () => {
    const board = await getJson<MovioddsBoard>(`${API}?sport=${sport}`, {
      headers: { "X-API-Key": apiKey, Accept: "application/json", "Accept-Encoding": "gzip" },
      timeout: 20_000,
      retries: 0,
    });
    if (!board || !Array.isArray(board.matches)) throw new Error("MoviOdds: unexpected response shape");
    const matches = board.matches.filter((match) => match && typeof match.home === "string" && typeof match.away === "string");
    debug("response", {
      sport,
      matches: board.matches.length,
      validMatches: matches.length,
      board: matches.map((match, index) => ({
        index,
        sport: match.sport,
        league: match.league,
        kickoff_utc: match.kickoff_utc,
        in_play: match.in_play,
      })),
    });
    return matches;
  })();
  boards.set(cacheKey, { at: Date.now(), ttl: BOARD_TTL, value });
  // Keep a short error backoff, but do not cache a transient failure for the
  // whole 15-minute successful-board TTL.
  value.catch((error) => {
    const status = String(error).match(/HTTP (\d{3})/)?.[1] ?? "unknown";
    debug("error", { sport, status });
    if (boards.get(cacheKey)?.value === value) boards.set(cacheKey, { at: Date.now(), ttl: 60_000, value });
  });
  return value;
}

/** Optional server-side lookup. Without MOVIODDS_API_KEY source is never called. */
export async function movioddsLookup(ev: EvFull): Promise<Odds | null> {
  if (!hasMovioddsApi()) {
    debug("missing API key");
    return null;
  }
  if (ev.state !== "pre" || ev.ts < Date.now() - 5 * 60_000) return null;
  const sport: MovioddsSport | null = ev.cat === "tennis" ? "tennis" : ev.kind === "esport" ? "esports" : null;
  if (!sport) return null;
  const matches = await fetchBoard(sport);
  const hit = matchMovioddsEvent(ev, matches);
  const odds = hit ? parseMovioddsOdds(ev, hit) : null;
  debug("lookup", { sport, boardMatches: matches.length, matched: Boolean(hit), hasOdds: Boolean(odds) });
  return odds;
}
