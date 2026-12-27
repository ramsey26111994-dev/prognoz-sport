import type { CornersLine, EvFull, SourceTag } from "./types";
import { persisted } from "./cache";
import { getJson } from "./http";
import { gameResult } from "./game";

/**
 * 5DollarFootballAPI (https://5dollarfootballapi.com) — котировки букмекеров на угловые.
 *
 * Почему именно он: в бесплатном тарифе уже есть линии на угловые (у API-Football за
 * бесплатно их нет), лимит — 60 запросов в час без суточного потолка, названия команд
 * отдаются по-русски через ?lang=ru, а таблица угловых по лиге сразу говорит, сколько
 * команда подаёт и допускает угловых в среднем.
 *
 * Ключ — переменная окружения FOOTBALL_API_KEY (принимаем и API_FOOTBALL_KEY, если вы
 * уже успели добавить её по прошлой инструкции). Ключа нет — источник не опрашивается,
 * и карточка честно пишет «рынок угловых недоступен».
 *
 * Бесплатный тариф покрывает топ-5 лиг: АПЛ, Ла Лига, Серия А, Бундеслига, Лига 1.
 * По их правилам для публичных продуктов на бесплатном тарифе нужна ссылка на источник —
 * она стоит в подвале сайта.
 *
 * Расход бережём: список матчей на дату кэшируется (обычно один запрос, при
 * пагинации — следующие страницы только пока `has_more`), котировки — один запрос
 * на матч, таблица угловых — один запрос на лигу в сутки.
 */
const API = "https://api.5dollarfootballapi.com/v1";
const HOUR = 3_600_000;

export const footballApiKey = () => process.env.FOOTBALL_API_KEY ?? process.env.API_FOOTBALL_KEY ?? "";
export const hasFootballApi = () => Boolean(footballApiKey());

const headers = () => ({ Authorization: `Bearer ${footballApiKey()}` });

const norm = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-zа-я0-9]/g, "");

/** Название команды совпадает с точностью до написания и регистра. */
const sameTeam = (a: string | null | undefined, b: string | null | undefined) => {
  const [x, y] = [norm(a), norm(b)];
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};

export interface ApiFixture {
  id: number;
  league?: { id?: number; name?: string };
  teams?: {
    home?: { id?: number; name?: string; logo?: string };
    away?: { id?: number; name?: string; logo?: string };
  };
  kickoff_utc?: string;
  kickoff_ts?: number;
  status?: string;
  goals?: { home?: number; away?: number };
  corners?: { home?: number; away?: number };
}

/**
 * Матчи источника на сутки: один запрос покрывает все матчи дня, названия сразу
 * по-русски (?lang=ru) — так сопоставление с Flashscore получается точным.
 */
async function fixturesOfDay(date: string): Promise<ApiFixture[]> {
  const key = `fdfa-fixtures-v2:${date}`;
  return persisted(key, 3 * HOUR, async () => {
    const start = Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 1000);
    const all = new Map<number, ApiFixture>();
    // В день бывает больше 100 матчей. Без пагинации нужный матч может
    // просто не попасть в первую страницу и H2H останется пустым.
    for (let page = 1; page <= 3; page++) {
      const url = `${API}/fixtures?start_time=${start}&end_time=${start + 24 * 3600}&per_page=100&page=${page}&lang=ru`;
      const d = await getJson<any>(url, { headers: headers(), retries: 0, timeout: 12_000 });
      const rows = (d?.data ?? []) as ApiFixture[];
      for (const row of rows) if (row.id != null) all.set(Number(row.id), row);
      if (!d?.pagination?.has_more || !rows.length) break;
    }
    return [...all.values()];
  }).catch(() => [] as ApiFixture[]);
}

