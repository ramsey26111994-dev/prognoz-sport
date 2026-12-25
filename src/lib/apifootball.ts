import type { CornersLine, EvFull, SourceTag } from "./types";
import { persisted } from "./cache";
import { getJson } from "./http";

/**
 * API-Football (v3.football.api-sports.io) — котировки букмекеров на угловые.
 *
 * Ключ берётся из переменной окружения API_FOOTBALL_KEY (бесплатный тариф: 100 запросов
 * в день, карты не нужны). Ключа нет — источник не опрашивается вовсе, и карточка
 * честно пишет «рынок угловых недоступен».
 *
 * Расход запросов бережём:
 *   • расписание на дату берётся ОДНИМ запросом на все матчи дня (/fixtures?date=…);
 *   • котировки — по одному запросу на матч, и только для матчей больших лиг (prio ≥ 66),
 *     иначе сотня бесплатных запросов закончится на первом же туре;
 *   • ответы кэшируются на несколько часов (см. TTL ниже).
 */
const API = "https://v3.football.api-sports.io";
const DAY = 24 * 3_600_000;

export const hasApiFootball = () => Boolean(process.env.API_FOOTBALL_KEY);

const headers = () => ({ "x-apisports-key": process.env.API_FOOTBALL_KEY ?? "" });

const norm = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-zа-я0-9]/g, "");

