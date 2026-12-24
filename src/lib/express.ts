import type { Cat, EvFull, Express, ExpressLeg, ExpressStats, Pick, PickStatus } from "./types";
import { CAT_RU, MARKET_NAME, classifyMiss, settle } from "./model";
import { clamp } from "./http";

/** Экспрессы дня: три события в каждом. Состав фиксируется при создании и дальше не меняется. */
const HOUR = 3_600_000;
export const LEGS = 3;
const OPEN_MIN = 3;
const PER_DAY = 12;

export interface Settled {
  cat: string;
  market: string;
  p: number;
  won: boolean;
}

/**
 * Насколько вид ставки держит обещанную вероятность. Каждый рассчитанный матч сдвигает оценку,
 * но 25 условных матчей «всё по плану» не дают ей прыгать от одной неудачи.
 */
export function pickFactors(done: Settled[]): ExpressStats["factors"] {
  const m = new Map<string, Settled[]>();
  for (const d of done) if (d.p >= 0.66) m.set(`${d.cat}:${d.market}`, [...(m.get(`${d.cat}:${d.market}`) ?? []), d]);
  return [...m]
    .map(([name, xs]) => {
      const promised = xs.reduce((s, x) => s + x.p, 0) / xs.length;
      const actual = xs.filter((x) => x.won).length / xs.length;
      const k = (actual * xs.length + promised * 25) / (xs.length + 25) / promised;
      const [cat, market] = name.split(":");
      return { key: name, name: `${CAT_RU[cat as Cat] ?? cat} · ${MARKET_NAME[market as Pick["market"]] ?? market}`, n: xs.length, promised, actual, k: Math.round(clamp(k, 0.8, 1.05) * 1000) / 1000 };
    })
    .sort((a, b) => b.n - a.n);
}

interface Cand {
  leg: ExpressLeg;
  score: number;
}

function candidates(events: { ev: EvFull; pick: Pick; status: PickStatus }[], now: number, horizon: number, factors: ExpressStats["factors"], minP: number): Cand[] {
  const k = new Map(factors.map((f) => [f.key, f.k]));
  return events
    // Только уверенные (опубликованные) прогнозы с полом 65% — экспресс не
    // собираем из слабых оценок, иначе общий шанс захода не держится.
    .filter(({ ev, pick, status }) => status === "pending" && ev.state === "pre" && ev.ts > now + 25 * 60_000 && ev.ts < horizon && !pick.uncertain && pick.published && pick.pStat != null && pick.p >= minP)
    .map(({ ev, pick }) => {
      const odds = pick.odds ?? pick.fair;
      const p = pick.p * (k.get(`${ev.cat}:${pick.market}`) ?? 1);
      return {
        leg: {
          key: ev.key,
          cat: ev.cat,
          home: ev.home,
          away: ev.away,
          homeLogo: ev.homeLogo,
          awayLogo: ev.awayLogo,
          league: ev.league,
          ts: ev.ts,
          market: pick.market,
          sel: pick.sel,
          line: pick.line,
          unit: pick.unit ?? null,
          label: pick.label,
          p: pick.p,
          odds,
          real: pick.odds != null,
          status: "pending" as const,
        },
        // Реальная линия надёжнее расчётной, отобранный моделью прогноз надёжнее обычного
        score: p + (pick.odds != null ? 0.03 : -0.04) + (pick.published ? 0.02 : 0) - (odds < 1.12 ? 0.08 : 0),
      };
    })
    .sort((a, b) => b.score - a.score);
}

/** Достраивает экспрессы так, чтобы всегда было не меньше трёх, где ещё не начался ни один матч. */
export function buildExpresses(have: Express[], events: { ev: EvFull; pick: Pick; status: PickStatus }[], now: number, day: number, dayEnd: number, factors: ExpressStats["factors"]): Express[] {
  const open = have.filter((e) => e.status === "pending" && e.legs.every((l) => l.ts > now));
  const today = have.filter((e) => e.day === day);
  let need = Math.min(OPEN_MIN - open.length, PER_DAY - today.length);
  if (need <= 0) return [];
  const used = new Set(have.filter((e) => e.status === "pending").flatMap((e) => e.legs.map((l) => l.key)));
  const out: Express[] = [];
  // Сначала матчи этого дня с высокой уверенностью; не хватает — берём завтрашние, потом чуть снижаем планку
  for (const [horizon, minP] of [[dayEnd, 0.72], [dayEnd + 24 * HOUR, 0.72], [dayEnd + 24 * HOUR, 0.68], [dayEnd + 48 * HOUR, 0.65]] as const) {
    const pool = candidates(events, now, horizon, factors, minP).filter((c) => !used.has(c.leg.key));
    while (need > 0) {
      const legs: ExpressLeg[] = [];
      for (const cap of [1, 2, 3])
        for (const c of pool) {
          if (legs.length >= LEGS) break;
          if (used.has(c.leg.key) || legs.some((l) => l.key === c.leg.key)) continue;
          if (legs.filter((l) => l.cat === c.leg.cat).length >= cap) continue;
          legs.push(c.leg);
        }
      if (legs.length < LEGS) break;
      // Суммарный коэффициент не ниже 1.7: подменяем слабые ноги более
      // дорогими из пула (по-прежнему уверенные, p ≥ minP). Не выходит —
      // экспресс не публикуем, лучше пусто, чем «выигрыш» 1.4.
      const prod = () => legs.reduce((s, l) => s * l.odds, 1);
      while (prod() < 1.7) {
        const holder: { best: { li: number; cand: Cand } | null } = { best: null };
        let bestGain = 0;
        legs.forEach((leg, li) => {
          for (const c of pool) {
            if (used.has(c.leg.key) || legs.some((l) => l.key === c.leg.key)) continue;
            const others = legs.filter((_, i) => i !== li);
            if (others.filter((l) => l.cat === c.leg.cat).length >= 3) continue;
            const gain = (prod() / leg.odds) * c.leg.odds - prod();
            if (gain > bestGain) { bestGain = gain; holder.best = { li, cand: c }; }
          }
        });
        if (!holder.best) break;
        legs[holder.best.li] = holder.best.cand.leg;
      }
      if (prod() < 1.7) break;
      legs.forEach((l) => used.add(l.key));
      legs.sort((a, b) => a.ts - b.ts);
      const n = Math.max(0, ...[...today, ...out].map((e) => +(e.id.split("-")[1] ?? 0))) + 1;
      out.push({
        id: `${day}-${n}`,
        day,
        createdAt: now,
        legs,
        p: legs.reduce((s, l) => s * l.p, 1),
        odds: Math.round(legs.reduce((s, l) => s * l.odds, 1) * 100) / 100,
        status: "pending",
        settledAt: null,
      });
      need--;
    }
    if (need <= 0) break;
  }
  return out;
}