/** Находит матч источника по названиям команд и времени старта (±3 часа). */
export async function findFixture(ev: EvFull): Promise<ApiFixture | null> {
  if (!hasFootballApi() || ev.cat !== "football" || !ev.ts) return null;
  const date = new Date(ev.ts).toISOString().slice(0, 10);
  const hs = ev.ref?.hs;
  const as = ev.ref?.as;
  // UTC-день может не совпадать с локальным днём матча около полуночи.
  // Сначала ищем в нужный день, затем в соседних, чтобы не терять событие.
  const utcDay = new Date(`${date}T00:00:00Z`).getTime();
  const nearMidnight = Math.min(ev.ts - utcDay, utcDay + 86_400_000 - ev.ts) <= 3 * HOUR;
  const dates = nearMidnight
    ? [date, new Date(utcDay - 86_400_000).toISOString().slice(0, 10), new Date(utcDay + 86_400_000).toISOString().slice(0, 10)]
    : [date];
  for (const day of dates) {
    const list = await fixturesOfDay(day);
    let best: ApiFixture | null = null;
    let bestScore = 0;
    for (const f of list) {
      const kick = (f.kickoff_ts ?? 0) * 1000;
      if (kick && Math.abs(kick - ev.ts) > 3 * HOUR) continue;
      const homeHit = sameTeam(f.teams?.home?.name, ev.home) || sameTeam(f.teams?.home?.name, hs);
      const awayHit = sameTeam(f.teams?.away?.name, ev.away) || sameTeam(f.teams?.away?.name, as);
      // Совпали обе команды — это точно наш матч; одной мало, чтобы не перепутать
      const score = homeHit && awayHit ? 2 : homeHit || awayHit ? 1 : 0;
      if (score > bestScore) [best, bestScore] = [f, score];
    }
    if (bestScore >= 2) return best;
  }
  return null;
}

/** Вероятности из котировок без маржи: степенной метод, как в модели (lib/model.ts). */
export function noVigOdds(...odds: number[]): number[] {
  const q = odds.map((o) => 1 / o);
  const sum = q.reduce((t, x) => t + x, 0);
  if (sum <= 1 || q.some((x) => x >= 1)) return q.map((x) => x / sum);
  let [lo, hi] = [1, 4];
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (q.reduce((t, x) => t + x ** k, 0) > 1) lo = k;
    else hi = k;
  }
  const out = q.map((x) => x ** hi);
  const s = out.reduce((t, x) => t + x, 0);
  return out.map((x) => x / s);
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;
const num = (x: unknown) => {
  const n = Number(x);
  return isFinite(n) && n > 0 ? n : null;
};

/**
 * Разбирает ответ /v1/fixtures/{id}/odds в линии на угловые без маржи.
 *
 * Источник отдаёт три рынка угловых, у каждого три среза цены: opening (первая
 * котировка), closing (перед стартом) и inplay (по ходу матча). Для карточки берём
 * самое свежее осмысленное: до матча — closing, если её ещё нет — opening.
 */
export function parseCornersOdds(resp: any): { lines: CornersLine[]; book: string | null } {
  const out: CornersLine[] = [];
  const books = resp?.data?.bookmakers ?? [];
  let book: string | null = null;
  for (const b of books) {
    const o = b?.odds ?? {};
    const name = b?.name ?? b?.slug ?? null;
    const stage = (m: any) => m?.closing ?? m?.opening ?? m?.inplay ?? null;

    // Тотал угловых: «больше/меньше N»
    const cl = stage(o.corner_line);
    const clLine = num(cl?.line);
    const [ov, un] = [num(cl?.over), num(cl?.under)];
    if (clLine && ov && un) {
      book ??= name;
      const [po, pu] = noVigOdds(ov, un);
      out.push(
        { kind: "total", label: "Тотал угловых", sel: "over", line: clLine, p: null, noVigP: r4(po), odds: ov, book: name, edge: null, ev: null, n: 0 },
        { kind: "total", label: "Тотал угловых", sel: "under", line: clLine, p: null, noVigP: r4(pu), odds: un, book: name, edge: null, ev: null, n: 0 },
      );
    }

    // Фора угловых (азиатская): на линии стоит хозяева, минус означает фору хозяев
    const ca = stage(o.corner_asian);
    const caLine = ca?.line == null ? null : Number(ca.line);
    const [ch, caw] = [num(ca?.home), num(ca?.away)];
    if (caLine != null && isFinite(caLine) && ch && caw) {
      book ??= name;
      const [ph, pa] = noVigOdds(ch, caw);
      out.push(
        { kind: "handicap", label: "Фора угловых", sel: "1", line: caLine, p: null, noVigP: r4(ph), odds: ch, book: name, edge: null, ev: null, n: 0 },
        { kind: "handicap", label: "Фора угловых", sel: "2", line: -caLine, p: null, noVigP: r4(pa), odds: caw, book: name, edge: null, ev: null, n: 0 },
      );
    }

    // Тотал угловых первого тайма
    const chl = stage(o.corner_line_half);
    const chlLine = num(chl?.line);
    const [ho, hu] = [num(chl?.over), num(chl?.under)];
    if (chlLine && ho && hu) {
      book ??= name;
      const [po, pu] = noVigOdds(ho, hu);
      out.push(
        { kind: "total", label: "Тотал угловых 1-го тайма", sel: "over", line: chlLine, p: null, noVigP: r4(po), odds: ho, book: name, edge: null, ev: null, n: 0 },
        { kind: "total", label: "Тотал угловых 1-го тайма", sel: "under", line: chlLine, p: null, noVigP: r4(pu), odds: hu, book: name, edge: null, ev: null, n: 0 },
      );
    }
  }
  return { lines: out, book };
}

