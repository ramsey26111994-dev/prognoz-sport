import type { Pick as PredictionPick } from "./types";

export type OddsMovementPick = Pick<
  PredictionPick,
  "market" | "sel" | "label" | "odds" | "openOdds" | "firstOdds"
>;

export type OddsMovementDirection = "for" | "against" | "flat";

export interface OddsMovementPoint {
  value: number;
  label: string;
}

export interface OddsMovement {
  start: number;
  startLabel: string;
  current: number;
  points: OddsMovementPoint[];
  outcome: string;
  shortOutcome: string;
  direction: OddsMovementDirection;
  directionLabel: string;
}

const validOdds = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 1;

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

  const delta = current - start;
  const direction: OddsMovementDirection = delta < -0.0001 ? "for" : delta > 0.0001 ? "against" : "flat";
  const shortOutcome = shortOutcomeLabel(pick);
  const directionLabel =
    direction === "for" ? `в пользу ${shortOutcome}` : direction === "against" ? `против ${shortOutcome}` : "без движения";

  return {
    start,
    startLabel,
    current,
    points,
    outcome: outcomeLabel(pick, home, away),
    shortOutcome,
    direction,
    directionLabel,
  };
}
