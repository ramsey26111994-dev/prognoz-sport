import type { Game, PickStatus, RecView, SpecialLine, SpecialsView } from "./types";
import { pct } from "./format";

export interface TopPickContext {
  recommendations?: readonly RecView[];
  specials?: SpecialsView | null;
  /** Recent, already deduplicated games used only to explain a display pick. */
  homeGames?: readonly Game[];
  awayGames?: readonly Game[];
  h2hGames?: readonly Game[];
  homeName?: string;
  awayName?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  homeAbbr?: string;
  awayAbbr?: string;
  league?: string;
}

export interface TopPick {
  id: string;
  label: string;
  odds: number;
  book: string;
  probability: number;
  reason: string;
  edge: number | null;
  ev: number | null;
  status?: PickStatus;
  kind: "market" | "special";
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const validProbability = (value: unknown): value is number => finite(value) && value > 0 && value < 1;
const TOP_PICK_MIN_COEF = 1.65;
const validCoef = (value: unknown): value is number => finite(value) && value >= TOP_PICK_MIN_COEF;
const number1 = (value: number) => value.toFixed(1).replace(".", ",");
const signedPercent = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value * 100).toFixed(1).replace(".", ",")}%`;
const average = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const recentTotal = (games: readonly Game[]) => average(games.map((game) => game.gf + game.ga));
const recentWinRate = (games: readonly Game[]) => average(games.map((game) => (game.r === "W" ? 1 : 0)));
const bothScoreRate = (games: readonly Game[]) =>
  average(games.map((game) => (game.gf >= 1 && game.ga >= 1 ? 1 : 0)));

const marketReason = (rec: RecView, context: TopPickContext): string => {
  const homeName = context.homeName ?? "Хозяева";
  const awayName = context.awayName ?? "Гости";
  const homeTotal = recentTotal(context.homeGames ?? []);
  const awayTotal = recentTotal(context.awayGames ?? []);
  if (rec.market === "total" && homeTotal != null && awayTotal != null) {
    return `Средний тотал команд — ${number1(homeTotal)} и ${number1(awayTotal)}; вместе ${number1(homeTotal + awayTotal)}.`;
  }
  if (rec.market === "btts") {
    const h2h = context.h2hGames ?? [];
    const rate = bothScoreRate(h2h);
    if (rate != null) return `В ${h2h.length} личных встречах обе забивали в ${pct(rate)}.`;
  }
  if (rec.market !== "btts") {
    const homeWins = recentWinRate(context.homeGames ?? []);
    const awayWins = recentWinRate(context.awayGames ?? []);
    if (homeWins != null && awayWins != null) {
      return `Победы: ${homeName} — ${pct(homeWins)}, ${awayName} — ${pct(awayWins)}.`;
    }
  }
  if (rec.edge != null && rec.noVigP != null) {
    return `Оценка выше рынка без маржи на ${signedPercent(rec.edge)}.`;
  }
  if (rec.pStat != null) return `Статистическая модель даёт ${pct(rec.pStat)}.`;
  return "По доступной форме команд.";
};

const specialLabel = (line: SpecialLine): string => {
  if (line.label === "Обе забьют") return `${line.label} · ${line.sel === "yes" ? "да" : "нет"}`;
  const selection = line.sel === "over" ? "больше" : line.sel === "under" ? "меньше" : line.sel === "1" ? "хозяева" : line.sel === "2" ? "гости" : line.sel;
  const lineText = line.kind === "handicap" ? `${line.line > 0 ? "+" : ""}${number1(line.line)}` : number1(line.line);
  return `${line.label} · ${selection} ${lineText}`;
};

const specialReason = (line: SpecialLine, context: TopPickContext): string => {
  const corners = /углов/i.test(line.label);
  const cards = /карточ/i.test(line.label);
  const averages = corners ? context.specials?.avg : cards ? context.specials?.cards : null;
  if (averages && averages.home != null && averages.away != null) {
    const label = corners ? "угловые" : "карточки";
    return `Средние ${label} — ${number1(averages.home)} и ${number1(averages.away)}; вместе ${number1(averages.home + averages.away)}.`;
  }
  if (/обе забьют/i.test(line.label)) {
    const h2h = context.h2hGames ?? [];
    const rate = bothScoreRate(h2h);
    if (rate != null) return `В ${h2h.length} личных встречах обе забивали в ${pct(rate)}.`;
  }
  if (line.n > 0) return `Оценка по ${line.n} матчам статистики.`;
  return "Оценка по статистике специального рынка.";
};

const recCandidate = (rec: RecView, context: TopPickContext): TopPick | null => {
  // Fallback only (when no special-market data exists): handicaps are never
  // recommended in this block, and the price must clear the same 1.65 bar.
  if (rec.market === "hcp" || /фор/i.test(rec.label)) return null;
  if (!validCoef(rec.odds) || !validProbability(rec.p)) return null;
  return {
    id: `market:${rec.market}:${rec.sel}:${rec.line ?? "null"}:${rec.unit ?? "null"}`,
    label: rec.label,
    odds: rec.odds,
    book: rec.book || "Букмекер",
    probability: rec.p,
    reason: marketReason(rec, context),
    edge: rec.edge,
    ev: rec.ev,
    status: rec.status,
    kind: "market",
  };
};

const specialCandidate = (line: SpecialLine, context: TopPickContext): TopPick | null => {
  // Only special markets, never handicaps. Bookmaker price wins when present;
  // model-only lines (fouls, team corner totals) use the fair model coefficient
  // and are labelled as such instead of inventing a bookmaker.
  if (line.kind === "handicap" || /фор/i.test(line.label)) return null;
  if (!validProbability(line.p)) return null;
  const coef = line.odds ?? 1 / line.p;
  if (!validCoef(coef)) return null;
  return {
    id: `special:${line.kind}:${line.label}:${line.sel}:${line.line}`,
    label: specialLabel(line),
    odds: coef,
    book: line.book || "модель",
    probability: line.p,
    reason: specialReason(line, context),
    edge: line.edge,
    ev: line.ev,
    kind: "special",
  };
};

/**
 * Display-only top three recommended special bets. The pool is the special
 * markets (corners/cards/fouls totals, BTTS, team totals) — handicaps are
 * excluded and the coefficient must be at least 1.65. Main-market
 * recommendations are only a fallback when an event has no special-market
 * data at all. This never changes the model, the main prediction, or the
 * internal express pool.
 */
export function selectTopPicks(context: TopPickContext, limit = 3): TopPick[] {
  const max = Math.max(0, Math.floor(limit));
  if (!max) return [];
  const specialLines = context.specials?.lines ?? [];
  const candidates = (
    specialLines.length
      ? specialLines.map((line) => specialCandidate(line, context))
      : (context.recommendations ?? []).map((rec) => recCandidate(rec, context))
  ).filter((candidate): candidate is TopPick => Boolean(candidate));

  // Several bookmakers can quote the same outcome. Keep the highest model
  // estimate, then the better price, so one real outcome does not take two
  // of the three visible slots.
  const unique = new Map<string, TopPick>();
  for (const candidate of candidates) {
    const old = unique.get(candidate.id);
    if (!old || candidate.probability > old.probability || (candidate.probability === old.probability && candidate.odds > old.odds)) {
      unique.set(candidate.id, candidate);
    }
  }
  return [...unique.values()]
    .sort((a, b) => b.probability - a.probability || b.odds - a.odds)
    .slice(0, max);
}