export interface CornersOddsResult {
  fixtureId: number | null;
  leagueId: number | null;
  lines: CornersLine[];
  source: SourceTag | null;
  note: string;
  /** Сырой ответ источника: из него разбираются и карточки, и «обе забьют» */
  raw: any;
}

/** Линии букмекера на угловые для матча: тотал, фора и тотал первого тайма. */
export async function fetchCornersOdds(ev: EvFull): Promise<CornersOddsResult> {
  const noKey = "рынок угловых недоступен: не задан ключ FOOTBALL_API_KEY";
  if (!hasFootballApi()) return { fixtureId: null, leagueId: null, lines: [], source: null, note: noKey, raw: null };
  const fx = await findFixture(ev).catch(() => null);
  if (!fx) {
    return {
      fixtureId: null,
      leagueId: null,
      lines: [],
      source: { name: "5DollarFootballAPI", status: "no_data", note: "матч не найден" },
      note: "рынок угловых недоступен: матча нет в источнике (бесплатный тариф покрывает топ-5 лиг)",
      raw: null,
    };
  }
  const resp = await persisted(`fdfa-odds:${fx.id}`, 3 * HOUR, () =>
    getJson<any>(`${API}/fixtures/${fx.id}/odds`, { headers: headers(), retries: 0, timeout: 12_000 }),
  ).catch(() => null);
  if (!resp) {
    return {
      fixtureId: fx.id,
      leagueId: fx.league?.id ?? null,
      lines: [],
      source: { name: "5DollarFootballAPI", status: "no_data", note: "котировки не получены" },
      note: "рынок угловых недоступен: источник не ответил",
      raw: null,
    };
  }
  const { lines, book } = parseCornersOdds(resp);
  return {
    fixtureId: fx.id,
    leagueId: fx.league?.id ?? null,
    lines,
    source: {
      name: book ? `5DollarFootballAPI · ${book}` : "5DollarFootballAPI",
      status: lines.length ? "ok" : "no_data",
      note: lines.length ? `линий на угловые: ${lines.length}` : "линий на угловые нет",
    },
    note: lines.length ? `линии на угловые: ${lines.length}` : "рынок угловых недоступен: букмекер не дал линию на угловые",
    raw: resp,
  };
}

export interface CornerTableRow {
  team: string;
  played: number;
  forAvg: number;
  againstAvg: number;
  forAvgHalf: number | null;
  againstAvgHalf: number | null;
}

/**
 * Таблица угловых по лиге: сколько каждая команда подаёт и допускает в среднем
 * (и отдельно за первый тайм). Один запрос на лигу в сутки — этого хватает и для
 * нашей оценки, и для индивидуальных тоталов угловых.
 */
export async function cornerTable(leagueId: number): Promise<CornerTableRow[]> {
  if (!hasFootballApi() || !leagueId) return [];
  return persisted(`fdfa-cornertable:${leagueId}`, 24 * HOUR, async () => {
    const d = await getJson<any>(`${API}/standings?league=${leagueId}&type=corner&lang=ru`, { headers: headers(), retries: 0, timeout: 12_000 });
    const rows = (d?.data?.table ?? []) as any[];
    return rows
      .map((r) => ({
        team: String(r?.team?.name ?? ""),
        played: Number(r?.played ?? 0),
        forAvg: Number(r?.average_for ?? 0),
        againstAvg: Number(r?.average_against ?? 0),
        forAvgHalf: r?.first_half?.average_for == null ? null : Number(r.first_half.average_for),
        againstAvgHalf: r?.first_half?.average_against == null ? null : Number(r.first_half.average_against),
      }))
      .filter((r) => r.team && r.forAvg > 0);
  }).catch(() => [] as CornerTableRow[]);
}

/** Строка таблицы угловых нашей команды. */
export function findCornerRow(table: CornerTableRow[], team: string, alt?: string | null): CornerTableRow | null {
  return table.find((r) => sameTeam(r.team, team) || (alt ? sameTeam(r.team, alt) : false)) ?? null;
}

