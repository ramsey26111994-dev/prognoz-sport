import type { Cat, CornersLine, EvFull } from "./types";

/**
 * Собственная оценка угловых: сколько команда подаёт и сколько допускает в среднем.
 *
 * Данные берём из уже собранных приложением сыгранных матчей: в их статистике есть
 * строка «Угловые» (см. fetchStats в lib/flashscore.ts), поэтому отдельных запросов
 * к источнику не нужно — считаем по тому, что уже лежит в кэше событий.
 *
 * Модель простая и прозрачная:
 *   • угловые хозяев  ~ Пуассон(μ_х),  μ_х = (подаёт_хозяева + допускает_гости) / 2;
 *   • угловые гостей   ~ Пуассон(μ_а),  μ_а = (подаёт_гости + допускает_хозяева) / 2;
 *   • тотал угловых    ~ Пуассон(μ_х + μ_а);
 *   • фора угловых     ~ нормальное с μ = μ_х − μ_а и σ = √(μ_х + μ_а) × 1,15.
 */

export interface CornerRecord {
  /** Имя команды, о которой запись */
  team: string;
  /** Угловые этой команды в матче */
  forCorners: number;
  /** Угловые соперника в том же матче */
  againstCorners: number;
}

/** Достаёт угловые из строки статистики матча. */
export function cornersFromStats(stats: { label: string; hv: number; av: number }[] | null | undefined): { h: number; a: number } | null {
  if (!Array.isArray(stats)) return null;
  const row = stats.find((s) => /углов|corner/i.test(String(s?.label ?? "")));
  if (!row) return null;
  const h = Number(row.hv);
  const a = Number(row.av);
  if (!isFinite(h) || !isFinite(a)) return null;
  return { h, a };
}

/** Средние угловые команды по её сыгранным матчам. */
export interface TeamCorners {
  name: string;
  /** Сколько угловых подаёт в среднем */
  forAvg: number | null;
  /** Сколько угловых допускает в среднем */
  againstAvg: number | null;
  n: number;
}

const norm = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-zа-я0-9]/g, "");

/** Средние угловые команды по списку записей (каждая запись — один её матч). */
export function teamCorners(name: string, records: CornerRecord[]): TeamCorners {
  const mine = records.filter((r) => norm(r.team) === norm(name));
  if (!mine.length) return { name, forAvg: null, againstAvg: null, n: 0 };
  const forAvg = mine.reduce((t, r) => t + r.forCorners, 0) / mine.length;
  const againstAvg = mine.reduce((t, r) => t + r.againstCorners, 0) / mine.length;
  return { name, forAvg: Math.round(forAvg * 100) / 100, againstAvg: Math.round(againstAvg * 100) / 100, n: mine.length };
}

/** Собирает записи об угловых команды по всем сыгранным матчам, где она играла. */
export function cornerRecordsFor(
  team: string,
  events: EvFull[],
  statsOf: (key: string) => { label: string; hv: number; av: number }[] | null | undefined,
  now: number,
  days = 200,
): CornerRecord[] {
  const out: CornerRecord[] = [];
  const t = norm(team);
  if (!t) return out;
  const since = now - days * 24 * 3_600_000;
  for (const ev of events) {
    if (ev.cat !== "football" || ev.state !== "post" || ev.ts < since) continue;
    const home = norm(ev.home) === t;
    const away = norm(ev.away) === t;
    if (!home && !away) continue;
    const c = cornersFromStats(statsOf(ev.key));
    if (!c) continue;
    out.push({ team, forCorners: home ? c.h : c.a, againstCorners: home ? c.a : c.h });
  }
  return out.sort((a, b) => b.forCorners - a.forCorners).slice(0, 40);
}

// ---------- распределение ----------

/** P(X ≤ k) для Пуассона с математическим ожиданием mu. */
function poissonCdf(mu: number, k: number): number {
  if (!(mu > 0)) return 1;
  if (k < 0) return 0;
  let term = Math.exp(-mu);
  let sum = term;
  for (let i = 1; i <= Math.floor(k); i++) {
    term *= mu / i;
    sum += term;
  }
  return Math.min(1, Math.max(0, sum));
}

/** P(X > line) для Пуассона. */
export const poissonOver = (mu: number, line: number) => Math.min(1, Math.max(0, 1 - poissonCdf(mu, Math.floor(line))));

/** Функция ошибок Абрамовица и Стегуна — нужна для нормального распределения. */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
const normCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));

export interface CornersExpectation {
  /** Ожидаемые угловые хозяев и гостей и их сумма */
  h: number;
  a: number;
  total: number;
  /** Сколько матчей легло в оценку */
  n: number;
}

