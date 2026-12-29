import type { Cat, Day, Ev } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** По истечении этого срока неподтверждённое событие не должно оставаться в лайве. */
export const EVENT_ARCHIVE_AFTER_MS = 4 * HOUR;
const SCORE_LIVE_AFTER_MS = 5 * MINUTE;
const DELAYED_AFTER_MS = 45 * MINUTE;

const mskDay = (t: number) => Math.floor((t + 3 * HOUR) / (24 * HOUR));
const hasCompleteScore = (e: Pick<Ev, "hs" | "as">) => e.hs != null && e.as != null;

/** Порядок дисциплин в вкладке «В лайве»: теннис всегда после всех остальных. */
export const LIVE_SPORT_ORDER: readonly Cat[] = ["hockey", "basketball", "football", "volleyball", "esports", "tennis"];

export function liveSportRank(cat: Cat): number {
  const index = LIVE_SPORT_ORDER.indexOf(cat);
  return index < 0 ? LIVE_SPORT_ORDER.length : index;
}

/**
 * Стабильно сортирует события по видам спорта, не меняя порядок внутри группы.
 * Отдельный helper нужен клиентской ленте и тестам, чтобы порядок не зависел
 * от приоритета событий и порядка лиг в исходном фиде.
 */
export function sortLiveEventsBySport<T extends Pick<Ev, "cat">>(events: readonly T[]): T[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => liveSportRank(a.event.cat) - liveSportRank(b.event.cat) || a.index - b.index)
    .map(({ event }) => event);
}

/**
 * Можно ли показывать событие как идущее сейчас.
 *
 * Явный статус `in` сохраняем для недавних матчей, в том числе без счёта:
 * источник может присылать счёт с задержкой. fallback по счёту для `pre`
 * оставляем только в первые 4 часа — старый финальный счёт не должен
 * бесконечно превращаться в лайв.
 */
export function isLiveEvent(e: Pick<Ev, "state" | "ts" | "hs" | "as">, now: number): boolean {
  const age = now - e.ts;
  if (age > EVENT_ARCHIVE_AFTER_MS) return false;
  return e.state === "in" || (e.state === "pre" && hasCompleteScore(e) && age > SCORE_LIVE_AFTER_MS);
}

/** Общее правило серверного снапшота и клиентской ленты. */
export function dayOf(e: Ev, now: number, expandTomorrow = false): Day | null {
  const d = mskDay(e.ts) - mskDay(now);
  if (e.state === "post") return d >= -1 ? "past" : null;
  if (e.state !== "pre" && e.state !== "in") return null;

  if (isLiveEvent(e, now)) return "live";

  // Событие старше 4 часов без подтверждённого финиша не показываем ни как
  // расписание, ни как задержку, ни как лайв. Особенно важно для частичного
  // или отсутствующего счёта: VS не должно маскировать старое событие.
  if (now - e.ts > EVENT_ARCHIVE_AFTER_MS) return null;

  // Старт давно пропущен, а фид всё ещё говорит «до матча»: отдельная задержка.
  if (now - e.ts > DELAYED_AFTER_MS) return "delayed";
  if (d === 0 || (d < 0 && now - e.ts < HOUR)) return "today";
  if (d === 1 || (expandTomorrow && d === 2)) return "tomorrow";
  return null;
}