// ---------- форма команд, личные встречи и статистика матчей ----------

/** Матч источника в том виде, в каком он нужен приложению: со счётом, угловыми и карточками. */
export interface ApiMatch {
  id: number;
  ts: number;
  league: string;
  homeId: number | null;
  awayId: number | null;
  homeName: string;
  awayName: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  hs: number;
  as: number;
  /** Угловые и карточки этого матча: по ним считаем нашу модель угловых и карточек */
  corners: { h: number; a: number } | null;
  cards: { h: number; a: number } | null;
}

const toMatch = (f: any): ApiMatch | null => {
  const hs = f?.goals?.home;
  const as = f?.goals?.away;
  const ts = Number(f?.kickoff_ts ?? 0) * 1000;
  if (hs == null || as == null || !ts) return null;
  const ch = f?.corners?.home;
  const ca = f?.corners?.away;
  const yh = f?.cards?.home?.yellow;
  const ya = f?.cards?.away?.yellow;
  const rh = f?.cards?.home?.red ?? 0;
  const ra = f?.cards?.away?.red ?? 0;
  return {
    id: Number(f.id),
    ts,
    league: String(f?.league?.name ?? ""),
    homeId: f?.teams?.home?.id == null ? null : Number(f.teams.home.id),
    awayId: f?.teams?.away?.id == null ? null : Number(f.teams.away.id),
    homeName: String(f?.teams?.home?.name ?? ""),
    awayName: String(f?.teams?.away?.name ?? ""),
    homeLogo: typeof f?.teams?.home?.logo === "string" ? f.teams.home.logo : null,
    awayLogo: typeof f?.teams?.away?.logo === "string" ? f.teams.away.logo : null,
    hs: Number(hs),
    as: Number(as),
    corners: ch == null || ca == null ? null : { h: Number(ch), a: Number(ca) },
    cards: yh == null || ya == null ? null : { h: Number(yh) + Number(rh), a: Number(ya) + Number(ra) },
  };
};

/** Сыгранные матчи команды: до 100 последних, со счётом, угловыми и карточками.
 *  endTime выбирает UTC-сутки истории; ответ кэшируется для всех матчей команды
 *  в эти сутки, а фильтр по фактическому старту выполняется в formAndH2H. */
export async function teamMatches(teamId: number, endTime?: number): Promise<ApiMatch[]> {
  if (!hasFootballApi() || !teamId) return [];
  const end = endTime ? Math.floor(endTime / 1000) : null;
  const dayEnd = end ? (Math.floor(end / 86_400) + 1) * 86_400 : null;
  const key = `fdfa-team-v2:${teamId}:${dayEnd ?? "latest"}`;
  return persisted(key, 12 * HOUR, async () => {
    const window = dayEnd ? `&end_time=${dayEnd}` : "";
    const d = await getJson<any>(`${API}/teams/${teamId}/fixtures?status=finished&per_page=100${window}&lang=ru`, {
      headers: headers(),
      retries: 0,
      timeout: 12_000,
    });
    return ((d?.data ?? []) as any[]).map(toMatch).filter((m): m is ApiMatch => Boolean(m));
  }).catch(() => [] as ApiMatch[]);
}

/** Матч → запись «Game» в формате приложения (форма команд и личные встречи). */
const toGame = (m: ApiMatch, ourId: number | null, ourName: string): import("./types").Game | null => {
  // ID надёжнее названия. Если ни ID, ни названия не позволяют определить
  // сторону, пропускаем матч вместо переворачивания счёта и неверного кружка.
  let home: boolean;
  if (ourId != null && (m.homeId === ourId || m.awayId === ourId)) {
    home = m.homeId === ourId;
  } else {
    const homeHit = sameTeam(m.homeName, ourName);
    const awayHit = sameTeam(m.awayName, ourName);
    if (homeHit === awayHit) return null;
    home = homeHit;
  }
  const [gf, ga] = home ? [m.hs, m.as] : [m.as, m.hs];
  return {
    id: `fdfa-${m.id}`,
    ts: m.ts,
    opp: home ? m.awayName : m.homeName,
    oppLogo: home ? m.awayLogo ?? null : m.homeLogo ?? null,
    home,
    gf,
    ga,
    r: gameResult({ gf, ga }),
    league: m.league,
  };
};