/** Обновляет исход каждого события. Возвращает новый экспресс, если что-то изменилось. */
export function settleExpress(x: Express, find: (key: string) => { ev?: EvFull; pick?: Pick }, now: number): Express | null {
  if (x.status !== "pending") return null;
  let changed = false;
  const legs = x.legs.map((l) => {
    if (l.status !== "pending") return l;
    const { ev } = find(l.key);
    let status: PickStatus = "pending";
    if (ev?.state === "post") status = settle(ev, l);
    else if (now - l.ts > 48 * HOUR || (ev?.state === "off" && now - l.ts > 3 * HOUR)) status = "void";
    if (status === "pending") return l;
    changed = true;
    return { ...l, status, score: ev?.hs != null && ev.as != null ? `${ev.hs}:${ev.as}` : undefined };
  });
  if (!changed) return null;
  const lost = legs.filter((l) => l.status === "lost");
  const waiting = legs.some((l) => l.status === "pending");
  // Экспресс считаем закрытым только когда подсчитаны все три ноги: пока есть
  // ожидающие, показываем «в игре» и индивидуальные исходы каждой ноги.
  const status: PickStatus = waiting ? "pending" : lost.length ? "lost" : legs.some((l) => l.status === "won") ? "won" : "void";
  return { ...x, legs, status, settledAt: status === "pending" ? null : now, analysis: !waiting && lost.length ? explain(lost, find) : undefined };
}

/** Экспресс, закрытый по старому правилу при ещё ожидающих ногах: досчитываем
 *  остальные и возвращаем его в «в игре», пока все ноги не подсчитаны. */
export function finishLegs(x: Express, find: (key: string) => { ev?: EvFull; pick?: Pick }, now: number): Express | null {
  if (x.status !== "lost" || !x.legs.some((l) => l.status === "pending")) return null;
  return settleExpress({ ...x, status: "pending", settledAt: null }, find, now);
}

function explain(lost: ExpressLeg[], find: (key: string) => { ev?: EvFull; pick?: Pick }): Express["analysis"] {
  return lost.map((l) => {
    const { ev, pick } = find(l.key);
    const same = pick && pick.market === l.market && pick.sel === l.sel && pick.line === l.line;
    const [hs, as] = [ev?.hs ?? 0, ev?.as ?? 0];
    const base: Pick = same ? pick : { market: l.market, sel: l.sel, label: l.label, line: l.line, unit: l.unit, p: l.p, pStat: null, noVigP: null, pMarket: null, odds: l.real ? l.odds : null, openOdds: null, book: null, fair: l.odds, edge: null, ev: null, published: true, score: null, factors: [], why: "" };
    const info = classifyMiss(l.cat, ev?.status ?? "", hs, as, base, null);
    return { key: l.key, label: `${l.home} — ${l.away} · ${l.label}`, tag: info.tagLabel, why: info.why, lesson: `Вид ставки «${CAT_RU[l.cat]} · ${MARKET_NAME[l.market]}» получил более низкий приоритет при отборе следующих экспрессов.` };
  });
}

export function expressStats(all: Express[], factors: ExpressStats["factors"]): ExpressStats {
  const done = all.filter((x) => x.status === "won" || x.status === "lost");
  const legs = done.flatMap((x) => x.legs).filter((l) => l.status === "won" || l.status === "lost");
  return {
    n: done.length,
    won: done.filter((x) => x.status === "won").length,
    lost: done.filter((x) => x.status === "lost").length,
    pending: all.filter((x) => x.status === "pending").length,
    expected: done.length ? done.reduce((s, x) => s + x.p, 0) / done.length : null,
    legs: { n: legs.length, won: legs.filter((l) => l.status === "won").length },
    last: done.sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0)).slice(0, 12),
    factors: factors.filter((f) => f.n >= 3).slice(0, 8),
  };
}

