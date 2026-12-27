import type { Game } from "./types";
import { norm } from "./http";

/** Единый результат матча для модели и всех индикаторов формы. */
export function gameResult(game: Pick<Game, "gf" | "ga">): Game["r"] {
  return game.gf > game.ga ? "W" : game.gf < game.ga ? "L" : "D";
}

/** Исправляет результат и в freshly loaded, и в старой кэшированной истории. */
export function normalizeGameResults(games: Game[] | undefined): Game[] {
  if (!Array.isArray(games)) return [];
  return games.filter(validGame).map((game) => ({
    ...game,
    opp: typeof game.opp === "string" ? game.opp : "",
    oppLogo: typeof game.oppLogo === "string" && game.oppLogo ? game.oppLogo : null,
    league: typeof game.league === "string" ? game.league : "",
    r: gameResult(game),
  }));
}

const opponentKey = (value: unknown) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9]+/)
    .filter(Boolean)
    .map((token) => {
      // Локализованные источники могут писать Manchester/Манчестер и Man/Ман.
      if (token === "manchester" || token === "манчестер" || token === "ман") return "man";
      if (token === "юнайтед") return "united";
      return token;
    })
    .filter((token) => !["city", "сити", "town", "таун", "fc", "фк"].includes(token))
    .join(" ");

/**
 * Два источника могут называть одну команду по-разному. Не используем произвольное
 * «одна строка содержит другую»: Real Madrid и Real Madrid Castilla — разные команды.
 */
function sameOpponent(a: unknown, b: unknown): boolean {
  const x = opponentKey(a);
  const y = opponentKey(b);
  return Boolean(x && y) && x === y;
}

const gameId = (value: unknown): string => {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
};

/** Признак одного и того же матча в разных источниках истории. */
export function sameGame(a: Game, b: Game): boolean {
  if (!a || !b) return false;
  const aId = gameId(a.id);
  const bId = gameId(b.id);
  // Пустые/отсутствующие id в старом кэше не являются общим идентификатором:
  // иначе все такие записи склеивались бы в один матч.
  if (aId && bId && aId === bId) return true;
  if (
    !Number.isFinite(a.ts) ||
    !Number.isFinite(b.ts) ||
    typeof a.home !== "boolean" ||
    typeof b.home !== "boolean" ||
    a.home !== b.home ||
    !Number.isFinite(a.gf) ||
    !Number.isFinite(b.gf) ||
    !Number.isFinite(a.ga) ||
    !Number.isFinite(b.ga) ||
    a.gf !== b.gf ||
    a.ga !== b.ga
  )
    return false;
  const delta = Math.abs(a.ts - b.ts);
  if (delta > 3 * 60 * 60_000) return false;
  if (sameOpponent(a.opp, b.opp)) return true;
  // Пустое название не должно склеивать два разных матча. Если оба названия
  // непустые и не совпадают после нормализации, это разные соперники.
  return !a.opp || !b.opp ? delta <= 5 * 60_000 : false;
}

function validGame(game: Game): boolean {
  return (
    Boolean(game) &&
    Number.isFinite(game.ts) &&
    Number.isFinite(game.gf) &&
    Number.isFinite(game.ga) &&
    game.gf >= 0 &&
    game.ga >= 0 &&
    typeof game.home === "boolean"
  );
}

/**
 * Убирает дубли из объединённой истории, не изменяя входные массивы.
 * Возвращает матчи от новых к старым; при дубле сохраняем лучший логотип.
 * Битые кэшированные записи отбрасываются, а не показываются как ничьи.
 */
export function recentGames(games: Game[] | undefined, limit = 10): Game[] {
  if (!Array.isArray(games) || !games.length) return [];
  const sorted = normalizeGameResults(games)
    .map((game) => ({
      ...game,
      // Старые записи могли не иметь id. Стабильный служебный ключ нужен только
      // для React и последующего сравнения; результат матча от него не зависит.
      id:
        gameId(game.id) ||
        `legacy:${JSON.stringify([game.ts, game.home, game.opp ?? "", game.gf, game.ga, game.league ?? ""])}`,
    }))
    .sort((a, b) => b.ts - a.ts);
  const out: Game[] = [];
  for (const game of sorted) {
    const normalized = { ...game, r: gameResult(game) };
    const oldIndex = out.findIndex((old) => sameGame(old, normalized));
    if (oldIndex < 0) {
      out.push(normalized);
      continue;
    }
    const old = out[oldIndex];
    out[oldIndex] = {
      ...old,
      opp: old.opp || normalized.opp,
      oppLogo: old.oppLogo || normalized.oppLogo || null,
      league: old.league || normalized.league,
    };
  }
  return out.slice(0, Math.max(0, limit));
}

