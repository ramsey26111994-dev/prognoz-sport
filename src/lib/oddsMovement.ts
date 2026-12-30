import type { Odds, Pick as PredictionPick } from "./types";

export type OddsMovementPick = Pick<
  PredictionPick,
  "market" | "sel" | "label" | "odds" | "openOdds" | "firstOdds"
> & {
  book?: string | null;
};

export type FavoriteWinPick = OddsMovementPick & Partial<Pick<PredictionPick, "p" | "winP">>;

export type OddsMovementDirection = "down" | "up" | "flat";

export interface OddsMovementPoint {
  value: number;
  label: string;
}

export interface OddsMovement {
  start: number;
  startLabel: string;
  current: number;
  delta: number;
  deltaPercent: number;
  points: OddsMovementPoint[];
  outcome: string;
  shortOutcome: string;
  direction: OddsMovementDirection;
  directionLabel: string;
  book: string | null;
  probability: number | null;
}

export interface FavoriteWinMovementInput {
  pick: FavoriteWinPick;
  home: string;
  away: string;
  odds?: Pick<Odds, "books" | "ot"> | null;
  probabilities?: PredictionPick["winP"] | null;
  line?: { h: number; d?: number | null; a: number; book: string } | null;
  overtime?: boolean;
}

type FavoriteSide = "1" | "2";
type FavoriteRow = {
  book: string;
  current: number;
  open: number | null;
  priority: number;
  order: number;
};

const validOdds = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 1;

const validProbability = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

function probabilityPair(value: PredictionPick["winP"] | null | undefined) {
  if (!value || !validProbability(value.h) || !validProbability(value.a) || (value.h === 0 && value.a === 0)) return null;
  return value;
}

function outcomeLabel(pick: OddsMovementPick, home: string, away: string): string {
  if (pick.market === "ml" && (pick.sel === "1" || pick.sel === "2")) {
    const team = pick.sel === "1" ? home : away;
    const short = pick.sel === "1" ? "П1" : "П2";
    const base = !pick.label || pick.label === pick.sel ? short : pick.label;
    return base.includes(team) ? base : `${base} · ${team}`;
  }
  if (pick.market === "ml" && pick.sel === "X") return pick.label || "Ничья";
  if (pick.market === "ml" && pick.sel === "1X") return pick.label || `1X · ${home} не проиграет`;
  if (pick.market === "ml" && pick.sel === "X2") return pick.label || `X2 · ${away} не проиграет`;
  return pick.label || pick.sel;
}

function shortOutcomeLabel(pick: OddsMovementPick): string {
  if (pick.market === "ml") {
    if (pick.sel === "1") return "П1";
    if (pick.sel === "2") return "П2";
    if (pick.sel === "X") return "Х";
    if (pick.sel === "1X") return "1X";
    if (pick.sel === "X2") return "X2";
  }
  return pick.label || pick.sel;
}

/**
 * Строим только из реально доступных котировок. openOdds — линия источника,
 * firstOdds — первый прогноз этого же исхода, odds — текущая цена.
 */
