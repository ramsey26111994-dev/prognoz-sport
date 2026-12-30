import type { Express, ExpressKind, ExpressLeg } from "./types";

export const isSuperExpress = (x: Express): boolean => x.kind === "super-confident" || x.kind === "super-luck";
export const isExpressKind = (x: Express, kind: ExpressKind): boolean => (x.kind ?? "daily") === kind;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Номер МСК-дня момента: граница дня — полночь по Москве (UTC+3), а не UTC. */
export const mskDayOf = (now: number): number => Math.floor((now + 3 * HOUR) / DAY);

/** Ежедневная генерация завтрашнего набора: [21:00, 23:00) МСК. */
export const DAILY_EXPRESS_WINDOW_START = 21 * 60;
export const DAILY_EXPRESS_WINDOW_END = 23 * 60;

export function isDailyExpressWindow(now: number): boolean {
  const mskTime = (((now + 3 * HOUR) % DAY) + DAY) % DAY;
  const minute = Math.floor(mskTime / 60_000);
  return minute >= DAILY_EXPRESS_WINDOW_START && minute < DAILY_EXPRESS_WINDOW_END;
}

/** Только карточки текущего МСК-дня показываем как экспрессы дня. */
export function isCurrentDayExpress(x: Express, now: number): boolean {
  return x.day === mskDayOf(now);
}

/** На главной сейчас нужны также завтрашние карточки по отдельному запросу владельца. */
export function isCurrentOrTomorrowDayExpress(x: Express, now: number): boolean {
  const day = mskDayOf(now);
  return x.day === day || x.day === day + 1;
}

/**
 * Pending предыдущего МСК-дня уже не является открытым экспрессом.
 * Рассчитанные карточки специально не фильтруем: их история остаётся в хранилище.
 */
export function isStalePendingExpress(x: Express, now: number): boolean {
  return x.status === "pending" && x.day < mskDayOf(now);
}

/** Экспресс уже мёртв: хотя бы одна нога проиграла — на главную его не показываем, только в архив. */
export const hasLostLeg = (x: Express): boolean => x.legs.some((l) => l.status === "lost");

/** Сколько свежих карточек показываем в шапке статистики. */
export const SHOWN_EXPRESS_LIMIT = 5;
/** Из них не зашедших — не больше двух самых свежих (последние разобранные), остальные уходят в архив. */
export const SHOWN_LOST_LIMIT = 2;

/**
 * Делит историю (от новой к старой) на «свежие сверху» и архив: сверху не
 * более SHOWN_EXPRESS_LIMIT карточек, и среди них не зашедших не больше
 * SHOWN_LOST_LIMIT (самые свежие разобранные). Void занимает место, но проигравшим
 * не считается.
 */
/**
 * Внутри архива виден только первый (самый свежий) проигравший экспресс:
 * остальные проигравшие прячем за раскрывающейся кнопкой. Непроигравшие
 * (won/void/pending) всегда видны.
 */
export function splitArchiveLost(list: Express[]): { visible: Express[]; hiddenLost: Express[] } {
  const visible: Express[] = [];
  const hiddenLost: Express[] = [];
  let seenLost = 0;
  for (const x of list) {
    if (x.status === "lost") {
      seenLost++;
      if (seenLost === 1) visible.push(x);
      else hiddenLost.push(x);
    } else {
      visible.push(x);
    }
  }
  return { visible, hiddenLost };
}

export function splitShownExpresses(history: Express[]): { shown: Express[]; archived: Express[] } {
  const shown: Express[] = [];
  const archived: Express[] = [];
  let shownLost = 0;
  for (const x of history) {
    const lost = x.status === "lost";
    if (shown.length < SHOWN_EXPRESS_LIMIT && (!lost || shownLost < SHOWN_LOST_LIMIT)) {
      shown.push(x);
      if (lost) shownLost++;
    } else {
      archived.push(x);
    }
  }
  return { shown, archived };
}

/** Стабильно опускает экспрессы с уже проигранной ногой, не меняя остальной порядок. */
export function sortExpressesByLostLeg(list: Express[]): Express[] {
  const lost = (x: Express) => x.legs.some((l) => l.status === "lost");
  return [...list].sort((a, b) => Number(lost(a)) - Number(lost(b)));
}

/**
 * Порядок для главной: незавершённые старые карточки остаются сверху,
 * новые pending идут ниже, а завершённая история — в конце.
 * Внутри одного дня сохраняем прежнюю логику lost/started и времени старта.
 */
export function sortExpressesForDisplay(list: Express[], now: number): Express[] {
  const lost = (x: Express) => x.legs.some((l) => l.status === "lost");
  const started = (x: Express) => x.legs.some((l) => l.ts <= now);
  return [...list].sort((a, b) => {
    const aPending = a.status === "pending";
    const bPending = b.status === "pending";
    if (aPending !== bPending) return aPending ? -1 : 1;
    if (aPending && a.day !== b.day) return a.day - b.day;
    const lostDiff = Number(lost(a)) - Number(lost(b));
    if (lostDiff) return lostDiff;
    if (aPending) {
      const startedDiff = Number(started(a)) - Number(started(b));
      if (startedDiff) return startedDiff;
      return (a.legs[0]?.ts ?? 0) - (b.legs[0]?.ts ?? 0) || a.id.localeCompare(b.id);
    }
    // Для завершённых карточек приоритет имеет время расчёта.
    return (b.settledAt ?? 0) - (a.settledAt ?? 0) || (b.legs[0]?.ts ?? 0) - (a.legs[0]?.ts ?? 0) || a.id.localeCompare(b.id);
  });
}

/**
 * Внутри карточки живые/выигрышные/возвратные ноги остаются сверху, а
 * проигранные — внизу; относительный порядок внутри каждой группы сохраняется.
 */
export function sortExpressLegsByLostLeg(legs: ExpressLeg[]): ExpressLeg[] {
  return [...legs].sort((a, b) => Number(a.status === "lost") - Number(b.status === "lost"));
}
