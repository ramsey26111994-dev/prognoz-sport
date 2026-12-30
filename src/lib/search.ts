import type { Ev } from "./types";

/** Нормализация имён команд: регистр, ё/е, знаки и лишние пробелы не мешают поиску. */
export function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-z0-9а-я]+/giu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function eventText(event: Ev): string {
  return normalizeSearch(
    [
      event.home,
      event.away,
      event.homeAbbr,
      event.awayAbbr,
      event.league,
      event.country,
      event.sport,
      event.game,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function eventRank(event: Ev): number {
  if (event.state === "in") return 0;
  if (event.state === "pre") return 1;
  if (event.state === "post") return 2;
  return 3;
}

function compareEvents(a: Ev, b: Ev): number {
  const rank = eventRank(a) - eventRank(b);
  if (rank !== 0) return rank;
  if (a.state === "post" && b.state === "post") {
    return (b.finishedAt ?? b.ts) - (a.finishedAt ?? a.ts) || b.ts - a.ts;
  }
  return a.ts - b.ts;
}

/**
 * Ищем по событиям из общего स्नапшота сайта. Все слова запроса должны
 * встречаться в карточке, а точное совпадение названия команды получает
 * приоритет над совпадением в названии лиги.
 */
export function searchEvents(events: readonly Ev[], query: string): Ev[] {
  const phrase = normalizeSearch(query);
  if (!phrase) return [];
  const tokens = phrase.split(" ");
  const seen = new Set<string>();
  const ranked: { event: Ev; score: number }[] = [];

  for (const event of events) {
    if (seen.has(event.key)) continue;
    seen.add(event.key);
    const haystack = eventText(event);
    if (!tokens.every((token) => haystack.includes(token))) continue;

    const names = [normalizeSearch(event.home), normalizeSearch(event.away)];
    const abbreviations = [normalizeSearch(event.homeAbbr), normalizeSearch(event.awayAbbr)];
    let score = 0;
    if (names.includes(phrase)) score += 120;
    if (names.some((name) => name.startsWith(phrase))) score += 70;
    else if (names.some((name) => name.includes(phrase))) score += 45;
    if (abbreviations.some((name) => name === phrase || name.startsWith(phrase))) score += 30;
    if (tokens.length > 1) {
      score += tokens.reduce(
        (sum, token) => sum + (names.some((name) => name.includes(token)) ? 4 : 0),
        0,
      );
    }
    ranked.push({ event, score });
  }

  return ranked
    .sort((a, b) => b.score - a.score || compareEvents(a.event, b.event))
    .map(({ event }) => event);
}