export interface FormAndH2H {
  home: import("./types").Game[];
  away: import("./types").Game[];
  h2h: import("./types").Game[];
  /** Матчи обеих команд с угловыми и карточками — для нашей модели угловых и карточек */
  homeMatches: ApiMatch[];
  awayMatches: ApiMatch[];
  found: boolean;
}

/**
 * Форма обеих команд и их личные встречи из этого источника.
 *
 * Отдельного эндпоинта «личные встречи» у источника нет, но матчи обеих команд содержат
 * всех соперников сразу. Ищем взаимные матчи в обоих списках и удаляем дубликаты;
 * заодно берём угловые и карточки каждого матча.
 */
export async function formAndH2H(ev: EvFull): Promise<FormAndH2H> {
  const empty: FormAndH2H = { home: [], away: [], h2h: [], homeMatches: [], awayMatches: [], found: false };
  if (!hasFootballApi() || ev.cat !== "football" || !ev.ts) return empty;
  const fx = await findFixture(ev).catch(() => null);
  if (!fx?.teams?.home?.id || !fx?.teams?.away?.id) return empty;
  const [hid, aid] = [Number(fx.teams.home.id), Number(fx.teams.away.id)];
  const homeName = fx.teams.home.name ?? ev.home;
  const awayName = fx.teams.away.name ?? ev.away;
  const [hm, am] = await Promise.all([teamMatches(hid, ev.ts), teamMatches(aid, ev.ts)]);
  const past = (m: ApiMatch) => m.id !== fx.id && m.ts < ev.ts;
  const homeMatches = hm.filter(past).sort((a, b) => b.ts - a.ts);
  const awayMatches = am.filter(past).sort((a, b) => b.ts - a.ts);
  // Ищем взаимные матчи сразу в двух списках: если у хозяев в первых 100 играх
  // нет нужной встречи, она всё равно может быть в списке гостей.
  const all = new Map<number, ApiMatch>();
  for (const m of [...homeMatches, ...awayMatches]) if (!all.has(m.id)) all.set(m.id, m);
  const namesPair = (m: ApiMatch, home: string | null | undefined, away: string | null | undefined) =>
    (sameTeam(m.homeName, home) && sameTeam(m.awayName, away)) || (sameTeam(m.homeName, away) && sameTeam(m.awayName, home));
  const pair = (m: ApiMatch) =>
    (m.homeId === hid && m.awayId === aid) || (m.homeId === aid && m.awayId === hid) ||
    namesPair(m, ev.home, ev.away) || namesPair(m, homeName, awayName);
  const h2h = [...all.values()]
    .filter(pair)
    .sort((a, b) => b.ts - a.ts)
    .map((m) => {
      const game = toGame(m, hid, homeName);
      if (!game) return null;
      // В H2H соперник — другая текущая команда. Если исторический ответ не
      // отдал logo, можно безопасно взять его из current fixture.
      const currentOpponentLogo = game.home ? fx.teams?.away?.logo : fx.teams?.home?.logo;
      return { ...game, oppLogo: game.oppLogo || currentOpponentLogo || null };
    })
    .filter((g): g is import("./types").Game => g !== null)
    .slice(0, 20);
  return {
    home: homeMatches.map((m) => toGame(m, hid, homeName)).filter((g): g is import("./types").Game => g !== null).slice(0, 10),
    away: awayMatches.map((m) => toGame(m, aid, awayName)).filter((g): g is import("./types").Game => g !== null).slice(0, 10),
    h2h,
    homeMatches,
    awayMatches,
    found: homeMatches.length + awayMatches.length > 0,
  };
}

// ---------- карточки, «обе забьют» и всё остальное, что отдаёт букмекер ----------

/** Все рынки, которые букмекер отдаёт по матчу: один запрос — двенадцать рынков. */
export interface BookOdds {
  book: string | null;
  /** Обе забьют: цены «да» и «нет» (и открытие — для CLV) */
  btts: { yes: number; no: number; openYes: number | null; openNo: number | null } | null;
  lines: import("./types").SpecialLine[];
  /** Карточки: тотал и фора */
  cardLine: { line: number; over: number; under: number } | null;
}

/**
 * Разбирает ответ /v1/fixtures/{id}/odds целиком: угловые, карточки и «обе забьют».
 * Угловые разбирает parseCornersOdds, здесь добавляются карточки и ОЗ.
 */