/** Название команды совпадает с точностью до написания: «Манчестер Сити» и «Manchester City». */
function sameTeam(a: string | null | undefined, b: string | null | undefined) {
  const [x, y] = [norm(a), norm(b)];
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

interface ApiFixture {
  fixture: { id: number; date: string; timestamp: number };
  teams: { home: { name: string }; away: { name: string } };
  league: { name: string; country: string };
}

/** Расписание API-Football на дату матча: один запрос покрывает все матчи дня. */
async function fixturesOfDay(date: string): Promise<ApiFixture[]> {
  const key = `apifb-fixtures:${date}`;
  return persisted(key, 6 * 3_600_000, async () => {
    const d = await getJson<any>(`${API}/fixtures?date=${date}&timezone=UTC`, { headers: headers(), retries: 0, timeout: 12_000 });
    return (d?.response ?? []) as ApiFixture[];
  }).catch(() => [] as ApiFixture[]);
}

/** Находит матч API-Football по названиям команд и времени старта. */
export async function findFixture(ev: EvFull): Promise<ApiFixture | null> {
  if (!hasApiFootball() || ev.cat !== "football") return null;
  if (!ev.ts) return null;
  const date = new Date(ev.ts).toISOString().slice(0, 10);
  const list = await fixturesOfDay(date);
  // Матчи API-Football и наши могут расходиться в написании имён: сверяем и по
  // русскому, и по исходному (латиницей) названию, и по времени старта (±3 часа).
  const hs = ev.ref?.hs;
  const as = ev.ref?.as;
  let best: ApiFixture | null = null;
  let bestScore = -1;
  for (const f of list) {
    if (Math.abs((f.fixture?.timestamp ?? 0) * 1000 - ev.ts) > 3 * 3_600_000) continue;
    const homeHit = sameTeam(f.teams?.home?.name, ev.home) || sameTeam(f.teams?.home?.name, hs);
    const awayHit = sameTeam(f.teams?.away?.name, ev.away) || sameTeam(f.teams?.away?.name, as);
    const score = (homeHit ? 1 : 0) + (awayHit ? 1 : 0);
    if (score > bestScore) [best, bestScore] = [f, score];
  }
  return bestScore >= 1 ? best : null;
}

/** Рынок угловых из ответа API-Football: название ставки → вид нашей линии. */
function kindOfBet(name: string): CornersLine["kind"] | null {
  const n = name.toLowerCase();
  if (!/corner|углов/i.test(n)) return null;
  if (/handicap|фор/i.test(n)) return "handicap";
  if (/home.*(total|corner)|(total|corner).*home/i.test(n) && !/both/i.test(n)) return "home-total";
  if (/away.*(total|corner)|(total|corner).*away/i.test(n) && !/both/i.test(n)) return "away-total";
  if (/over.?under|тотал/i.test(n)) return "total";
  if (/total/i.test(n)) return "total";
  return null;
}

const LABEL: Record<CornersLine["kind"], string> = {
  total: "Тотал угловых",
  handicap: "Фора угловых",
  "home-total": "Угловые хозяев",
  "away-total": "Угловые гостей",
};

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

interface RawBet {
  name: string;
  values: { value: string; odd: string | number }[];
}

/** Разбирает ответ /odds?fixture=… в линии на угловые (без маржи). */
export function parseCornersOdds(resp: any, book: string | null): CornersLine[] {
  const out: CornersLine[] = [];
  const books = resp?.response?.[0]?.bookmakers ?? [];
  for (const b of books) {
    for (const bet of (b.bets ?? []) as RawBet[]) {
      const kind = kindOfBet(String(bet.name ?? ""));
      if (!kind) continue;
      // Группируем значения по линии: «Over 9.5» и «Under 9.5» — одна пара.
      // У форы линии зеркальные («Home −1.5» и «Away +1.5»), поэтому пару ищем
      // по модулю линии, а знак оставляем как есть — он говорит, кому фора дана.
      const pairs = new Map<string, { line: number; a?: { sel: string; odd: number; line: number }; b?: { sel: string; odd: number; line: number } }>();
      for (const v of bet.values ?? []) {
        const odd = parseFloat(String(v.odd));
        if (!(odd > 1)) continue;
        const raw = String(v.value ?? "").trim();
        // В значении сначала может идти сторона («1 −1.5», «Home −1.5», «Away +1.5»),
        // и цифра стороны — не линия: убираем её, иначе линией станет «1» или «2».
        const body = raw.replace(/^\s*(home|away|1|2|хозяева|хозяев|гости|гостей)\b[\s:]*/i, "");
        const m = body.match(/([+-]?\d+(?:[.,]\d+)?)/);
        if (!m) continue;
        const line = parseFloat(m[1].replace(",", "."));
        if (!isFinite(line)) continue;
        const selRaw = raw.toLowerCase();
        const sel = /over|больше|тб/.test(selRaw)
          ? "over"
          : /under|меньше|тм/.test(selRaw)
            ? "under"
            : /^(home|1)\b|хозяев/.test(selRaw)
              ? "1"
              : /^(away|2)\b|госте/.test(selRaw)
                ? "2"
                : selRaw;
        const k = kind === "handicap" ? String(Math.abs(line)) : String(line);
        const e = pairs.get(k) ?? { line };
        if (!e.a) e.a = { sel, odd, line };
        else if (!e.b && e.a.sel !== sel) e.b = { sel, odd, line };
        pairs.set(k, e);
      }
      for (const [, e] of pairs) {
        if (!e.a || !e.b) continue;
        const [pa, pb] = noVigOdds(e.a.odd, e.b.odd);
        for (const [item, p] of [[e.a, pa] as const, [e.b, pb] as const]) {
          const key = `${kind}:${item.sel}:${item.line}`;
          if (out.some((x) => `${x.kind}:${x.sel}:${x.line}` === key)) continue;
          out.push({
            kind,
            label: LABEL[kind],
            sel: item.sel,
            line: item.line,
            p: null,
            noVigP: Math.round(p * 10000) / 10000,
            odds: item.odd,
            book: book ?? b?.name ?? null,
            edge: null,
            ev: null,
            n: 0,
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || Math.abs(a.line) - Math.abs(b.line));
}

export interface CornersOddsResult {
  fixtureId: number | null;
  lines: CornersLine[];
  source: SourceTag | null;
  note: string;
}

/**
 * Линии букмекекеров на угловые для матча: тоталы, форы и индивидуальные тоталы.
 * Возвращает пустой список и пояснение, если ключа нет, матч не найден или линий нет.
 */
export async function fetchCornersOdds(ev: EvFull): Promise<CornersOddsResult> {
  if (!hasApiFootball()) {
    return { fixtureId: null, lines: [], source: null, note: "рынок угловых недоступен: не задан ключ API-Football" };
  }
  const fixture = await findFixture(ev).catch(() => null);
  if (!fixture) {
    return { fixtureId: null, lines: [], source: { name: "API-Football", status: "no_data", note: "матч не найден" }, note: "рынок угловых недоступен: матч не найден в API-Football" };
  }
  const resp = await persisted(`apifb-corners:${fixture.fixture.id}`, 4 * 3_600_000, () =>
    getJson<any>(`${API}/odds?fixture=${fixture.fixture.id}`, { headers: headers(), retries: 0, timeout: 12_000 }),
  ).catch(() => null);
  if (!resp) {
    return { fixtureId: fixture.fixture.id, lines: [], source: { name: "API-Football", status: "no_data", note: "котировки не получены" }, note: "рынок угловых недоступен: источник не ответил" };
  }
  const lines = parseCornersOdds(resp, null);
  const book = lines.find((l) => l.book)?.book ?? null;
  return {
    fixtureId: fixture.fixture.id,
    lines,
    source: { name: book ? `API-Football · ${book}` : "API-Football", status: lines.length ? "ok" : "no_data", note: lines.length ? `линий на угловые: ${lines.length}` : "линий на угловые нет" },
    note: lines.length ? `линии на угловые: ${lines.length}` : "рынок угловых недоступен: букмекеры не дали линию на угловые",
  };
}
