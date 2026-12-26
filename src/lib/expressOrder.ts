import type { Express, ExpressLeg } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const mskDay = (now: number) => Math.floor((now + 3 * HOUR) / DAY);

/** Только карточки текущего МСК-дня показываем как экспрессы дня. */
export function isCurrentDayExpress(x: Express, now: number): boolean {
  return x.day === mskDay(now);
}

/** На главной сейчас нужны также завтрашние карточки по отдельному запросу владельца. */
export function isCurrentOrTomorrowDayExpress(x: Express, now: number): boolean {
  const day = mskDay(now);
  return x.day === day || x.day === day + 1;
}

/**
 * Pending предыдущего МСК-дня уже не является открытым экспрессом.
 * Рассчитанные карточки специально не фильтруем: их история остаётся в хранилище.
 */
export function isStalePendingExpress(x: Express, now: number): boolean {
  return x.status === "pending" && x.day < mskDay(now);
}

/** Стабильно опускает экспрессы с уже проигранной ногой, не меняя остальной порядок. */
export function sortExpressesByLostLeg(list: Express[]): Express[] {
  const lost = (x: Express) => x.legs.some((l) => l.status === "lost");
  return [...list].sort((a, b) => Number(lost(a)) - Number(lost(b)));
}

/**
 * Внутри карточки живые/выигрышные/возвратные ноги остаются сверху, а
 * проигранные — внизу; относительный порядок внутри каждой группы сохраняется.
 */
export function sortExpressLegsByLostLeg(legs: ExpressLeg[]): ExpressLeg[] {
  return [...legs].sort((a, b) => Number(a.status === "lost") - Number(b.status === "lost"));
}