export function getOddsMovement(
  pick: OddsMovementPick,
  home: string,
  away: string,
): OddsMovement | null {
  const current = pick.odds;
  const hasOpen = validOdds(pick.openOdds);
  const start = hasOpen ? pick.openOdds : validOdds(pick.firstOdds) ? pick.firstOdds : null;
  const startLabel = hasOpen ? "открытие" : "первый прогноз";
  if (!validOdds(current) || !validOdds(start)) return null;

  const rawPoints: OddsMovementPoint[] = [];
  if (validOdds(pick.openOdds)) rawPoints.push({ value: pick.openOdds, label: "открытие" });
  if (validOdds(pick.firstOdds) && (!validOdds(pick.openOdds) || pick.firstOdds !== pick.openOdds)) {
    rawPoints.push({ value: pick.firstOdds, label: "первый прогноз" });
  }
  rawPoints.push({ value: current, label: "сейчас" });

  // Соседние одинаковые значения не нужны на графике; последняя точка всегда
  // подписана как текущая, даже если цена за время расчёта не изменилась.
  const points: OddsMovementPoint[] = [];
  for (const point of rawPoints) {
    const previous = points[points.length - 1];
    if (previous?.value === point.value) points[points.length - 1] = point;
    else points.push(point);
  }
  if (points.length === 1) points.unshift({ value: start, label: startLabel });

  const delta = Number((current - start).toFixed(4));
  const deltaPercent = Number(((current - start) / start).toFixed(4));
  const direction: OddsMovementDirection = delta < -0.0001 ? "down" : delta > 0.0001 ? "up" : "flat";
  const shortOutcome = shortOutcomeLabel(pick);
  const directionLabel =
    direction === "down" ? `кф снизился · ${shortOutcome}` : direction === "up" ? `кф вырос · ${shortOutcome}` : "без движения";

  return {
    start,
    startLabel,
    current,
    delta,
    deltaPercent,
    points,
    outcome: outcomeLabel(pick, home, away),
    shortOutcome,
    direction,
    directionLabel,
    book: pick.book ?? null,
    probability: null,
  };
}

export interface OddsComparisonSide {
  side: "1" | "2";
  current: number;
  start: number | null;
  delta: number | null;
  deltaPercent: number | null;
  direction: OddsMovementDirection;
}

export interface OddsComparison {
  home: OddsComparisonSide;
  away: OddsComparisonSide;
  book: string;
  overtime: boolean;
}

export interface OddsComparisonInput {
  odds?: Pick<Odds, "books" | "ot"> | null;
  line?: { h: number; d?: number | null; a: number; book: string } | null;
  /** Предпочтительная контора главного прогноза; не влияет на расчёт модели. */
  book?: string | null;
}

type ComparisonRow = {
  book: string;
  prio: number;
  h: number;
  a: number;
  openH?: number | null;
  openA?: number | null;
};

type ComparisonCandidate = {
  row: ComparisonRow;
  overtime: boolean;
  group: number;
  order: number;
};

const comparisonBookKey = (value: string | null | undefined) => value?.trim().toLowerCase().replace(/\s+/g, "") ?? "";
const comparisonDirection = (delta: number): OddsMovementDirection => (delta < -0.0001 ? "down" : delta > 0.0001 ? "up" : "flat");

/**
 * Два исхода победы из одной строки букмейкера. Регулярная 1X2-линия имеет
 * приоритет; победа с ОТ используется только если regular line отсутствует.
 * Открытие никогда не подменяется текущим кф или данными другой конторы.
 */
export function getOddsComparison({ odds, line, book }: OddsComparisonInput): OddsComparison | null {
  const candidates: ComparisonCandidate[] = [
    ...(odds?.books ?? []).map((row, order) => ({ row, overtime: false, group: 0, order })),
    ...(odds?.ot ?? []).map((row, order) => ({ row, overtime: true, group: 1, order })),
  ];
  const usable = candidates.filter(({ row }) => validOdds(row.h) && validOdds(row.a));
  const preferredBooks = [line?.book, book].map(comparisonBookKey).filter(Boolean);
  const selected =
    usable.find(({ row }) => preferredBooks.includes(comparisonBookKey(row.book))) ??
    [...usable].sort((a, b) => (a.row.prio ?? 999) - (b.row.prio ?? 999) || a.group - b.group || a.order - b.order)[0] ??
    (line && validOdds(line.h) && validOdds(line.a)
      ? { row: { ...line, prio: 999 }, overtime: false, group: 2, order: 0 }
      : null);
  if (!selected) return null;

  const makeSide = (side: "1" | "2"): OddsComparisonSide => {
    const current = side === "1" ? selected.row.h : selected.row.a;
    const open = side === "1" ? selected.row.openH : selected.row.openA;
    if (!validOdds(open)) return { side, current, start: null, delta: null, deltaPercent: null, direction: "flat" };
    const delta = Number((current - open).toFixed(4));
    const deltaPercent = Number(((current - open) / open).toFixed(4));
    return { side, current, start: open, delta, deltaPercent, direction: comparisonDirection(delta) };
  };

  return { home: makeSide("1"), away: makeSide("2"), book: selected.row.book, overtime: selected.overtime };
}

