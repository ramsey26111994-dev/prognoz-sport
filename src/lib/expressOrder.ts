import type { Express, ExpressLeg } from "./types";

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