/** Ожидаемое число угловых в матче: смесь того, что команды подают и допускают. */
export function cornersExpectation(home: TeamCorners, away: TeamCorners): CornersExpectation | null {
  const parts: number[] = [];
  if (home.forAvg != null && away.againstAvg != null) parts.push((home.forAvg + away.againstAvg) / 2);
  const h = parts.length ? parts[0] : home.forAvg != null ? home.forAvg : away.againstAvg;
  const partsA: number[] = [];
  if (away.forAvg != null && home.againstAvg != null) partsA.push((away.forAvg + home.againstAvg) / 2);
  const a = partsA.length ? partsA[0] : away.forAvg != null ? away.forAvg : home.againstAvg;
  if (h == null || a == null) return null;
  return { h: Math.round(h * 100) / 100, a: Math.round(a * 100) / 100, total: Math.round((h + a) * 100) / 100, n: Math.min(home.n, away.n) };
}

/**
 * Дополняет линии букмекера нашей вероятностью, перевесом и матожиданием.
 * exp — ожидаемое число угловых в матче; если оценки нет, вероятности остаются пустыми.
 */
export function gradeCornersLines(lines: CornersLine[], exp: CornersExpectation | null): CornersLine[] {
  if (!exp) return lines;
  const sd = Math.sqrt(Math.max(0.1, exp.h + exp.a)) * 1.15;
  return lines.map((l) => {
    let p: number | null = null;
    if (l.kind === "total") p = l.sel === "over" ? poissonOver(exp.total, l.line) : 1 - poissonOver(exp.total, l.line);
    else if (l.kind === "home-total") p = l.sel === "over" ? poissonOver(exp.h, l.line) : 1 - poissonOver(exp.h, l.line);
    else if (l.kind === "away-total") p = l.sel === "over" ? poissonOver(exp.a, l.line) : 1 - poissonOver(exp.a, l.line);
    else if (l.kind === "handicap") {
      // «Фора хозяев (L)»: угловые хозяев + L больше угловых гостей
      const z = l.sel === "1" ? (exp.h + l.line - exp.a) / sd : (exp.a + l.line - exp.h) / sd;
      p = normCdf(z);
    }
    if (p == null) return l;
    const pr = Math.round(p * 10000) / 10000;
    const edge = l.noVigP != null ? Math.round((pr - l.noVigP) * 10000) / 10000 : null;
    const ev = l.odds != null ? Math.round((pr * l.odds - 1) * 10000) / 10000 : null;
    return { ...l, p: pr, edge, ev, n: exp.n };
  });
}

/**
 * Оценивает «обе забьют» по вероятности yes из statModel().
 * noVigP и odds остаются ценой конкретной линии букмейкера; без модели или цены
 * соответствующие поля остаются null, а не заполняются выдуманными значениями.
 */
export function gradeBttsLines(lines: CornersLine[], bttsYes: number | null, n = 0): CornersLine[] {
  if (bttsYes == null || !isFinite(bttsYes)) return lines;
  const yes = Math.min(1, Math.max(0, bttsYes));
  return lines.map((l) => {
    if (l.sel !== "yes" && l.sel !== "no") return l;
    const p = Math.round((l.sel === "yes" ? yes : 1 - yes) * 10000) / 10000;
    const edge = l.noVigP != null ? Math.round((p - l.noVigP) * 10000) / 10000 : null;
    const ev = l.odds != null ? Math.round((p * l.odds - 1) * 10000) / 10000 : null;
    return { ...l, p, edge, ev, n };
  });
}

/**
 * Индивидуальные тоталы угловых — сколько угловых подаёт каждая команда отдельно.
 *
 * У букмекера из нашего источника такого рынка нет (он даёт только общий тотал, фору
 * и тотал первого тайма), поэтому линии считаем сами по пуассоновской модели: вероятность
 * и справедливый кф модели показываем честно, а перевес и матожидание оставляем пустыми —
 * без цены букмекера их не существует.
 */
export function individualCornerLines(exp: CornersExpectation): CornersLine[] {
  const out: CornersLine[] = [];
  const mk = (kind: "home-total" | "away-total", label: string, mu: number) => {
    // Линия — ближайшие полтора от ожидаемого значения: 3.5 / 4.5 / 5.5 и так далее
    const base = Math.max(1.5, Math.round(mu * 2) / 2 - 1);
    const line = Math.round((base + 1) * 2) / 2;
    const pOver = poissonOver(mu, line);
    for (const [sel, p] of [["over", pOver] as const, ["under", 1 - pOver] as const]) {
      if (!(p > 0.02 && p < 0.98)) continue;
      out.push({
        kind,
        label,
        sel,
        line,
        p: Math.round(p * 10000) / 10000,
        noVigP: null,
        odds: null,
        book: null,
        edge: null,
        ev: null,
        n: exp.n,
      });
    }
  };
  mk("home-total", "Угловые хозяев · наша линия", exp.h);
  mk("away-total", "Угловые гостей · наша линия", exp.a);
  return out;
}