/**
 * Для карточки события нужен именно чистый исход победы фаворита. Главный
 * прогноз модели может быть форой, тоталом или двойным шансом, поэтому его
 * котировки нельзя просто переносить в этот блок.
 */
export function getFavoriteWinMovement({
  pick,
  home,
  away,
  odds,
  probabilities,
  line,
  overtime = false,
}: FavoriteWinMovementInput): OddsMovement | null {
  const probs = probabilityPair(probabilities);
  const mainWinSide: FavoriteSide | null = pick.market === "ml" && (pick.sel === "1" || pick.sel === "2") ? pick.sel : null;

  const rowsFor = (side: FavoriteSide): FavoriteRow[] => {
    const groups = overtime ? [odds?.ot ?? [], odds?.books ?? []] : [odds?.books ?? [], odds?.ot ?? []];
    const group = groups.find((rows) => rows.length > 0) ?? [];
    const rows = group.map((row, order) => ({
      book: row.book,
      current: side === "1" ? row.h : row.a,
      open: side === "1" ? row.openH ?? null : row.openA ?? null,
      priority: row.prio ?? 999,
      order,
    }));
    if (!rows.length && line) {
      rows.push({
        book: line.book,
        current: side === "1" ? line.h : line.a,
        open: null,
        priority: 999,
        order: 0,
      });
    }
    return rows;
  };

  const favoriteByLine = (): FavoriteSide | null => {
    const homeOdds = rowsFor("1").map((row) => row.current).filter(validOdds);
    const awayOdds = rowsFor("2").map((row) => row.current).filter(validOdds);
    if (!homeOdds.length && !awayOdds.length) return null;
    if (!homeOdds.length) return "2";
    if (!awayOdds.length) return "1";
    return Math.min(...homeOdds) <= Math.min(...awayOdds) ? "1" : "2";
  };

  const side = probs ? (probs.h >= probs.a ? "1" : "2") : mainWinSide ?? favoriteByLine();
  if (!side) return null;

  const probability = probs
    ? side === "1"
      ? probs.h
      : probs.a
    : mainWinSide === side && validProbability(pick.p)
      ? pick.p
      : null;

  // Если главный прогноз уже является победой того же фаворита, сохраняем его
  // собственную историю: открытие, первый прогноз и текущую цену.
  if (mainWinSide === side && validOdds(pick.odds) && (validOdds(pick.openOdds) || validOdds(pick.firstOdds))) {
    const movement = getOddsMovement(pick, home, away);
    if (movement) return { ...movement, probability, book: pick.book ?? movement.book };
  }

  const rows = rowsFor(side);
  const usable = rows.filter((row) => validOdds(row.current) && validOdds(row.open));
  const normalizeBook = (value: string | null | undefined) => value?.trim().toLowerCase().replace(/\s+/g, "") ?? "";
  const preferredBooks = [line?.book, pick.book].map(normalizeBook).filter(Boolean);
  const row =
    usable.find((item) => preferredBooks.includes(normalizeBook(item.book))) ??
    [...usable].sort((a, b) => a.priority - b.priority || a.order - b.order)[0];
  if (!row) return null;

  // Открытие и текущее значение всегда берём из одной строки одной конторы.
  // Это важнее, чем смешивать выгодный кф с открытием другого источника.
  const favoritePick: OddsMovementPick = {
    market: "ml",
    sel: side,
    label: `П${side}${overtime ? " (с ОТ)" : ""}`,
    odds: row.current,
    openOdds: row.open,
    firstOdds: null,
    book: row.book,
  };
  const movement = getOddsMovement(favoritePick, home, away);
  return movement ? { ...movement, probability, book: row.book } : null;
}
