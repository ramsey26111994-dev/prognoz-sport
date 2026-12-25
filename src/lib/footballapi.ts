import type { CornersLine, EvFull, SourceTag } from "./types";
import { persisted } from "./cache";
import { getJson } from "./http";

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
 * Расход бережём: список матчей на дату — один запрос на весь день, котировки — один
 * запрос на матч, таблица угловых — один запрос на лигу в сутки; ответы кэшируются.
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
  teams?: { home?: { name?: string }; away?: { name?: string } };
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
  const key = `fdfa-fixtures:${date}`;
  return persisted(key, 3 * HOUR, async () => {
    const start = Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 1000);
    const url = `${API}/fixtures?start_time=${start}&end_time=${start + 24 * 3600 - 1}&per_page=100&lang=ru`;
    const d = await getJson<any>(url, { headers: headers(), retries: 0, timeout: 12_000 });
    return (d?.data ?? []) as ApiFixture[];
  }).catch(() => [] as ApiFixture[]);
}

/** Находит матч источника по названиям команд и времени старта (±3 часа). */
export async function findFixture(ev: EvFull): Promise<ApiFixture | null> {
  if (!hasFootballApi() || ev.cat !== "football" || !ev.ts) return null;
  const date = new Date(ev.ts).toISOString().slice(0, 10);
  const list = await fixturesOfDay(date);
  const hs = ev.ref?.hs;
  const as = ev.ref?.as;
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
  return bestScore >= 2 ? best : null;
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
}

/** Линии букмекера на угловые для матча: тотал, фора и тотал первого тайма. */
export async function fetchCornersOdds(ev: EvFull): Promise<CornersOddsResult> {
  const noKey = "рынок угловых недоступен: не задан ключ FOOTBALL_API_KEY";
  if (!hasFootballApi()) return { fixtureId: null, leagueId: null, lines: [], source: null, note: noKey };
  const fx = await findFixture(ev).catch(() => null);
  if (!fx) {
    return {
      fixtureId: null,
      leagueId: null,
      lines: [],
      source: { name: "5DollarFootballAPI", status: "no_data", note: "матч не найден" },
      note: "рынок угловых недоступен: матча нет в источнике (бесплатный тариф покрывает топ-5 лиг)",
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