/** Старый ключ объединения источников: день в МСК и нормализованное название соперника. */
const legacyGameKey = (game: Game): string | null => {
  if (!Number.isFinite(game.ts)) return null;
  const opp = typeof game.opp === "string" ? norm(game.opp) : "";
  const id = gameId(game.id);
  if (!opp && !id) return null;
  return `${Math.floor((game.ts + 3 * 60 * 60_000) / 86_400_000)}:${opp || id}`;
};

/**
 * Объединяет два источника без потери основного: Flashscore остаётся приоритетным,
 * второй источник добавляет только отсутствующие матчи. Сначала очищаем и
 * дедуплицируем каждый список, затем делаем общий dedup до slice.
 */
export function mergeGameSources(primary: Game[] | undefined, extra: Game[] | undefined, limit = 10): Game[] {
  const cleanPrimary = recentGames(primary, Number.MAX_SAFE_INTEGER);
  const cleanExtra = recentGames(extra, Number.MAX_SAFE_INTEGER);
  const merged = [...cleanPrimary];
  for (const candidate of cleanExtra) {
    const duplicateIndex = merged.findIndex((old) => sameGame(old, candidate));
    if (duplicateIndex >= 0) {
      const old = merged[duplicateIndex];
      // Второй источник не заменяет primary, но может добить отсутствующую
      // эмблему/название. При конфликте соперников метаданные не переносим:
      // даже совпадающий id не даёт права смешивать разные записи.
      if (!old.opp || !candidate.opp || sameOpponent(old.opp, candidate.opp)) {
        merged[duplicateIndex] = {
          ...old,
          opp: old.opp || candidate.opp,
          oppLogo: old.oppLogo || candidate.oppLogo || null,
          league: old.league || candidate.league,
        };
      }
      continue;
    }
    // Старый ключ нужен только для совместимости с legacy-кэшем. Не добиваем
    // им метаданные: день + соперник могут описывать разные матчи.
    const legacyDuplicate = merged.some((old) => {
      const oldKey = legacyGameKey(old);
      const candidateKey = legacyGameKey(candidate);
      return Boolean(oldKey && candidateKey && oldKey === candidateKey);
    });
    if (!legacyDuplicate) merged.push(candidate);
  }
  return recentGames(merged, limit);
}

/** Пять последних уникальных матчей в хронологическом порядке для кружков формы. */
export function formWindow(games: Game[] | undefined, count = 5): Game[] {
  return recentGames(games, count).reverse();
}

/**
 * H2H хранит счёт и oppLogo со стороны текущей домашней команды. Для строки
 * архива показываем исторических хозяев/гостей: при home=false разворачиваем
 * и эмблемы, и счёт. Сводка формы при этом остаётся в текущей перспективе.
 */
export function h2hView(
  game: Pick<Game, "home" | "oppLogo" | "gf" | "ga">,
  homeLogo: string | null,
  awayLogo: string | null,
): { logos: [string | null, string | null]; score: [number, number]; result: Game["r"] } {
  const logos = h2hLogos(game, homeLogo, awayLogo);
  if (game.home) return { logos, score: [game.gf, game.ga], result: gameResult(game) };
  return {
    logos,
    score: [game.ga, game.gf],
    result: gameResult({ gf: game.ga, ga: game.gf }),
  };
}

/** Эмблемы H2H в историческом порядке хозяев/гостей. */
export function h2hLogos(
  game: Pick<Game, "home" | "oppLogo">,
  homeLogo: string | null,
  awayLogo: string | null,
): [string | null, string | null] {
  const opponentLogo = game.oppLogo || awayLogo;
  return game.home ? [homeLogo, opponentLogo] : [opponentLogo, homeLogo];
}