/** Угловые первого тайма: ожидание — половина матча, считаем по той же модели. */
export function halfTimeExpectation(hForHalf: number | null, hAgHalf: number | null, aForHalf: number | null, aAgHalf: number | null, n: number): CornersExpectation | null {
  const h = hForHalf != null && aAgHalf != null ? (hForHalf + aAgHalf) / 2 : (hForHalf ?? aAgHalf);
  const a = aForHalf != null && hAgHalf != null ? (aForHalf + hAgHalf) / 2 : (aForHalf ?? hAgHalf);
  if (h == null || a == null) return null;
  return { h: Math.round(h * 100) / 100, a: Math.round(a * 100) / 100, total: Math.round((h + a) * 100) / 100, n };
}

// ---------- карточки и фолы: та же пуассоновская механика ----------

export interface SimpleAvg {
  name: string;
  /** Сколько набирает сама */
  forAvg: number | null;
  /** Сколько набирают соперники */
  againstAvg: number | null;
  n: number;
}

/** Ожидаемое число карточек (или фолов) в матче: как у угловых, но по своим средним. */
export function simpleExpectation(home: SimpleAvg, away: SimpleAvg): CornersExpectation | null {
  const h = home.forAvg != null && away.againstAvg != null ? (home.forAvg + away.againstAvg) / 2 : (home.forAvg ?? away.againstAvg);
  const a = away.forAvg != null && home.againstAvg != null ? (away.forAvg + home.againstAvg) / 2 : (away.forAvg ?? home.againstAvg);
  if (h == null || a == null) return null;
  return { h: Math.round(h * 100) / 100, a: Math.round(a * 100) / 100, total: Math.round((h + a) * 100) / 100, n: Math.min(home.n, away.n) };
}

/**
 * Средние по строке статистики уже сыгранных матчей: карточки, фолы — что угодно.
 * Работает по тому, что приложение само собрало в карточках матчей.
 */
export function statAverages(
  team: string,
  events: EvFull[],
  statsOf: (key: string) => { label: string; hv: number; av: number }[] | null | undefined,
  rowRe: RegExp,
  now: number,
  days = 200,
  cat: Cat = "football",
): SimpleAvg {
  const t = norm(team);
  const since = now - days * 24 * 3_600_000;
  const mine: { f: number; a: number }[] = [];
  for (const ev of events) {
    if (ev.cat !== cat || ev.state !== "post" || ev.ts < since) continue;
    const home = norm(ev.home) === t;
    const away = norm(ev.away) === t;
    if (!home && !away) continue;
    const st = statsOf(ev.key);
    const row = Array.isArray(st) ? st.find((s) => rowRe.test(String(s?.label ?? ""))) : null;
    if (!row) continue;
    const [hv, av] = [Number(row.hv), Number(row.av)];
    if (!isFinite(hv) || !isFinite(av)) continue;
    mine.push({ f: home ? hv : av, a: home ? av : hv });
  }
  if (!mine.length) return { name: team, forAvg: null, againstAvg: null, n: 0 };
  return {
    name: team,
    forAvg: Math.round((mine.reduce((s, x) => s + x.f, 0) / mine.length) * 100) / 100,
    againstAvg: Math.round((mine.reduce((s, x) => s + x.a, 0) / mine.length) * 100) / 100,
    n: mine.length,
  };
}

/** Линии тотала, посчитанные нашей моделью: у букмекера такого рынка может не быть. */
export function modelTotalLines(label: string, exp: CornersExpectation, kind: CornersLine["kind"] = "total"): CornersLine[] {
  if (!(exp.total > 0)) return [];
  const line = Math.max(0.5, Math.round(exp.total * 2) / 2 - 0.5);
  const pOver = poissonOver(exp.total, line);
  const out: CornersLine[] = [];
  for (const [sel, p] of [["over", pOver] as const, ["under", 1 - pOver] as const]) {
    if (!(p > 0.02 && p < 0.98)) continue;
    out.push({ kind, label, sel, line, p: Math.round(p * 10000) / 10000, noVigP: null, odds: null, book: null, edge: null, ev: null, n: exp.n });
  }
  return out;
}

/**
 * Правдоподобны ли угловые отдельного матча.
 *
 * Проверено на живых данных источника: у Астон Виллы попались «угловые 12:0» и «8:1» —
 * в Премьер-лиге такого не бывает, при этом таблица угловых лиги по той же команде
 * сходится с линией букмекера. Значит, отдельным матчам верить нельзя, и мы их
 * отбрасываем: ноль угловых у одной из сторон обычно означает потерянное значение,
 * а не настоящий ноль.
 */
export function plausibleCorners(h: number, a: number): boolean {
  if (!isFinite(h) || !isFinite(a)) return false;
  if (h <= 0 || a <= 0) return false;
  if (h > 20 || a > 20) return false;
  return true;
}
