import type { Express } from "./types";

/** Стабильно опускает экспрессы с уже проигранной ногой, не меняя остальной порядок. */
export function sortExpressesByLostLeg(list: Express[]): Express[] {
  const lost = (x: Express) => x.legs.some((l) => l.status === "lost");
  return [...list].sort((a, b) => Number(lost(a)) - Number(lost(b)));
}
