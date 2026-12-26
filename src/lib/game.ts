import type { Game } from "./types";

/** Единый результат матча для модели и всех индикаторов формы. */
export function gameResult(game: Pick<Game, "gf" | "ga">): Game["r"] {
  return game.gf > game.ga ? "W" : game.gf < game.ga ? "L" : "D";
}

/** Исправляет результат и в freshly loaded, и в старой кэшированной истории. */
export function normalizeGameResults(games: Game[] | undefined): Game[] {
  return Array.isArray(games) ? games.map((game) => ({ ...game, r: gameResult(game) })) : [];
}
