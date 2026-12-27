import type { EvFull } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Сколько upcoming-матчей японской B.League остаётся в ленте и очереди расчёта. */
export const B_LEAGUE_DAILY_LIMIT = 2;

/**
 * Японская B.League может называться по-разному в ленте: «Би-лига Премьер»,
 * «B.League Premier» или по URL j-league/b-league. Не распространяем правило
 * на остальной японский баскетбол без упоминания лиги.
 */
export function isJapaneseBLeague(
  ev: Pick<EvFull, "cat" | "league" | "country"> & { ref?: { url?: string } },
): boolean {
  if (ev.cat !== "basketball") return false;
  const text = `${ev.league} ${ev.country} ${ev.ref?.url ?? ""}`.toLowerCase();
  const japan = /япон|japan|\bjapan\b|\bjpn\b/.test(text);
  const league = /би[\s.-]*лига|b[\s.-]*league|j[\s.-]*league|\bb[123]\b/.test(text);
  return japan && league;
}

const mskDay = (ts: number) => Math.floor((ts + 3 * HOUR) / DAY);

/**
 * Для будущих B.League оставляет не более лимита матчей на день во всех
 * подразделах лиги. Выбираем приоритетные и ближайшие по старту; завершённые матчи не скрываем,
 * чтобы история и разбор промахов продолжали работать.
 */
export function limitUpcomingBLeague<T extends EvFull>(events: T[], _now: number, limit = B_LEAGUE_DAILY_LIMIT): T[] {
  const groups = new Map<string, T[]>();
  for (const event of events) {
    if (!isJapaneseBLeague(event) || event.state !== "pre") continue;
    const key = String(mskDay(event.ts));
    groups.set(key, [...(groups.get(key) ?? []), event]);
  }
  const excluded = new Set<string>();
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => b.prio - a.prio || a.ts - b.ts || a.key.localeCompare(b.key));
    for (const event of sorted.slice(Math.max(0, limit))) excluded.add(event.key);
  }
  return events.filter((event) => !excluded.has(event.key));
}