export function parseBookOdds(resp: any): BookOdds {
  const corners = parseCornersOdds(resp);
  const out: BookOdds = { book: corners.book, btts: null, lines: [...corners.lines], cardLine: null };
  for (const b of resp?.data?.bookmakers ?? []) {
    const o = b?.odds ?? {};
    const name = b?.name ?? b?.slug ?? null;
    const stage = (m: any) => m?.closing ?? m?.opening ?? m?.inplay ?? null;

    // Обе забьют: «да» и «нет»
    const bt = o.btts;
    const btc = stage(bt);
    const yes = num(btc?.yes);
    const no = num(btc?.no);
    if (yes && no) {
      out.book ??= name;
      out.btts = { yes, no, openYes: num(bt?.opening?.yes), openNo: num(bt?.opening?.no) };
      const [py, pn] = noVigOdds(yes, no);
      out.lines.push(
        { kind: "total", label: "Обе забьют", sel: "yes", line: 0, p: null, noVigP: r4(py), odds: yes, book: name, edge: null, ev: null, n: 0 },
        { kind: "total", label: "Обе забьют", sel: "no", line: 0, p: null, noVigP: r4(pn), odds: no, book: name, edge: null, ev: null, n: 0 },
      );
    }

    // Тотал карточек: «больше/меньше N карточек»
    const cl = stage(o.card_line);
    const clLine = num(cl?.line);
    const [co, cu] = [num(cl?.over), num(cl?.under)];
    if (clLine && co && cu) {
      out.book ??= name;
      out.cardLine = { line: clLine, over: co, under: cu };
      const [po, pu] = noVigOdds(co, cu);
      out.lines.push(
        { kind: "total", label: "Тотал карточек", sel: "over", line: clLine, p: null, noVigP: r4(po), odds: co, book: name, edge: null, ev: null, n: 0 },
        { kind: "total", label: "Тотал карточек", sel: "under", line: clLine, p: null, noVigP: r4(pu), odds: cu, book: name, edge: null, ev: null, n: 0 },
      );
    }

    // Фора карточек (азиатская)
    const ca = stage(o.card_asian);
    const caLine = ca?.line == null ? null : Number(ca.line);
    const [chh, caa] = [num(ca?.home), num(ca?.away)];
    if (caLine != null && isFinite(caLine) && chh && caa) {
      out.book ??= name;
      const [ph, pa] = noVigOdds(chh, caa);
      out.lines.push(
        { kind: "handicap", label: "Фора карточек", sel: "1", line: caLine, p: null, noVigP: r4(ph), odds: chh, book: name, edge: null, ev: null, n: 0 },
        { kind: "handicap", label: "Фора карточек", sel: "2", line: -caLine, p: null, noVigP: r4(pa), odds: caa, book: name, edge: null, ev: null, n: 0 },
      );
    }
  }
  return out;
}

export interface CardTableRow {
  team: string;
  played: number;
  forAvg: number;
  againstAvg: number;
}

/** Таблица карточек по лиге: сколько карточек команда получает и сколько получают соперники. */
export async function cardTable(leagueId: number): Promise<CardTableRow[]> {
  if (!hasFootballApi() || !leagueId) return [];
  return persisted(`fdfa-cardtable:${leagueId}`, 24 * HOUR, async () => {
    const d = await getJson<any>(`${API}/standings?league=${leagueId}&type=card&lang=ru`, { headers: headers(), retries: 0, timeout: 12_000 });
    const rows = (d?.data?.table ?? []) as any[];
    return rows
      .map((r) => ({ team: String(r?.team?.name ?? ""), played: Number(r?.played ?? 0), forAvg: Number(r?.average_for ?? 0), againstAvg: Number(r?.average_against ?? 0) }))
      .filter((r) => r.team && r.forAvg > 0);
  }).catch(() => [] as CardTableRow[]);
}

/** Все рынки букмекера по матчу одним запросом: угловые, карточки и «обе забьют». */
export async function fetchBookOdds(ev: EvFull): Promise<BookOdds | null> {
  if (!hasFootballApi() || ev.cat !== "football" || !ev.ts) return null;
  const fx = await findFixture(ev).catch(() => null);
  if (!fx) return null;
  const resp = await persisted(`fdfa-odds:${fx.id}`, 3 * HOUR, () =>
    getJson<any>(`${API}/fixtures/${fx.id}/odds`, { headers: headers(), retries: 0, timeout: 12_000 }),
  ).catch(() => null);
  if (!resp) return null;
  return parseBookOdds(resp);
}
