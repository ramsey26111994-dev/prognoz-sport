import type { Cat, Game, PickStatus, RecView, SpecialLine, SpecialsView } from "./types";
import { pct } from "./format";
import { poissonOver } from "./corners";

export interface BookTotalLine {
  line: number;
  over: number;
  under: number;
  book: string;
}

export interface TopPickContext {
  /** Sport category: hockey gets its own banner composition (see selectTopPicks). */
  cat?: Cat;
  recommendations?: readonly RecView[];
  specials?: SpecialsView | null;
  /** Bookmaker total lines used for the statistical fallback below. */
  totals?: readonly BookTotalLine[];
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

/**
 * Expected match total from recent championship form blended with H2H —
 * never H2H alone when league form is available. Form remains the larger
 * weight because recent league matches describe current tempo and scoring.
 */
const expectedTotal = (context: TopPickContext): { exp: number; basis: string } | null => {
  const homeTotal = recentTotal(context.homeGames ?? []);
  const awayTotal = recentTotal(context.awayGames ?? []);
  const formExp =
    homeTotal != null && awayTotal != null ? (homeTotal + awayTotal) / 2 : (homeTotal ?? awayTotal);
  const h2hExp = recentTotal(context.h2hGames ?? []);
  if (formExp != null && h2hExp != null)
    return { exp: 0.65 * formExp + 0.35 * h2hExp, basis: "последним матчам чемпионата и личным встречам" };
  if (formExp != null) return { exp: formExp, basis: "последним матчам чемпионата" };
  if (h2hExp != null) return { exp: h2hExp, basis: "личным встречам" };
  return null;
};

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
 * Statistical over/under candidates priced by bookmaker total lines.
 * Probabilities come from a Poisson expectation built on recent championship
 * form (both teams' scoring/conceding) blended with H2H — the same basis the
 * user asked for hockey totals and shots-adjacent markets.
 */
const statTotalCandidates = (context: TopPickContext): TopPick[] => {
  const expInfo = expectedTotal(context);
  if (!expInfo) return [];
  const out: TopPick[] = [];
  for (const t of context.totals ?? []) {
    if (!finite(t.line) || !finite(t.over) || !finite(t.under)) continue;
    const pOverRaw = poissonOver(expInfo.exp, t.line);
    const invOver = 1 / t.over;
    const invUnder = 1 / t.under;
    const noVigOver = invOver / (invOver + invUnder);
    const sides = [
      { sel: "over", label: `ТБ ${number1(t.line)}`, p: pOverRaw, odds: t.over, noVig: noVigOver },
      { sel: "under", label: `ТМ ${number1(t.line)}`, p: 1 - pOverRaw, odds: t.under, noVig: 1 - noVigOver },
    ];
    // One line, one recommendation: never show both ТБ and ТМ of the same
    // total as two "recommended" bets — keep only the stronger side.
    const validSides = sides
      .map((side) => ({ ...side, prob: Math.round(side.p * 10000) / 10000 }))
      .filter((side) => validProbability(side.prob) && validCoef(side.odds))
      .sort((a, b) => b.prob - a.prob || b.odds - a.odds);
    for (const side of validSides.slice(0, 1)) {
      const prob = side.prob;
      out.push({
        id: `market:total:${side.sel}:${t.line}:null`,
        label: side.label,
        odds: side.odds,
        book: t.book || "Букмекер",
        probability: prob,
        reason: `Ожидаемый тотал по ${expInfo.basis} — ${number1(expInfo.exp)}.`,
        edge: Math.round((prob - side.noVig) * 10000) / 10000,
        ev: Math.round((prob * side.odds - 1) * 10000) / 10000,
        kind: "market",
      });
    }
  }
  return out;
};

/**
 * Display-only top three recommended bets. Special markets are the primary
 * pool (corners/cards/fouls totals, BTTS, team totals) — handicaps are
 * excluded everywhere and the coefficient must be at least 1.65. When fewer
 * than `limit` special bets clear the bar, the remaining slots are filled by
 * main recommendations and then by statistical totals priced from bookmaker
 * total lines, with probabilities from recent championship form blended with
 * H2H. This never changes the model, the main prediction, or the internal
 * express pool.
 */
export function selectTopPicks(context: TopPickContext, limit = 3): TopPick[] {
  const max = Math.max(0, Math.floor(limit));
  if (!max) return [];

  // Several bookmakers can quote the same outcome. Keep the highest model
  // estimate, then the better price, so one real outcome does not take two
  // of the three visible slots.
  const byProb = (list: TopPick[]): TopPick[] => {
    const unique = new Map<string, TopPick>();
    for (const candidate of list) {
      const old = unique.get(candidate.id);
      if (!old || candidate.probability > old.probability || (candidate.probability === old.probability && candidate.odds > old.odds)) {
        unique.set(candidate.id, candidate);
      }
    }
    return [...unique.values()].sort((a, b) => b.probability - a.probability || b.odds - a.odds);
  };

  const specialPicks = byProb(
    (context.specials?.lines ?? []).map((line) => specialCandidate(line, context)).filter((c): c is TopPick => Boolean(c)),
  );

  // ХОККЕЙ: фиксированная композиция баннера по статистике, а не три самых
  // вероятных тотала с разных линий. Порядок: 1) броски по воротам (спец-линия
  // по средним броскам команд), 2) ровно один тотал по шайбам — сторона по
  // ожидаемому тоталу (форма чемпионата + личные встречи), 3) П1/П2.
  // Противоположные стороны (ТБ+ТМ) и повтор тотала в баннере недопустимы.
  if (context.cat === "hockey") {
    const isShotsPick = (c: TopPick) => /брос|shots/i.test(`${c.id} ${c.label}`);
    const goalTotalPart = (c: TopPick): { sel: string; line: number } | null => {
      if (isShotsPick(c)) return null;
      const m = c.id.match(/^market:total:([^:]+):([0-9.]+):/);
      return m ? { sel: m[1], line: parseFloat(m[2]) } : null;
    };
    const isGoalTotalPick = (c: TopPick) => goalTotalPart(c) != null;
    const isMoneylinePick = (c: TopPick) => c.id.startsWith("market:ml:");
    const mlSide = (c: TopPick) => c.id.split(":")[2] ?? "";
    const exp = expectedTotal(context)?.exp ?? null;
    const consistentTotal = (c: TopPick) => {
      const t = goalTotalPart(c);
      if (!t || exp == null) return true;
      return t.sel === "over" ? exp > t.line : exp < t.line;
    };

    const specialIdsH = new Set(specialPicks.map((pick) => pick.id));
    const recPicks = byProb(
      (context.recommendations ?? [])
        .map((rec) => recCandidate(rec, context))
        .filter((c): c is TopPick => c != null && !specialIdsH.has(c.id)),
    );
    const statTotals = statTotalCandidates(context);

    const picks: TopPick[] = [];
    const usedIds = new Set<string>();
    let goalTotalTaken = false;
    let mlSideTaken: string | null = null;
    const take = (c: TopPick | undefined | null): boolean => {
      if (!c || picks.length >= max || usedIds.has(c.id)) return false;
      picks.push(c);
      usedIds.add(c.id);
      return true;
    };

    take(specialPicks.find(isShotsPick));
    const totalPool = byProb([...statTotals, ...recPicks.filter(isGoalTotalPick)]).filter(consistentTotal);
    if (take(totalPool[0])) goalTotalTaken = true;
    const mlPool = recPicks.filter(isMoneylinePick);
    if (mlPool.length && take(mlPool[0])) mlSideTaken = mlSide(mlPool[0]);

    for (const c of specialPicks) {
      if (usedIds.has(c.id)) continue;
      if (goalTotalTaken && isGoalTotalPick(c)) continue;
      take(c);
    }
    for (const c of byProb([...recPicks, ...statTotals])) {
      if (usedIds.has(c.id)) continue;
      if (isGoalTotalPick(c)) {
        if (goalTotalTaken || !consistentTotal(c)) continue;
        if (take(c)) goalTotalTaken = true;
        continue;
      }
      if (isMoneylinePick(c) && mlSideTaken && mlSide(c) !== mlSideTaken) continue;
      take(c);
    }
    return picks.slice(0, max);
  }

  if (specialPicks.length >= max) return specialPicks.slice(0, max);

  const specialIds = new Set(specialPicks.map((pick) => pick.id));
  const fillers = byProb(
    [
      ...(context.recommendations ?? []).map((rec) => recCandidate(rec, context)),
      ...statTotalCandidates(context),
    ].filter((c): c is TopPick => c != null && !specialIds.has(c.id)),
  );
  return [...specialPicks, ...fillers].slice(0, max);
}
