import type {
  Cat,
  Config,
  Enrich,
  EvFull,
  FactorItem,
  Game,
  LearnedWeights,
  LineUnit,
  Market,
  MissTag,
  ModelState,
  Pick,
  PickStatus,
  PlattParams,
  RestComparison,
  RestSide,
} from "./types";
import { clamp } from "./http";
import { isJapaneseBLeague } from "./leagueRules";
import { gameResult, recentGames } from "./game";

/** Модель всегда получает уникальную историю от новых матчей к старым. */
const modelGames = (games: Game[] | undefined) => recentGames(games, Number.MAX_SAFE_INTEGER);

/** Единственный источник базовых параметров модели: страница «Статистика» читает их напрямую. */
export const CONFIG: Config = {
  modelVersion: "v4.7-selflearn",
  /** Ревизия правил отбора: при повышении repickOutdated пересчитывает все
   *  ожидающие прогнозы (без смены modelVersion, чтобы не сбрасывать Platt). */
  rulesRev: 20,
  statWeight: 0.21,
  statWeightMin: 0,
  statWeightMax: 0.5,
  h2hWeight: 0.18,
  injuryStep: 0.008,
  restBaseWeight: 0.018,
  formGames: 10,
  homeEdge: { football: 1.12, hockey: 1.06, basketball: 2.6 },
  dixonColesRho: -0.11,
  hockeyNegBinR: 14,
  pFallback: 0.65,
  quoteSpread: 1.12,
  pMin: 0.68,
  oddsMin: 1.2,
  oddsMax: 1.78,
  edgeMin: 0.03,
  evMin: 0.03,
  pStrong: 0.72,
  evStrong: 0.02,
  edgeStrong: 0.02,
  edgeUncertain: 0.045,
  evUncertain: 0.045,
  thrBase: 68,
  thrMax: 78,
  noLineMinP: 0.7,
  missWindow: 8,
  missBelow: 0.75,
  missStreak: 3,
};

export const MARKET_NAME: Record<Market, string> = {
  ml: "Победа",
  dc: "Двойной шанс",
  total: "Тотал",
  hcp: "Фора",
  btts: "Обе забьют",
};

export const CAT_RU: Record<Cat, string> = { football: "Футбол", hockey: "Хоккей", basketball: "Баскетбол", tennis: "Теннис", volleyball: "Волейбол", esports: "Киберспорт" };

export const MODEL_BY_CAT: Record<Cat, string> = {
  football: "Dixon-Coles Bivariate",
  hockey: "Negative Binomial (r=14)",
  basketball: "Dynamic Pace-Sigma",
  tennis: "Markov Surface-Rank",
  volleyball: "Markov Set-Chain",
  esports: "Markov Map-Chain + Elo",
};

export const freshLearned = (): LearnedWeights => ({
  // Подобраны по log-loss на матчах 15–20.12.2026 и проверены на 20–22.12.2026. Киберспорт в проверку не входил
  statWeightByCat: {
    football: 0.15,
    hockey: 0.3,
    basketball: 0.25,
    tennis: 0.12,
    volleyball: 0.2,
    esports: 0.3,
  },
  goalScaleByCat: {
    football: 1,
    hockey: 1,
    basketball: 1,
    tennis: 1,
    volleyball: 1,
    esports: 1,
  },
  homeModByCat: {
    football: 1,
    hockey: 1,
    basketball: 1,
    tennis: 1,
    volleyball: 1,
    esports: 1,
  },
  restWeight: CONFIG.restBaseWeight,
  sosGuard: 0.13,
  trainedCount: 0,
  edgeBumpByKey: {},
  edgeBumpByLeague: {},
  edgeBumpLeagueMeta: {},
});

export const freshModel = (): ModelState => ({
  thr: { ml: 68, dc: 68, total: 68, hcp: 68, btts: 68 },
  statWeight: CONFIG.statWeight,
  recent: { ml: [], dc: [], total: [], hcp: [], btts: [] },
  keyRecent: {},
  keyRecentLeague: {},
  streak: 0,
  platt: {},
  learned: freshLearned(),
});

/** Разброс силы в день матча для игр по сетам (в логитах шанса на сет). */
export const SET_SPREAD: Partial<Record<Cat, number>> = { volleyball: 1.1, tennis: 1.1 };

/**
 * Вероятности из котировок без маржи, степенной метод: ищем k, при котором сумма (1/кф)^k равна 1.
 * Обычное деление на сумму занижает фаворитов: букмекеры закладывают в аутсайдеров больше маржи.
 */
export const noVig = (...odds: number[]) => {
  const q = odds.map((o) => 1 / o);
  const sum = q.reduce((t, x) => t + x, 0);
  if (sum <= 1 || q.some((x) => x >= 1)) return q.map((x) => x / sum);
  let [lo, hi] = [1, 4];
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (q.reduce((t, x) => t + x ** k, 0) > 1) lo = k;
    else hi = k;
  }
  const out = q.map((x) => x ** hi);
  const s = out.reduce((t, x) => t + x, 0);
  return out.map((x) => x / s);
};

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const logit = (p: number) => {
  const c = clamp(p, 0.005, 0.995);
  return Math.log(c / (1 - c));
};
const round4 = (x: number) => Math.round(x * 10000) / 10000;
const sigmoid = (z: number) => 1 / (1 + Math.exp(-clamp(z, -12, 12)));

/** На меньшей выборке калибровка в проверке на истории ухудшала прогноз. */
export const PLATT_MIN = 200;
/** Сила априорного «калибровка не нужна»: примерно 500 матчей. */
const PLATT_PRIOR = 100;

export function plattCalibrate(pRaw: number, platt?: PlattParams): number {
  if (!platt || platt.n < PLATT_MIN) return clamp(pRaw, 0.03, 0.96);
  return clamp(sigmoid(platt.a * logit(pRaw)), 0.03, 0.96);
}

/**
 * Калибровка одним наклоном, без сдвига: сдвиг прибавлял бы вероятность сразу обеим сторонам рынка.
 * Метод Ньютона с притяжением к a = 1.
 */
export function fitPlatt(samples: { pRaw: number; y: 0 | 1 }[]): PlattParams {
  let a = 1;
  for (let step = 0; step < 12; step++) {
    let g = PLATT_PRIOR * (a - 1);
    let h = PLATT_PRIOR;
    for (const s of samples) {
      const x = logit(s.pRaw);
      const q = sigmoid(a * x);
      g += (q - s.y) * x;
      h += q * (1 - q) * x * x;
    }
    a = clamp(a - g / h, 0.65, 1.35);
  }
  return { a: Math.round(a * 1000) / 1000, b: 0, n: samples.length };
}

// ---------- Расчёт дней отдыха и свежести команд ----------

function evalRestSide(evTs: number, games: Game[]): { side: RestSide; index: number } {
  const prev = games.find((g) => g.ts < evTs - 3_600_000);
  if (!prev) {
    return {
      side: { days: null, hours: null, lastTs: null, lastOpp: null, freshness: 75, label: "Нет данных календаря", tone: "unknown" },
      index: 0,
    };
  }
  const diffMs = Math.max(6 * 3_600_000, evTs - prev.ts);
  const hours = Math.round(diffMs / 3_600_000);
  const days = Math.round((diffMs / 86_400_000) * 10) / 10;

  if (days < 1.6) {
    return {
      side: { days, hours, lastTs: prev.ts, lastOpp: prev.opp, freshness: 32, label: "Усталость · B2B", tone: "danger" },
      index: -0.85,
    };
  }
  if (days < 2.6) {
    return {
      side: { days, hours, lastTs: prev.ts, lastOpp: prev.opp, freshness: 62, label: "Плотный график", tone: "warn" },
      index: -0.22,
    };
  }
  if (days <= 5.8) {
    return {
      side: { days, hours, lastTs: prev.ts, lastOpp: prev.opp, freshness: 96, label: "Пик свежести", tone: "optimal" },
      index: 0.48,
    };
  }
  if (days <= 9.5) {
    return {
      side: { days, hours, lastTs: prev.ts, lastOpp: prev.opp, freshness: 84, label: "Полный отдых", tone: "good" },
      index: 0.28,
    };
  }
  return {
    side: { days, hours, lastTs: prev.ts, lastOpp: prev.opp, freshness: 68, label: "Длинная пауза", tone: "rust" },
    index: -0.08,
  };
}

export function computeRest(evTs: number, homeGames: Game[], awayGames: Game[], restWeight = CONFIG.restBaseWeight, homeName = "Хозяева", awayName = "Гости"): RestComparison {
  const h = evalRestSide(evTs, modelGames(homeGames));
  const a = evalRestSide(evTs, modelGames(awayGames));
  const hasBoth = h.side.days != null && a.side.days != null;
  const diffDays = hasBoth ? Math.round((h.side.days! - a.side.days!) * 10) / 10 : null;
  const rawShift = hasBoth ? clamp((h.index - a.index) * restWeight, -0.032, 0.032) : 0;
  const shiftPp = Math.round(rawShift * 1000) / 10;

  let summary = "Календарная нагрузка сбалансирована — заметного перекоса по свежести нет.";
  if (!hasBoth) {
    summary = "Недостаточно дат предыдущих встреч обеих сторон — поправка на отдых равна 0 п.п.";
  } else if (Math.abs(shiftPp) >= 0.8) {
    const fresher = shiftPp > 0 ? homeName : awayName;
    const tired = shiftPp > 0 ? awayName : homeName;
    const tiredDays = shiftPp > 0 ? a.side.days! : h.side.days!;
    summary =
      tiredDays < 1.8
        ? `${tired} играет на фоне короткого восстановления (${tiredDays.toFixed(1).replace(".", ",")} дн., B2B) — модель даёт +${Math.abs(shiftPp).toFixed(1).replace(".", ",")} п.п. к шансам «${fresher}».`
        : `${fresher} имеет преимущество по восстановлению (${h.side.days!.toFixed(1).replace(".", ",")} дн. против ${a.side.days!.toFixed(1).replace(".", ",")} дн.) — поправка +${Math.abs(shiftPp).toFixed(1).replace(".", ",")} п.п.`;
  }

  return { home: h.side, away: a.side, diffDays, shiftPp, summary };
}

// ---------- Математические ядра по видам спорта ----------

function pois(l: number, n: number): number[] {
  const out = [Math.exp(-l)];
  for (let i = 1; i <= n; i++) out.push((out[i - 1] * l) / i);
  return out;
}

function negBin(lambda: number, r: number, n: number): number[] {
  const p = r / (r + lambda);
  const q = 1 - p;
  const out = [p ** r];
  for (let k = 1; k <= n; k++) out.push((out[k - 1] * (k + r - 1) * q) / k);
  return out;
}

const cdf = (z: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};

const comb = (n: number, k: number) => {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
  return r;
};

function rates(games: Game[], mean: number) {
  let w = 2.4;
  let gf = 2.4 * mean;
  let ga = 2.4 * mean;
  games.slice(0, CONFIG.formGames).forEach((g, i) => {
    const k = 0.92 ** i;
    w += k;
    gf += k * g.gf;
    ga += k * g.ga;
  });
  return { gf: gf / w, ga: ga / w };
}

const winRate = (g: Game[], prior = 2) =>
  (g.filter((x) => gameResult(x) === "W").length + 0.5 * g.filter((x) => gameResult(x) === "D").length + prior * 0.5) / (g.length + prior);

type TennisSide = "h" | "a";
type TennisRankGuard = {
  favorite: TennisSide;
  underdog: TennisSide;
  rankGap: number;
  underdogStreak: number;
};

/** Текущая серия побед: форма приходит от свежих матчей к более старым. */
const currentWinStreak = (games: Game[]): number => {
  let streak = 0;
  for (const game of [...games].sort((a, b) => b.ts - a.ts)) {
    if (gameResult(game) !== "W") break;
    streak++;
  }
  return streak;
};

/** Сторона, на которую напрямую сделан исход; тоталы не привязаны к игроку. */
const tennisPickSide = (market: Market, sel: string): TennisSide | null => {
  if (market === "ml" || market === "hcp") return sel === "1" ? "h" : sel === "2" ? "a" : null;
  if (market === "dc") return sel === "1X" ? "h" : sel === "X2" ? "a" : null;
  return null;
};

/** H2H с затуханием по давности: последние 5 встреч (массив — от свежих к старым).
 *  Плоское среднее по 20 давало 0, когда баланс 10:10, хотя команда могла
 *  выиграть все 5 последних личных встреч — именно это и должно двигать модель. */
const h2hRecent = (g: Game[]) => {
  if (g.length < 3) return 0.5;
  let w = 0;
  let wins = 0;
  g.slice(0, 5).forEach((x, i) => {
    const k = 0.85 ** i;
    w += k;
    const result = gameResult(x);
    if (result === "W") wins += k;
    else if (result === "D") wins += 0.5 * k;
  });
  const recent = (wins + 1) / (w + 2); // априор — 2 условные встречи на 50/50
  // Целиком выборка: баланс 11–9 за 20 встреч не должен отменяться случайными
  // 4–1 в свежих пяти, и наоборот. Смешиваем оба сигнала.
  let fullWins = 0;
  for (const x of g) {
    const result = gameResult(x);
    if (result === "W") fullWins += 1;
    else if (result === "D") fullWins += 0.5;
  }
  const full = (fullWins + 1) / (g.length + 2);
  return 0.55 * recent + 0.45 * full;
};
const h2hShiftPp = (g: Game[]) => (h2hRecent(g) - 0.5) * CONFIG.h2hWeight * 100;

/** Средний тотал очных встреч с затуханием по давности. Для футбола это
 *  отдельный сигнал по ТМ/ТБ: форма команд может говорить о высоком тотале,
 *  а их личные встречи — о низком. Не смешиваем его с балансом побед. */
const h2hAverageTotal = (g: Game[]): number | null => {
  if (g.length < 3) return null;
  let weight = 0;
  let total = 0;
  g.slice(0, 12).forEach((x, i) => {
    const k = 0.9 ** i;
    if (!Number.isFinite(x.gf + x.ga) || x.gf + x.ga < 0) return;
    weight += k;
    total += k * (x.gf + x.ga);
  });
  return weight ? total / weight : null;
};

export interface WeakMatchupAnalysis {
  /** True only for a future match with two weak sides and no clear advantage. */
  active: boolean;
  clearAdvantage: boolean;
  formTotal: number | null;
  h2hTotal: number | null;
  expectedTotal: number | null;
  samples: number;
  /** Empirical over probability for a total line, or null when there is no basis. */
  probability: (line: number) => number | null;
}

const gameTotal = (game: Game): number | null =>
  Number.isFinite(game.gf + game.ga) && game.gf + game.ga >= 0 ? game.gf + game.ga : null;
const winShare = (games: Game[]): number => {
  if (!games.length) return 0.5;
  return games.reduce((sum, game) => {
    const result = gameResult(game);
    return sum + (result === "W" ? 1 : result === "D" ? 0.5 : 0);
  }, 0) / games.length;
};

/**
 * A conservative fallback for weak-vs-weak meetings. It is deliberately not a
 * general claim that two teams are bad: both recent form and, when available,
 * the table must support that reading. A clear table/H2H edge disables the
 * guard; other confident non-handicap markets still keep their priority.
 *
 * The total estimate uses the last 10 unique games per side and the last 10
 * H2H meetings. H2H has a smaller weight because it is often a small sample.
 */
export function analyzeWeakMatchup(
  ev: {
    cat: EvFull["cat"];
    kind: EvFull["kind"];
    state: EvFull["state"];
    ts: number;
    bo?: number | null;
  },
  home: Game[],
  away: Game[],
  h2h: Game[],
  standing?: Enrich["standing"],
  now = Date.now(),
): WeakMatchupAnalysis {
  const homeForm = recentGames(home, 10);
  const awayForm = recentGames(away, 10);
  const h2hAll = recentGames(h2h, 20);
  const h2hForm = h2hAll.slice(0, 10);
  const supported = ev.cat !== "basketball";
  const future = ev.state === "pre" && ev.ts > now;

  const standingWeak = Boolean(standing && standing.hWinPct < 0.5 && standing.aWinPct < 0.5);
  const formWeak =
    homeForm.length >= 3 &&
    awayForm.length >= 3 &&
    winShare(homeForm) <= 0.5 &&
    winShare(awayForm) <= 0.5;
  const tableKnown = Boolean(
    standing && Number.isFinite(standing.hWinPct) && Number.isFinite(standing.aWinPct),
  );
  // Если таблица доступна, только плохая форма не должна объявлять встречу
  // «слабый–слабый»: оба клуба должны быть слабыми и по сезону. Без таблицы
  // сохраняем fallback по форме.
  const weak = standingWeak || (formWeak && !tableKnown);

  const standingClear = Boolean(
    standing &&
      Number.isFinite(standing.hPos) &&
      Number.isFinite(standing.aPos) &&
      ((Math.abs(standing.hPos - standing.aPos) >= 5 && Math.abs(standing.hWinPct - standing.aWinPct) >= 0.1) ||
        Math.abs(standing.hWinPct - standing.aWinPct) >= 0.2),
  );
  const h2hHomeWins = h2hAll.filter((game) => gameResult(game) === "W").length;
  const h2hAwayWins = h2hAll.filter((game) => gameResult(game) === "L").length;
  const h2hClear =
    h2hAll.length >= 3 &&
    Math.abs(h2hHomeWins - h2hAwayWins) >= 2 &&
    Math.abs(h2hHomeWins - h2hAwayWins) / h2hAll.length >= 0.25;
  const clearAdvantage = standingClear || h2hClear;
  const active = future && supported && weak && !clearAdvantage;

  const sideTotals = [homeForm, awayForm]
    .map((games) => games.map(gameTotal).filter((value): value is number => value != null))
    .filter((values) => values.length > 0)
    .map(avg);
  const formTotal = sideTotals.length ? avg(sideTotals) : null;
  const h2hTotals = h2hForm.map(gameTotal).filter((value): value is number => value != null);
  const h2hTotal = h2hTotals.length ? avg(h2hTotals) : null;
  const h2hWeight = h2hTotals.length >= 3 ? 0.35 : h2hTotals.length === 2 ? 0.2 : 0;
  const expectedTotal =
    formTotal == null
      ? h2hTotal
      : h2hTotal == null || !h2hWeight
        ? formTotal
        : formTotal * (1 - h2hWeight) + h2hTotal * h2hWeight;
  const allTotals = [
    ...homeForm.map(gameTotal),
    ...awayForm.map(gameTotal),
    ...h2hTotals,
  ].filter((value): value is number => value != null);
  const samples = allTotals.length;
  const minSigma = ev.cat === "football" || ev.cat === "hockey" ? 1.25 : 0.8;
  const sigma = expectedTotal == null
    ? null
    : clamp(
        Math.sqrt(samples ? avg(allTotals.map((value) => (value - expectedTotal) ** 2)) : 0),
        samples < 4 ? Math.max(minSigma, 1.2) : minSigma,
        ev.cat === "football" || ev.cat === "hockey" ? 4 : 2.5,
      );
  const best = ev.cat === "volleyball" ? 5 : ev.cat === "tennis" || ev.cat === "esports" ? ev.bo ?? 3 : null;

  return {
    active,
    clearAdvantage,
    formTotal,
    h2hTotal,
    expectedTotal,
    samples,
    probability: (line: number) => {
      if (!active || expectedTotal == null || sigma == null || !Number.isFinite(line)) return null;
      // Do not turn an impossible set/map line into a confident total.
      if (best != null && line > best + 0.6) return null;
      return clamp(1 - cdf((line - expectedTotal) / sigma), 0.03, 0.97);
    },
  };
}

export interface StatModel {
  n: number;
  h: number;
  d: number;
  a: number;
  bttsYes: number | null;
  total: (line: number) => number;
  cover: (line: number) => number;
  matrix: number[][] | null;
  mean: [number, number] | null;
  pace?: number;
  sigma?: number;
  /** Разброс тотала, нужен для поправки на свежие новости о составе */
  sigmaTotal?: number;
}

export function statModel(cat: Cat, e: Enrich, bo?: number | null, surface?: string | null, learned?: LearnedWeights, evTs?: number): StatModel | null {
  const homeG = modelGames(e?.home);
  const awayG = modelGames(e?.away);
  const n = Math.min(homeG.length, awayG.length);
  if (cat === "esports" ? homeG.length + awayG.length < 1 && !e?.rating : n < 1 && !e?.tennisRanks && !e?.rating) return null;

  const lw = learned ?? freshLearned();
  const goalScale = lw.goalScaleByCat[cat] ?? 1;
  const homeMod = lw.homeModByCat[cat] ?? 1;
  const rest = evTs ? computeRest(evTs, homeG, awayG, lw.restWeight) : null;
  const energyRatio = rest ? 1 + clamp(rest.shiftPp / 100, -0.03, 0.03) : 1;

  // 1. ФУТБОЛ: Dixon-Coles
  if (cat === "football") {
    const mean = 1.35;
    const [H, A] = [rates(homeG, mean), rates(awayG, mean)];
    const edge = CONFIG.homeEdge.football * homeMod * energyRatio;
    const formLh = clamp(((H.gf * A.ga) / mean) * edge * goalScale, 0.25, 5.2);
    const formLa = clamp((((A.gf * H.ga) / mean) / edge) * goalScale, 0.25, 5.2);
    // Личные встречи по тоталам: если команды в H2H систематически играют выше
    // или ниже, чем даёт текущая форма, смещаем ожидаемый тотал в их сторону.
    // Это напрямую меняет вероятности ТМ/ТБ (m.total), а не только текст
    // объяснения. Вес умеренный: старые очные встречи не должны полностью
    // отменять текущую форму и котировку.
    const h2hT = modelGames(e?.h2h);
    const h2hTotal = h2hAverageTotal(h2hT);
    const wH2h = h2hTotal == null ? 0 : clamp(h2hT.length / 36, 0.08, 0.3);
    const formTotal = formLh + formLa;
    const totalRatio = h2hTotal == null || formTotal <= 0
      ? 1
      : clamp(((1 - wH2h) * formTotal + wH2h * h2hTotal) / formTotal, 0.75, 1.25);
    const lh = clamp(formLh * totalRatio, 0.25, 5.2);
    const la = clamp(formLa * totalRatio, 0.25, 5.2);
    const N = 10;
    const [ph, pa] = [pois(lh, N), pois(la, N)];
    const rho = CONFIG.dixonColesRho;
    const tau = (x: number, y: number) => {
      if (x === 0 && y === 0) return Math.max(0.2, 1 - lh * la * rho);
      if (x === 0 && y === 1) return Math.max(0.2, 1 + lh * rho);
      if (x === 1 && y === 0) return Math.max(0.2, 1 + la * rho);
      if (x === 1 && y === 1) return Math.max(0.2, 1 - rho);
      return 1;
    };
    const raw = ph.map((x, i) => pa.map((y, j) => x * y * tau(i, j)));
    const normSum = raw.reduce((s, r) => s + r.reduce((a, b) => a + b, 0), 0) || 1;
    const m = raw.map((r) => r.map((v) => v / normSum));
    const sum = (f: (h: number, a: number) => boolean) => {
      let s = 0;
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) if (f(i, j)) s += m[i][j];
      return s;
    };
    return {
      n,
      h: sum((h, a) => h > a),
      d: sum((h, a) => h === a),
      a: sum((h, a) => h < a),
      bttsYes: sum((h, a) => h >= 1 && a >= 1),
      total: (l) => sum((h, a) => h + a > l),
      cover: (l) => sum((h, a) => h + l > a),
      matrix: m,
      mean: [lh, la],
    };
  }

  // 2. ХОККЕЙ: Negative Binomial
  if (cat === "hockey") {
    const mean = 2.88;
    const [H, A] = [rates(homeG, mean), rates(awayG, mean)];
    const edge = CONFIG.homeEdge.hockey * homeMod * energyRatio;
    const lh = clamp(((H.gf * A.ga) / mean) * edge * goalScale, 0.6, 6.5);
    const la = clamp((((A.gf * H.ga) / mean) / edge) * goalScale, 0.6, 6.5);
    const N = 13;
    const r = CONFIG.hockeyNegBinR;
    const [ph, pa] = [negBin(lh, r, N), negBin(la, r, N)];
    const raw = ph.map((x) => pa.map((y) => x * y));
    const normSum = raw.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0) || 1;
    const m = raw.map((row) => row.map((v) => v / normSum));
    const sum = (f: (h: number, a: number) => boolean) => {
      let s = 0;
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) if (f(i, j)) s += m[i][j];
      return s;
    };
    return {
      n,
      h: sum((h, a) => h > a),
      d: sum((h, a) => h === a),
      a: sum((h, a) => h < a),
      bttsYes: null,
      total: (l) => sum((h, a) => h + a > l),
      cover: (l) => sum((h, a) => h + l > a),
      matrix: m,
      mean: [lh, la],
    };
  }

  // 3. БАСКЕТБОЛ: динамическая sigma от Pace и NetRtg + поправка на B2B отдых
  if (cat === "basketball") {
    const all = [...homeG, ...awayG];
    const mean = avg(all.map((g) => (g.gf + g.ga) / 2)) || 82;
    const [H, A] = [rates(homeG, mean), rates(awayG, mean)];
    // Потери обеих команд складываем, а не вычитаем: без двух лидеров матч становится ниже, даже если шансы равны
    const imp = e.impact;
    const pace = ((H.gf + H.ga + A.gf + A.ga) / 2) * goalScale + (imp ? imp.home.off + imp.away.def + imp.away.off + imp.home.def : 0);
    const paceFactor = clamp(pace / 165, 0.72, 1.48);
    const diffs = all.map((g) => g.gf - g.ga);
    const empStd = diffs.length >= 6 ? Math.sqrt(avg(diffs.map((d) => (d - avg(diffs)) ** 2))) : 12;
    const sigmaMargin = clamp(0.55 * 11.8 * Math.sqrt(paceFactor) + 0.45 * empStd, 8.5, 16.5);
    const sigmaTotal = clamp(15.6 * Math.sqrt(paceFactor), 11.5, 21.5);
    const restPts = rest ? rest.shiftPp * 0.55 : 0;
    const base = (H.gf - H.ga - (A.gf - A.ga)) * 0.52 + CONFIG.homeEdge.basketball * homeMod + restPts;
    const netMargin = base + (imp ? imp.away.margin - imp.home.margin : 0);
    const h = clamp(1 - cdf(-base / sigmaMargin) + (imp ? (imp.home.pp - imp.away.pp) / 100 : 0), 0.03, 0.97);
    return {
      n,
      h,
      d: 0,
      a: 1 - h,
      bttsYes: null,
      total: (l) => 1 - cdf((l - pace) / sigmaTotal),
      cover: (l) => 1 - cdf((-l - netMargin) / sigmaMargin),
      matrix: null,
      mean: [(pace + netMargin) / 2, (pace - netMargin) / 2],
      pace,
      sigma: sigmaMargin,
      sigmaTotal,
    };
  }

  // 4. ТЕННИС / ВОЛЕЙБОЛ / КИБЕРСПОРТ
  let h: number;
  if (e?.rating) {
    const eloP = 1 / (1 + 10 ** ((e.rating.a - e.rating.h) / 400));
    if (n >= 2) {
      const [x, y] = [winRate(homeG), winRate(awayG)];
      const formP = (x * (1 - y)) / (x * (1 - y) + y * (1 - x));
      h = 0.65 * eloP + 0.35 * formP;
    } else h = eloP;
  } else {
    const [x, y] = [winRate(homeG, 3), winRate(awayG, 3)];
    h = (x * (1 - y)) / (x * (1 - y) + y * (1 - x));
    if (cat === "tennis") {
      if (surface) {
        const sh = homeG.filter((g) => g.surface === surface);
        const sa = awayG.filter((g) => g.surface === surface);
        if (sh.length >= 2 && sa.length >= 2) {
          const [sx, sy] = [winRate(sh, 2), winRate(sa, 2)];
          const surfP = (sx * (1 - sy)) / (sx * (1 - sy) + sy * (1 - sx));
          h = 0.6 * h + 0.4 * surfP;
        }
      }
      const rk = e?.tennisRanks;
      if (rk?.hRank && rk?.aRank) {
        // ITF-уровень (оба рейтинга ниже топ-300): разрыв в рейтинге — слабый
        // сигнал, он отражает очки прошлого года, а не текущую форму (игрок
        // может расти и уже быть сильнее своего рейтинга). Сжимаем rankP к 0.5
        // и снижаем вес рейтинга в смеси — форма и покрытие говорят громче.
        const itf = rk.hRank > 300 && rk.aRank > 300;
        const rankP0 = 1 / (1 + (rk.hRank / rk.aRank) ** 0.62);
        const rankP = itf ? 0.5 + (rankP0 - 0.5) * 0.55 : rankP0;
        const rankW = itf ? (n >= 3 ? 0.25 : 0.4) : n >= 3 ? 0.35 : 0.6;
        h = (1 - rankW) * h + rankW * rankP;
      }
    } else if (cat === "volleyball") {
      const setShare = (gs: Game[]) => {
        const sf = gs.reduce((s, g) => s + g.gf, 0) + 3;
        const sa = gs.reduce((s, g) => s + g.ga, 0) + 3;
        return sf / (sf + sa);
      };
      const [sh, sa] = [setShare(homeG), setShare(awayG)];
      const setP = (sh * (1 - sa)) / (sh * (1 - sa) + sa * (1 - sh));
      h = clamp(0.55 * h + 0.45 * setP + 0.03 * homeMod, 0.06, 0.94);
    }
  }

  const best = bo && bo > 1 ? bo : cat === "volleyball" ? 5 : 3;
  const need = Math.ceil(best / 2);
  // Партии одного матча не независимы: у команды бывает удачный или неудачный день. Поэтому шанс на партию
  // берём не одним числом, а средним по двум сценариям, q ± разброс (в логитах). Без этого завышена доля долгих матчей.
  const spreadBase = SET_SPREAD[cat] ?? 0;
  // Тотал сетов не должен считаться только из вероятности победы: если обе команды
  // недавно играют длинные матчи (много сетов выиграно и проиграно), затяжные
  // серии вероятнее — ТМ слабеет, а ТБ крепнет. Длина недавних матчей (затухание
  // как в rates) и длина личных встреч смешивают дисперсию сценариев «день команды».
  let spread = spreadBase;
  if (spreadBase) {
    const wLen = (gs: Game[]) => {
      let w = 0;
      let s = 0;
      gs.slice(0, CONFIG.formGames).forEach((g, i) => {
        const k = 0.92 ** i;
        w += k;
        s += k * (g.gf + g.ga);
      });
      return w ? s / w : null;
    };
    const h2hArr = e?.h2h ?? [];
    const h2hLen = h2hArr.length >= 3 ? avg(h2hArr.slice(0, 10).map((x) => x.gf + x.ga)) : null;
    const lens = [wLen(homeG), wLen(awayG), h2hLen].filter((x): x is number => x != null);
    if (lens.length) {
      const baseLen = best >= 5 ? 3.7 : best === 3 ? 2.55 : 1;
      // Длинные матчи → серии менее «решительные»: spread вниз, доля 4–5 сетов растёт.
      // Короткие матчи (много 3:0) → spread вверх, ТБ слабеет.
      spread = spreadBase * clamp(baseLen / avg(lens), 0.7, 1.3);
    }
  }
  const days = (q: number) => (spread ? [sigmoid(logit(q) - spread), sigmoid(logit(q) + spread)] : [q]);
  const series = (q: number) => {
    let s = 0;
    for (let k = 0; k < need; k++) s += comb(need + k - 1, k) * q ** need * (1 - q) ** k;
    return s;
  };
  let [lo, hi] = [0.02, 0.98];
  for (let i = 0; i < 28; i++) {
    const q = (lo + hi) / 2;
    if (avg(days(q).map(series)) < h) lo = q;
    else hi = q;
  }
  const qs = days((lo + hi) / 2);
  const sc = (H: number, A: number) =>
    avg(qs.map((q) => (H === need ? comb(need + A - 1, A) * q ** need * (1 - q) ** A : comb(need + H - 1, H) * (1 - q) ** need * q ** H)));
  const all: [number, number, number][] = [];
  for (let k = 0; k < need; k++) all.push([need, k, sc(need, k)], [k, need, sc(k, need)]);
  const sum = (f: (x: number, y: number) => boolean) => all.reduce((s, [x, y, p]) => s + (f(x, y) ? p : 0), 0);

  return {
    n,
    h,
    d: 0,
    a: 1 - h,
    bttsYes: null,
    total: (l) => (l > best + 0.6 ? 0.5 : sum((x, y) => x + y > l)),
    cover: (l) => (Math.abs(l) > best ? 0.5 : sum((x, y) => x + l > y)),
    matrix: null,
    mean: null,
  };
}

const sgn = (l: number) => (l > 0 ? `+${l}` : `${l}`);
const f1 = (x: number) => x.toFixed(1).replace(".", ",");
const f2 = (x: number) => x.toFixed(2);
const wl = (g: Game[]) => `${g.filter((x) => gameResult(x) === "W").length}–${g.filter((x) => gameResult(x) === "L").length}`;

function expectedScore(
  cat: Cat,
  m: StatModel | null,
  ok: (h: number, a: number) => boolean,
  bo?: number | null,
  favHome = true,
  fav: "h" | "a" | null = null,
): [number, number] {
  if (m?.matrix) {
    const matrix = m.matrix;
    // Счёт должен отражать фаворита по аналитике (смесь линии и статистики),
    // а не только стат-матрицу: первый проход — только победы фаворита.
    // Если такой ячейки под рынок нет (ставка на аутсайдера), второй проход —
    // как раньше: самая вероятная ячейка рынка, без ничьих при явном фаворите.
    const scan = (favWinOnly: boolean) => {
      let best: [number, number] | null = null;
      let bp = -1;
      matrix.forEach((r, h) =>
        r.forEach((p, a) => {
          if (fav && h === a) return;
          if (favWinOnly && fav && ((fav === "h" && h <= a) || (fav === "a" && h >= a))) return;
          if (p > bp && ok(h, a)) {
            bp = p;
            best = [h, a];
          }
        }),
      );
      return best;
    };
    const first = fav ? scan(true) : null;
    const best = first ?? scan(false);
    if (best) return best;
  }
  if (cat === "basketball" && m?.mean) {
    let [h, a] = [Math.round(m.mean[0]), Math.round(m.mean[1])];
    if (fav === "h" && h <= a) h = a + 2;
    else if (fav === "a" && a <= h) a = h + 2;
    if (h === a) h += favHome ? 2 : -2;
    for (let i = 0; i < 60 && !ok(h, a); i++) {
      if (ok(h + 1, a - 1)) { h++; a--; break; }
      if (ok(h - 1, a + 1)) { h--; a++; break; }
      if (ok(h + i, a)) { h += i; break; }
      if (ok(h, a + i)) { a += i; break; }
      if (ok(h - i, a - i)) { h -= i; a -= i; break; }
    }
    // Счёт не должен показывать победу нефаворита при явном перевесе смеси
    if (fav === "h" && h <= a) h = a + 2;
    else if (fav === "a" && a <= h) a = h + 2;
    return [h, a];
  }
  const fh = fav ?? (favHome ? "h" : "a");
  if (cat === "football") return fh === "h" ? [2, 1] : [1, 2];
  if (cat === "hockey") return fh === "h" ? [3, 2] : [2, 3];
  if (cat === "basketball") return fh === "h" ? [86, 79] : [79, 86];
  const need = Math.ceil((bo && bo > 0 ? bo : cat === "volleyball" ? 5 : 3) / 2);
  const opts: [number, number][] = [];
  const mh = fav ? fav === "h" : m ? m.h >= 0.5 : favHome;
  for (let k = 0; k < need; k++)
    opts.push(...((mh ? [[need, k], [k, need]] : [[k, need], [need, k]]) as [number, number][]));
  return opts.find(([h, a]) => ok(h, a)) ?? [mh ? need : Math.max(0, need - 1), mh ? Math.max(0, need - 1) : need];
}

/** Полный аналитический расчёт прогноза с учётом линии, формы, H2H, травм, отдыха команд и самообучения. */
export function predict(
  ev: EvFull,
  e: Enrich,
  st: ModelState,
  now = Date.now(),
  onDisplayRecommendations?: (recs: NonNullable<Pick["recs"]>) => void,
): Pick | null {
  const lw = st.learned ?? freshLearned();
  const m = statModel(ev.cat, e, ev.bo, ev.surface, lw, ev.ts);
  // SportScore can add display-only bookmaker rows. Never let those rows
  // silently become a second model input; old cache records keep their odds.
  const o = e.modelOdds === undefined ? e.odds : e.modelOdds;
  if (!m && !o) return null;

  const homeG = modelGames(e.home);
  const awayG = modelGames(e.away);
  const h2hGames = modelGames(e.h2h);
  const weakMatchup = analyzeWeakMatchup(ev, homeG, awayG, h2hGames, e.standing, now);
  const totalStat = (line: number, unit: LineUnit | null): number | null => {
    if (unit === "games") return null;
    const base = m?.total(line) ?? null;
    if (!weakMatchup.active) return base;
    const empirical = weakMatchup.probability(line);
    if (empirical == null) return base;
    // Keep the structural set/map model as a small safeguard, while making
    // the requested recent scoring/H2H calculation the main total signal.
    return base == null ? empirical : clamp(base * 0.25 + empirical * 0.75, 0.03, 0.97);
  };
  // Защита рейтинга относится только к ещё не начавшимся прогнозам. Ретро-
  // расчёт завершённого матча остаётся исторической записью и не перезаписывается.
  // Для пар Enrich уже содержит средний рейтинг дуэта, рассчитанный в engine.ts.
  const rankGuard: TennisRankGuard | null = ((): TennisRankGuard | null => {
    if (ev.cat !== "tennis" || ev.state !== "pre" || ev.ts <= now) return null;
    const ranks = e.tennisRanks;
    if (ranks?.hRank == null || ranks.aRank == null) return null;
    const rankGap = Math.abs(ranks.hRank - ranks.aRank);
    if (rankGap <= 200) return null;
    const homeIsFavorite = ranks.hRank < ranks.aRank;
    const underdog: TennisSide = homeIsFavorite ? "a" : "h";
    const underdogStreak = currentWinStreak(underdog === "h" ? homeG : awayG);
    // Аутсайдер с разрывом больше 200 позиций требует хотя бы четырёх побед
    // подряд. Без такой формы его исходы не должны попадать ни в один прогноз.
    if (underdogStreak >= 4) return null;
    return { favorite: homeIsFavorite ? "h" : "a", underdog, rankGap, underdogStreak };
  })();
  const h2h = h2hGames.slice(0, 20);
  // Теннис: статистика (форма + рейтинги) не должна быть декорацией — минимум
  // 12% веса, иначе прогноз повторяет только котировку (рейтинг 413 против 1079
  // давал 64%, а модель печатала 74% из рынка).
  const catStatW = Math.max(lw.statWeightByCat[ev.cat] ?? st.statWeight, ev.cat === "tennis" ? 0.12 : 0);
  const sampleScale = m ? clamp(m.n / 6, 0.35, 1) : 0;
  // Котировку с маржой немного урезаем: +10 п.п. веса статистике, чтобы форма
  // последних игр, H2H и место в таблице не тонули в чистой линии рынка.
  const ws = m ? clamp(catStatW * sampleScale + 0.1, 0, 0.6) : 0;
  // Независимая от котировки база: не меньше трёх игр у более слабой стороны,
  // либо Elo-рейтинг, либо оба теннисных рейтинга. Без неё оценка — это почти
  // чистая котировка букмекера, и такие события прогнозом не берём.
  const hasData = Boolean(m && ((m.n ?? 0) >= 3 || e.rating || (e.tennisRanks?.hRank && e.tennisRanks?.aRank)));

  const restInfo = computeRest(ev.ts, homeG, awayG, lw.restWeight, ev.home, ev.away);
  let shift = restInfo.shiftPp / 100;
  if (h2h.length >= 3) shift += h2hShiftPp(h2h) / 100;
  // Сила по сезону: доля побед, место в таблице и живая серия. Лидер конференции
  // с серией побед не должен уступать фаворита середняку только из-за 10 игр.
  const stg = e.standing;
  let standingShift = 0;
  if (stg && stg.hPos != null && stg.aPos != null) {
    // Очки за игру честнее доли побед: ничьи и овертаймы её искажают.
    const seasonDiff = stg.hPpg != null && stg.aPpg != null
      ? clamp(stg.hPpg - stg.aPpg, -1.2, 1.2) * 0.035
      : clamp(stg.hWinPct - stg.aWinPct, -0.12, 0.12) * 0.5;
    standingShift = seasonDiff
      + clamp(stg.aPos - stg.hPos, -12, 12) * 0.0035
      + clamp(stg.hStreak - stg.aStreak, -3, 3) * 0.012;
    shift += clamp(standingShift, -0.09, 0.09);
  }
  // Форма последних игр — отдельный сдвиг поверх шайб/голов в стат-модели:
  // серия побед и поражений сама по себе сигнал, а не только средний тотал.
  let formShiftPp = 0;
  const formN = Math.min(homeG.length, awayG.length);
  if (formN >= 3) {
    const formDiff = winRate(homeG.slice(0, 10)) - winRate(awayG.slice(0, 10));
    formShiftPp = clamp(formDiff, -0.4, 0.4) * 15 * clamp(formN / 6, 0.35, 1);
    shift += formShiftPp / 100;
  }
  // В баскетболе вклад каждого игрока посчитан отдельно и уже внутри статистической модели (см. impact.ts)
  const imp = ev.cat === "basketball" ? (e.impact ?? null) : null;
  const inj = e.injuries && !imp ? [e.injuries.home ?? [], e.injuries.away ?? []].map((x) => x.filter((i) => !i.unsure).length) : [0, 0];
  shift += clamp((inj[1] - inj[0]) * CONFIG.injuryStep, -0.04, 0.04);
  const uncertain = Boolean(imp?.uncertain);
  // Свежая потеря, которую линия букмекера ещё не отразила: линию сдвигаем сами
  const late = (imp?.late ?? 0) / 100;
  const net = imp ? imp.home.pp - imp.away.pp : 0;
  const lateTotal =
    imp && late && Math.abs(net) > 1 && m?.sigmaTotal
      ? clamp(((imp.home.off + imp.home.def + imp.away.off + imp.away.def) * clamp((late * 100) / net, 0, 1)) / m.sigmaTotal, -0.7, 0.7) * 0.39
      : 0;

  let cands: Pick[] = [];
  const plattParams = st.platt[`${ev.cat}:${ev.kind}`] ?? st.platt[ev.cat];
  const guard = lw.sosGuard ?? 0.13;

  const add = (
    market: Market,
    sel: string,
    label: string,
    line: number | null,
    noVigP: number | null,
    pS: number | null,
    dir: number,
    odds: number | null,
    openOdds: number | null | undefined,
    book: string | null,
    ok: (h: number, a: number) => boolean,
    unit: LineUnit | null = null,
  ) => {
    if (noVigP == null && pS == null) return;
    // Исход, который выполняется всегда (ТБ 2.5 карт в серии до трёх побед), прогнозом не является
    if (pS != null && (pS >= 0.999 || pS <= 0.001) && !m?.mean) return;
    // Асимметрия: когда статистика оптимистичнее рынка (pS > noVigP), отход от
    // линии ограничиваем жёстче — именно такие расхождения чаще всего дают
    // промах «статистика завысила шанс». Когда статистика осторожнее рынка,
    // полный допуск guard оставляем.
    const weakTotal = market === "total" && weakMatchup.active && unit !== "games";
    const guardedStat =
      weakTotal && pS != null
        ? pS
        : noVigP != null && pS != null
          ? noVigP + clamp(pS - noVigP, -guard, pS > noVigP ? guard * 0.7 : guard)
          : pS;
    // Тоталы по сетам/играм (теннис, волейбол, киберспорт): вероятность третьего
    // сета рынок систематически занижает, а стат-модель считает её по форме и
    // рейтингу напрямую. Поэтому здесь вес статистики минимум 35%, а не 5–12%:
    // иначе «ТМ 2.5 сетов 78%» при реальной оценке ~65% повторяет только котировку.
    const wsEff = weakTotal
      ? Math.max(ws, 0.65)
      : market === "total" && (unit === "sets" || unit === "games")
        ? Math.max(ws, 0.35)
        : ws;
    const rawBlend =
      noVigP == null
        ? 0.5 + (guardedStat! - 0.5) * 0.88
        : guardedStat == null
          ? noVigP
          : (1 - wsEff) * noVigP + wsEff * guardedStat;
    const news = noVigP == null ? 0 : market === "total" ? (sel === "over" ? lateTotal : -lateTotal) : dir * late;
    const known = clamp(rawBlend + dir * shift * (noVigP == null ? 1 : 0.78) + news, 0.03, 0.96);
    // Массовые потери: кто выйдет и сколько сыграет, неизвестно, поэтому стягиваем оценку к середине
    const shifted = uncertain ? 0.5 + (known - 0.5) * 0.88 : known;
    const p = plattCalibrate(shifted, plattParams);
    const edge = noVigP != null ? Math.round((p - noVigP) * 10000) / 10000 : null;
    const evVal = odds != null ? Math.round((p * odds - 1) * 10000) / 10000 : null;
    const thrMarket = (st.thr[market] ?? CONFIG.thrBase) / 100;

    const hasValidOdds = odds != null && odds >= CONFIG.oddsMin && odds <= CONFIG.oddsMax;
    const marketSupport = noVigP == null || noVigP >= 0.62;
    // Адаптивная надбавка к требуемому edge: если по этому виду ставок модель
    // уже систематически завышала шансы (см. learnFromOutcome), планку поднимаем.
    const bump = Math.max(
      lw.edgeBumpByKey?.[`${ev.cat}:${market}`] ?? 0,
      ev.leagueKey ? (lw.edgeBumpByLeague?.[`${ev.cat}:${ev.leagueKey}`] ?? 0) : 0,
    );
    const valueOk =
      hasValidOdds &&
      marketSupport &&
      // Тотал сетов/игр без стат-оценки — чистая котировка, публиковать нельзя.
      (unit !== "sets" && unit !== "games" || pS != null) &&
      p >= Math.max(CONFIG.pMin, thrMarket) &&
      (uncertain
        ? edge != null && edge >= CONFIG.edgeUncertain + bump && evVal != null && evVal >= CONFIG.evUncertain
        : (edge != null && edge >= CONFIG.edgeMin + bump && evVal != null && evVal >= CONFIG.evMin) ||
          (p >= CONFIG.pStrong && edge != null && edge >= CONFIG.edgeStrong + bump && evVal != null && evVal >= CONFIG.evStrong));
    // Без линии букмекера показываем свою, но её кф (1/p) тоже не может быть ниже 1.2.
    const modelLineOk =
      !uncertain && odds == null && p >= CONFIG.noLineMinP && p <= 1 / CONFIG.oddsMin && ((m?.n ?? 0) >= 3 || Boolean(e.rating) || Boolean(e.tennisRanks?.hRank));

    // Коэффициент ниже 1.2 не показываем нигде в событии: ни букмекерский, ни модельный
    // (fair = 1/p при высокой вероятности уходит в 1.05–1.18, а такие ставки не нужны).
    const shownCoef = odds ?? Math.round((1 / p) * 100) / 100;
    if (shownCoef < CONFIG.oddsMin) return;

    cands.push({
      market,
      sel,
      label,
      line,
      unit,
      p,
      pRaw: Math.round(shifted * 10000) / 10000,
      pStat: pS,
      noVigP,
      pMarket: noVigP,
      odds,
      openOdds: openOdds ?? null,
      book,
      fair: Math.round((1 / p) * 100) / 100,
      edge,
      ev: evVal,
      published: hasData && (valueOk || modelLineOk),
      // Фаворит по модели: перевес ≥ 8 п.п. по победам в основное время —
      // счёт должен это отражать, а не выглядеть как ничья 2:2.
      score: expectedScore(
        ev.cat,
        m,
        ok,
        ev.bo,
        sel !== "2" && sel !== "X2",
        favBlend ??
          (h2h.length >= 3 && Math.abs(h2hRecent(h2h) - 0.5) >= 0.22
          ? h2hRecent(h2h) > 0.5
            ? "h"
            : "a"
          : stg && stg.hPos != null && stg.aPos != null && ((stg.hWinPct - stg.aWinPct >= 0.12 && stg.hPos < stg.aPos) || (stg.aWinPct - stg.hWinPct >= 0.12 && stg.aPos < stg.hPos))
            ? stg.hWinPct > stg.aWinPct
              ? "h"
              : "a"
          : m && Math.abs(m.h - m.a) >= 0.08
            ? m.h > m.a
              ? "h"
              : "a"
            : null),
      ),
      restShiftPp: restInfo.shiftPp,
      factors: [],
      why: "",
    });
  };

  const draws = ev.cat === "football";
  const three = (o?.books ?? []).filter((b) => b.d);
  const two = ev.cat === "hockey" ? (o?.ot ?? []) : (o?.books ?? []).filter((b) => !b.d);
  const p3 = three.length ? [0, 1, 2].map((i) => avg(three.slice(0, 2).map((b) => noVig(b.h, b.d!, b.a)[i]))) : null;
  const pOt = m ? m.h + m.d / 2 : null;
  // Фаворит по смешанной аналитике (линия без маржи + стат-модель), а не по
  // одной стат-матрице: счёт не должен показывать победу нефаворита при 90% на П1.
  // При сработавшей рейтинговой защите счёт тоже должен идти за рейтинговым
  // фаворитом, а не показывать победу аутсайдера из-за его текущей формы.
  const favBlend: "h" | "a" | null = rankGuard ? rankGuard.favorite : (() => {
    const p2 = two.length ? avg(two.slice(0, 2).map((b) => noVig(b.h, b.a)[0])) : null;
    const hp = p3 ? (1 - ws) * p3[0] + ws * (m?.h ?? p3[0]) : p2 != null ? (1 - ws) * p2 + ws * (m?.h ?? p2) : m?.h;
    const ap = p3 ? (1 - ws) * p3[2] + ws * (m?.a ?? p3[2]) : p2 != null ? (1 - ws) * (1 - p2) + ws * (m?.a ?? 1 - p2) : m?.a;
    return hp != null && ap != null && Math.abs(hp - ap) >= 0.08 ? (hp > ap ? "h" : "a") : null;
  })();

  // Футбол: отдельная защита от противоречивого 1X хозяев. Используем
  // уже существующие пороги модели: 0.08 для фаворита/формы и 0.22 для H2H,
  // а также существующий минимум 3 матча. Новых числовых порогов нет;
  // вероятности, счёт и остальные рынки этим блоком не изменяются.
  // Для H2H берём общий архив, а не только затухающие последние пять встреч:
  // они могут скрыть доминирование гостя за весь архив.
  const futureFootball = ev.cat === "football" && ev.state === "pre" && ev.ts > now;
  const statFavorite: "h" | "a" | null =
    m && Math.abs(m.h - m.a) >= 0.08 ? (m.h > m.a ? "h" : "a") : null;
  const recentWins = (games: Game[]) => games.slice(0, 5).filter((x) => gameResult(x) === "W").length;
  const formAwayFavorite =
    hasData &&
    homeG.length > 0 &&
    awayG.length > 0 &&
    recentWins(awayG) > recentWins(homeG) &&
    winRate(awayG.slice(0, 5)) - winRate(homeG.slice(0, 5)) >= 0.08;
  const h2hHomeWins = h2h.filter((x) => gameResult(x) === "W").length;
  const h2hDraws = h2h.filter((x) => gameResult(x) === "D").length;
  const h2hAwayWins = h2h.filter((x) => gameResult(x) === "L").length;
  const h2hAwayFavorite =
    h2h.length >= 3 &&
    h2hAwayWins > h2hDraws &&
    (h2hAwayWins - h2hHomeWins) / h2h.length >= 0.22;
  const footballHome1XGuard = futureFootball && statFavorite === "a" && formAwayFavorite && h2hAwayFavorite;

  // Временная защита хоккея: после серии промахов на ТМ не выдаём такие
  // рынки как уверенный главный прогноз. Правило действует только до старта;
  // завершённые матчи и их исторические расчеты не перезаписываются.
  const futureHockey = ev.cat === "hockey" && ev.state === "pre" && ev.ts > now;
  const futureBLeague = isJapaneseBLeague(ev) && ev.state === "pre";
  const hockeyFavorite: "h" | "a" | null = futureHockey ? favBlend : null;
  const hockeySide = (c: Pick): "h" | "a" | null => {
    if (c.market === "ml" || c.market === "hcp") return c.sel === "1" ? "h" : c.sel === "2" ? "a" : null;
    if (c.market === "dc") return c.sel === "1X" ? "h" : c.sel === "X2" ? "a" : null;
    return null;
  };

  // Отдельный display-only список для блока «Оценка рынков». Он не участвует
  // в выборе главного прогноза и не расширяет внутренний пул экспрессов:
  // показываем до четырёх самых вероятных оценок модели, а не только те рынки,
  // которые прошли строгий value-отбор для ставки.
  const displayRecKey = (c: Pick) => `${c.market}:${c.sel}:${c.line ?? "null"}:${c.unit ?? "null"}`;
  const selectDisplayRecommendations = (preferred?: Pick): NonNullable<Pick["recs"]> => {
    // Без независимой формы/рейтинга проценты были бы просто пересказом
    // линииブックマークа, поэтому чисто котировочные события не выдумываем.
    // Небольшая, но реальная форма тоже подходит для display-only оценки;
    // строгий hasData по-прежнему управляет главным прогнозом и банком.
    const hasDisplayData = Boolean(m && ((m.n ?? 0) > 0 || e.rating || (e.tennisRanks?.hRank && e.tennisRanks?.aRank)));
    if (!hasDisplayData && !preferred) return [];
    const recCands =
      futureHockey && hockeyFavorite
        ? cands.filter((c) => hockeySide(c) === hockeyFavorite)
        : footballHome1XGuard
          ? cands.filter((c) => c.market !== "dc" || c.sel !== "1X")
          : cands;
    const all = preferred && !recCands.some((c) => displayRecKey(c) === displayRecKey(preferred))
      ? [preferred, ...recCands]
      : recCands;
    const validForDisplay = (c: Pick) =>
      c === preferred || ((c.odds ?? c.fair) >= CONFIG.oddsMin && (c.odds == null || c.odds <= 2.65));
    const sorted = all.filter(validForDisplay).sort((a, b) => b.p - a.p);
    const chosen: Pick[] = [];
    const chosenKeys = new Set<string>();
    const add = (c: Pick, respectDiversity: boolean) => {
      const key = displayRecKey(c);
      if (chosenKeys.has(key)) return;
      if (respectDiversity && chosen.filter((x) => x.market === c.market && x.sel === c.sel).length >= 2) return;
      chosen.push(c);
      chosenKeys.add(key);
    };
    // Сначала сохраняем разнообразие рынков. Если из-за него осталось меньше
    // трёх оценок, добираем следующие по шансу варианты той же линии.
    for (const c of sorted) {
      if (chosen.length >= 4) break;
      add(c, true);
    }
    if (chosen.length < 4) {
      for (const c of sorted) {
        if (chosen.length >= 4) break;
        add(c, false);
      }
    }
    return chosen
      .sort((a, b) => b.p - a.p)
      .map((c) => ({
        market: c.market,
        sel: c.sel,
        label: c.label,
        line: c.line,
        unit: c.unit ?? null,
        p: c.p,
        pRaw: c.pRaw,
        pStat: c.pStat,
        noVigP: c.noVigP,
        odds: c.odds,
        fair: c.fair,
        book: c.book,
        edge: c.edge,
        ev: c.ev,
        safe: c.published,
      }));
  };

  const bestQuote = <T extends { book: string }>(all: T[], getV: (x: T) => number, getOpen?: (x: T) => number | null | undefined) => {
    if (!all.length) return { odds: null, open: null, book: null };
    // Контора, у которой коэффициент намного выше остальных, просто не обновила линию: выгоды там нет
    const mid = all.map(getV).sort((a, b) => a - b)[Math.floor((all.length - 1) / 2)];
    const arr = all.filter((x) => getV(x) <= mid * CONFIG.quoteSpread);
    // Если все котировки ниже минимума, оставляем их для add(): там
    // shownCoef отсечёт кандидат. Не подменяем реальную линию собственной,
    // потому что это могло бы создать прогноз без доступной ставки.
    const inRange = arr.filter((x) => getV(x) >= CONFIG.oddsMin);
    const chosen = (inRange.length ? inRange : arr).reduce((a, b) => (getV(b) > getV(a) ? b : a));
    return { odds: getV(chosen), open: getOpen ? (getOpen(chosen) ?? null) : null, book: chosen.book };
  };

  if (draws) {
    if (p3 || !o) {
      const q1 = bestQuote(three, (b) => b.h, (b) => b.openH);
      const q2 = bestQuote(three, (b) => b.a, (b) => b.openA);
      add("ml", "1", `П1 · ${ev.home}`, null, p3?.[0] ?? null, m?.h ?? null, 1, q1.odds, q1.open, q1.book, (h, a) => h > a);
      add("ml", "2", `П2 · ${ev.away}`, null, p3?.[2] ?? null, m?.a ?? null, -1, q2.odds, q2.open, q2.book, (h, a) => h < a);
    }
  } else {
    const p2 = two.length ? avg(two.slice(0, 2).map((b) => noVig(b.h, b.a)[0])) : null;
    const der = p2 ?? (p3 ? p3[0] + p3[1] / 2 : null);
    const ot = ev.cat === "hockey" ? " (с ОТ)" : "";
    const q1 = bestQuote(two, (b) => b.h, (b) => b.openH);
    const q2 = bestQuote(two, (b) => b.a, (b) => b.openA);
    add("ml", "1", `П1${ot} · ${ev.home}`, null, der, pOt, 1, q1.odds, q1.open, q1.book, (h, a) => h > a);
    add("ml", "2", `П2${ot} · ${ev.away}`, null, der == null ? null : 1 - der, pOt == null ? null : 1 - pOt, -1, q2.odds, q2.open, q2.book, (h, a) => h < a);
  }

  if (p3 && (o?.dc?.length ?? 0) > 0) {
    const validDc = (o?.dc ?? []).filter((d) => Math.abs(1 / d.hx - (p3[0] + p3[1])) < 0.15 && Math.abs(1 / d.xa - (p3[1] + p3[2])) < 0.15);
    if (validDc.length) {
      const q1x = bestQuote(validDc, (d) => d.hx);
      const qx2 = bestQuote(validDc, (d) => d.xa);
      add("dc", "1X", `1X · ${ev.home} не проиграет`, null, p3[0] + p3[1], m ? m.h + m.d : null, 1, q1x.odds, null, q1x.book, (h, a) => h >= a);
      add("dc", "X2", `X2 · ${ev.away} не проиграет`, null, p3[1] + p3[2], m ? m.a + m.d : null, -1, qx2.odds, null, qx2.book, (h, a) => h <= a);
    }
  } else if (!o && (draws || ev.cat === "hockey") && m) {
    add("dc", "1X", `1X · ${ev.home} не проиграет`, null, null, m.h + m.d, 1, null, null, null, (h, a) => h >= a);
    add("dc", "X2", `X2 · ${ev.away} не проиграет`, null, null, m.a + m.d, -1, null, null, null, (h, a) => h <= a);
  }

  if (ev.cat === "football") {
    const bttsBooks = o?.btts ?? [];
    if (bttsBooks.length) {
      const nvYes = avg(bttsBooks.slice(0, 2).map((b) => noVig(b.yes, b.no)[0]));
      const qY = bestQuote(bttsBooks, (b) => b.yes, (b) => b.openYes);
      const qN = bestQuote(bttsBooks, (b) => b.no, (b) => b.openNo);
      add("btts", "yes", "Обе забьют — да", null, nvYes, m?.bttsYes ?? null, 0, qY.odds, qY.open, qY.book, (h, a) => h >= 1 && a >= 1);
      add("btts", "no", "Обе забьют — нет", null, 1 - nvYes, m?.bttsYes != null ? 1 - m.bttsYes : null, 0, qN.odds, qN.open, qN.book, (h, a) => h === 0 || a === 0);
    } else if (!o && m?.bttsYes != null) {
      add("btts", "yes", "Обе забьют — да", null, null, m.bttsYes, 0, null, null, null, (h, a) => h >= 1 && a >= 1);
      add("btts", "no", "Обе забьют — нет", null, null, 1 - m.bttsYes, 0, null, null, null, (h, a) => h === 0 || a === 0);
    }
  }

  // В старых сохранённых линиях единица не записана, там её приходится угадывать по величине
  const unitOf = (market: Market, t: { line: number; unit?: LineUnit | null }) =>
    t.unit ?? (isGamesLine(ev.cat, ev.bo, market, t.line) ? "games" : ev.cat === "tennis" || ev.cat === "volleyball" ? "sets" : null);
  const byLine = <T extends { line: number; unit?: LineUnit | null }>(market: Market, list: T[]) => {
    const out = new Map<string, { line: number; unit: LineUnit | null; arr: T[] }>();
    for (const t of list) {
      const unit = unitOf(market, t);
      const g = out.get(`${unit}:${t.line}`) ?? { line: t.line, unit, arr: [] };
      g.arr.push(t);
      out.set(`${unit}:${t.line}`, g);
    }
    return out.values();
  };
  const unitName = (u: LineUnit | null, event?: EvFull) =>
    u === "games" ? " геймов" : u === "sets" ? (event?.kind === "esport" ? " карт" : " сетов") : event?.kind === "esport" ? " карт" : "";

  for (const { line, unit, arr } of byLine("total", o?.totals ?? [])) {
    const pO = avg(arr.slice(0, 2).map((t) => noVig(t.over, t.under)[0]));
    const s = unit !== "games" ? totalStat(line, unit) : null;
    const qO = bestQuote(arr, (t) => t.over, (t) => t.openOver);
    const qU = bestQuote(arr, (t) => t.under, (t) => t.openUnder);
    add("total", "over", `ТБ ${line}${unitName(unit, ev)}`, line, pO, s, 0, qO.odds, qO.open, qO.book, (h, a) => h + a > line, unit);
    add("total", "under", `ТМ ${line}${unitName(unit, ev)}`, line, 1 - pO, s == null ? null : 1 - s, 0, qU.odds, qU.open, qU.book, (h, a) => h + a < line, unit);
  }

  for (const { line, unit, arr } of byLine("hcp", o?.hcps ?? [])) {
    const pH = avg(arr.slice(0, 2).map((t) => noVig(t.h, t.a)[0]));
    const s = m && unit !== "games" ? m.cover(line) : null;
    const qH = bestQuote(arr, (t) => t.h, (t) => t.openH);
    const qA = bestQuote(arr, (t) => t.a, (t) => t.openA);
    add("hcp", "1", `Фора ${ev.home} (${sgn(line)}${unitName(unit, ev)})`, line, pH, s, 1, qH.odds, qH.open, qH.book, (h, a) => h + line > a, unit);
    add("hcp", "2", `Фора ${ev.away} (${sgn(-line)}${unitName(unit, ev)})`, -line, 1 - pH, s == null ? null : 1 - s, -1, qA.odds, qA.open, qA.book, (h, a) => a - line > h, unit);
  }

  if (!o && m) {
    const lines =
      ev.cat === "football"
        ? [1.5, 2.5, 3.5]
        : ev.cat === "hockey"
          ? [4.5, 5.5, 6.5]
          : ev.cat === "basketball" && m.pace
            ? [Math.floor(m.pace - 6) + 0.5, Math.floor(m.pace + 6) + 0.5]
            : ev.cat === "volleyball"
              ? [3.5, 4.5]
              : ev.kind === "esport" && ev.bo === 5
                ? [3.5, 4.5]
                : [2.5];
    const unit = ev.kind === "esport" ? " карт" : ev.cat === "volleyball" || ev.cat === "tennis" ? " сетов" : "";
    for (const l of lines) {
      const totalP = totalStat(l, null);
      if (totalP == null) continue;
      add("total", "over", `ТБ ${l}${unit}`, l, null, totalP, 0, null, null, null, (h, a) => h + a > l);
      add("total", "under", `ТМ ${l}${unit}`, l, null, 1 - totalP, 0, null, null, null, (h, a) => h + a < l);
    }
    if (ev.cat === "basketball" && m.mean) {
      const diff = Math.round(m.mean[0] - m.mean[1]);
      for (const l of [-(diff - 5.5), -(diff + 5.5), 7.5, -7.5]) {
        const hl = Math.floor(l) + 0.5;
        add("hcp", "1", `Фора ${ev.home} (${sgn(hl)})`, hl, null, m.cover(hl), 1, null, null, null, (h, a) => h + hl > a);
        add("hcp", "2", `Фора ${ev.away} (${sgn(-hl)})`, -hl, null, 1 - m.cover(hl), -1, null, null, null, (h, a) => a - hl > h);
      }
    } else {
      add("hcp", "1", `Фора ${ev.home} (+1.5)`, 1.5, null, m.cover(1.5), 1, null, null, null, (h, a) => h + 1.5 > a);
      add("hcp", "2", `Фора ${ev.away} (+1.5)`, 1.5, null, 1 - m.cover(-1.5), -1, null, null, null, (h, a) => a + 1.5 > h);
    }
  }

  // Weak-vs-weak meetings do not get a handicap without a clear table/H2H
  // (or other explicit) advantage. Totals remain available and are calculated
  // above from recent scoring and H2H, including for fallback/recs/expresses.
  if (weakMatchup.active) cands = cands.filter((c) => c.market !== "hcp");

  // Временный хоккейный режим: ТМ не попадают ни в главный прогноз, ни в
  // fallback/lowConf, ни в рекомендации. Это не меняет ретро-расчёты.
  if (futureHockey) cands = cands.filter((c) => c.market !== "total" || c.sel !== "under");
  // Японская B.League пока даёт слишком много промахов на П1/П2 и тоталах.
  // Для ещё не начавшихся матчей форы получают приоритет, но не являются
  // обязательным рынком: если подходящей форы нет, можно выбрать другой рынок.
  // Завершённые ретро-расчёты и уже зафиксированный банк этим не меняются.
  // Фильтруем кандидатов до всех способов выбора: главный прогноз, fallback,
  // lowConf и блок recs не могут обойти рейтинговое ограничение. Нейтральные
  // тоталы остаются доступными, поскольку они не являются прогнозом на аутсайдера.
  if (rankGuard) cands = cands.filter((c) => tennisPickSide(c.market, c.sel) !== rankGuard.underdog);
  // Даже если главный прогноз не проходит отбор, карточке можно показать
  // честные display-only оценки из уже рассчитанных рынков.
  onDisplayRecommendations?.(selectDisplayRecommendations());
  if (!cands.length) return null;

  // ТМ 2.5 сетов в теннисе (матч закончится в два сета) — слишком рискованно
  // для главного прогноза: на ITF аутсайдер регулярно выигрывает всухую.
  // В «Рекомендациях» рынок остаётся, главным стать не может.
  // Фора +1.5 сетов для слабой стороны — то же: если по статистике соперник
  // выигрывает ≥65%, «+1.5» аутсайдера — ставка против счёта 2:0, а смесь с
  // рынком (no-vig ~75% на кэф 1.32) маскирует это. Главный прогноз должен
  // идти за фаворитом модели, а не против него.
  // Глубокая фора аутсайдера по геймам — та же ловушка, только тоньше: среди
  // линий всегда найдётся «+7.5» с вероятностью ~74% при кф 1.31, и отбор по
  // максимальной вероятности выберет её вместо лидера, даже если лидер оценён
  // в 83% на победу (Беднарж — Милованова, 25.12.2026: рейтинг 748 против 421,
  // форма 1–3 против 4–1, рынок 4.6/1.16 — а главным ушёл «+7.5» аутсайдера).
  // Поэтому при явном лидере по смешанной оценке (линия без маржи + статистика,
  // не одна стат-модель) форы проигравшей стороны главным прогнозом не становятся:
  // выбираем котировку на лидера — его победу, если кф не ниже 1.2, или его фору.
  const mlCandP = (sel: string) => cands.find((c) => c.market === "ml" && c.sel === sel)?.p;
  const [candPh, candPa] = [mlCandP("1"), mlCandP("2")];
  const blendHomeWinP =
    candPh != null && candPa != null && candPh + candPa > 0 ? candPh / (candPh + candPa) : m ? m.h + m.d / 2 : null;
  const clearTennisFav: "1" | "2" | null = rankGuard
    ? rankGuard.favorite === "h"
      ? "1"
      : "2"
    : ev.cat === "tennis" && blendHomeWinP != null && Math.abs(blendHomeWinP - 0.5) >= 0.2
      ? blendHomeWinP > 0.5
        ? "1"
        : "2"
      : null;
  const mainCands = cands.filter((c) => {
    // Футбол: при согласованном гостевом фаворите 1X хозяев не может
    // стать главным прогнозом или fallback. Рекомендации фильтруются
    // отдельно ниже, чтобы защиту не обходила внутренняя сборка экспрессов.
    if (footballHome1XGuard && c.market === "dc" && c.sel === "1X") return false;
    // Коэффициенты ниже 1.2 не берём ни в одном виде спорта — ни букмекерские,
    // ни модельные (fair = 1/p при отсутствии линии).
    if ((c.odds ?? c.fair) < CONFIG.oddsMin) return false;
    if (ev.cat === "tennis" && c.market === "total" && c.sel === "under" && c.line === 2.5) return false;
    if (ev.cat === "tennis" && c.market === "hcp" && c.line === 1.5 && m && Math.abs(m.h - 0.5) >= 0.15) {
      if ((c.sel === "1" && m.h < 0.5) || (c.sel === "2" && m.h > 0.5)) return false;
    }
    // Явный лидер в теннисе (≥70% по смешанной оценке): фора аутсайдера не может
    // быть главным прогнозом — смотрим котировки на лидера (П1/П2 или его фору).
    if (clearTennisFav && c.market === "hcp" && c.sel !== clearTennisFav) return false;
    // Иранская Премьер-лига: на 67-71% проигрывала сериями — берём только ≥83%.
    if (ev.cat === "football" && /иран|iran/i.test(`${ev.country} ${ev.ref?.url ?? ""}`) && c.p < 0.83) return false;
    // Суперлига России (баскетбол): серия поражений на 66–73% — главный прогноз
    // только при ≥83%. Отличаем от Суперлиги Замбии и других по стране/URL.
    if (
      ev.cat === "basketball" &&
      /суперлига|superliga/i.test(ev.league) &&
      /росси|russia/i.test(`${ev.country} ${ev.ref?.url ?? ""}`) &&
      c.p < 0.83
    )
      return false;
    // Ближний Восток (футбол и баскетбол): регион непредсказуемый — главный
    // прогноз только при ≥82%. Иран по футболу уже жёстче (≥83% выше).
    if (
      (ev.cat === "football" || ev.cat === "basketball") &&
      /саудов|saudi|катар|qatar|оаэ|uae|иран|iran|ирак|iraq|иордан|jordan|кувейт|kuwait|бахрейн|bahrain|оман|oman|йемен|yemen|ливан|lebanon|сири|syria|израил|israel|турци|turkey|turkiye|египет|egypt/i.test(
        `${ev.country} ${ev.ref?.url ?? ""}`,
      ) &&
      c.p < 0.82
    )
      return false;
    // Женский баскетбол: форы проигрывают чаще всего — главный прогноз без фор.
    if (
      ev.cat === "basketball" &&
      /женщин|women|\(Ж\)/i.test(`${ev.league} ${ev.home} ${ev.away} ${ev.ref?.url ?? ""}`) &&
      c.market === "hcp"
    )
      return false;
    return true;
  });
  if (!mainCands.length) return null;

  // Главный прогноз — самый уверенный из всех допустимых кандидатов (опубликованных
  // по value И fair с шансом от pFallback), а не «первый по tiers»: опубликованный
  // тотал с меньшим шансом не должен бить более уверенный исход (П1/П2) только из-за
  // published-флага. Edge лишь подкручивает порядок при близких шансах.
  const rankScore = (c: Pick) => c.p + 0.25 * clamp(c.edge ?? -0.05, -0.05, 0.15);
  // Если у рейтингового фаворита есть допустимая котировка, сначала выбираем
  // её, а не нейтральный тотал с формально высокой вероятностью.
  const favoriteFirst = (list: Pick[]) => {
    if (rankGuard) {
      const favorite = list.filter((c) => tennisPickSide(c.market, c.sel) === rankGuard.favorite);
      return favorite.length ? favorite : list;
    }
    // Для хоккея при явном фаворите не подменяем его исход нейтральным
    // тоталом или аутсайдером: если допустимой котировки фаворита нет,
    // безопаснее не показывать главный прогноз вообще.
    if (futureHockey && hockeyFavorite) return list.filter((c) => hockeySide(c) === hockeyFavorite);
    return list;
  };
  const bLeagueHandicapsFirst = (list: Pick[]): Pick[] => {
    if (!futureBLeague) return list;
    const handicaps = list.filter((c) => c.market === "hcp");
    return handicaps.length ? handicaps : list;
  };
  const calculatedWeakTotal = (c: Pick): boolean =>
    weakMatchup.active &&
    c.market === "total" &&
    c.unit !== "games" &&
    c.line != null &&
    c.pStat != null &&
    weakMatchup.probability(c.line) != null;
  const weakTotalFirst = (list: Pick[]): Pick[] =>
    weakMatchup.active
      ? [...list].sort(
          (a, b) => Number(calculatedWeakTotal(b)) - Number(calculatedWeakTotal(a)) || rankScore(b) - rankScore(a),
        )
      : list;
  const pool = bLeagueHandicapsFirst(
    favoriteFirst(
      mainCands.filter(
        (c) => c.published || (hasData && (c.odds == null || c.odds >= CONFIG.oddsMin) && c.p >= CONFIG.pFallback),
      ),
    ),
  );
  // Fallback для слабых данных (товарищеские матчи, ITF/M15, юниоры): независимого
  // сигнала мало (1–2 игры, только рейтинги), но он есть — стат-модель построена
  // не на одной котировке. Показываем самый вероятный исход как display-only
  // (published=false: вне банка, статистики и экспрессов) с пометкой
  // «низкая уверенность». События без m (только котировка) сюда не попадают.
  const fallbackCandidates = !hasData && m
    ? mainCands.filter((c) => c.pStat != null && c.p >= 0.6 && (c.odds == null || c.odds >= CONFIG.oddsMin))
    : [];
  if (weakMatchup.active) {
    // Even with a sufficient form sample, a weak matchup may have no value
    // pick at the bookmaker. Keep a display-only calculated total fallback;
    // it remains outside the bank/statistics because pool is empty.
    for (const candidate of mainCands.filter(
      (c) => c.market === "total" && c.pStat != null && c.p >= 0.6 && (c.odds == null || c.odds >= CONFIG.oddsMin),
    )) {
      if (!fallbackCandidates.includes(candidate)) fallbackCandidates.push(candidate);
    }
  }
  const fallback = bLeagueHandicapsFirst(favoriteFirst(fallbackCandidates));
  // If there is no confident non-total pick, use the calculated total as the
  // fallback instead of reviving a handicap. A confident ML/DC pick keeps its
  // normal priority, as requested. An already published total is also kept:
  // the new rule is a fallback preference, not a rewrite of confident picks.
  const confidentNonTotal = pool.filter((c) => c.published && c.market !== "total");
  const confidentTotal = pool.filter((c) => c.published && c.market === "total");
  const weakCalculatedChoice =
    weakMatchup.active && !confidentNonTotal.length && !confidentTotal.length
      ? Array.from(new Set([...pool, ...fallback]))
          .filter(calculatedWeakTotal)
          .sort((a, b) => rankScore(b) - rankScore(a))
      : [];
  const poolForBest = weakMatchup.active
    ? confidentNonTotal.length
      ? [...confidentNonTotal].sort((a, b) => rankScore(b) - rankScore(a))
      : confidentTotal.length
        ? [...confidentTotal].sort((a, b) => rankScore(b) - rankScore(a))
        : weakTotalFirst(pool)
    : pool;
  const fallbackForBest = weakTotalFirst(fallback);
  // Жёсткий пол 65% для обычных уровней: ни одного кандидата не ниже него —
  // прогноза нет. Fallback допускается от 60% — это только показ, не ставка.
  if (!pool.length && !fallbackForBest.length && !weakCalculatedChoice.length) return null;
  const best = weakCalculatedChoice.length
    ? weakCalculatedChoice[0]
    : pool.length
      ? poolForBest === pool
        ? pool.reduce((a, b) => (rankScore(b) > rankScore(a) ? b : a))
        : poolForBest[0]
      : weakMatchup.active
        ? fallbackForBest[0]
        : fallbackForBest.reduce((a, b) => (b.p > a.p ? b : a));
  if (!pool.length || !pool.includes(best)) best.lowConf = true;

  // Внутренний список рекомендаций для экспрессов. Широкий display-only список
  // для блока «Оценка рынков» строится отдельно выше и не меняет этот пул.
  const recList: NonNullable<Pick["recs"]> = [];
  const usedKeys = new Set<string>();
  const recCands =
    futureHockey && hockeyFavorite
      ? cands.filter((c) => hockeySide(c) === hockeyFavorite)
      : footballHome1XGuard
        ? cands.filter((c) => c.market !== "dc" || c.sel !== "1X")
        : cands;
  const recCandidateKey = (c: Pick) => `${c.market}:${c.sel}:${c.line ?? "null"}:${c.unit ?? "null"}`;
  const recRawProbability = (c: Pick) => c.pRaw ?? c.p;
  const compareRecs = (a: Pick, b: Pick) => {
    if (rankGuard) {
      const aFavorite = tennisPickSide(a.market, a.sel) === rankGuard.favorite ? 1 : 0;
      const bFavorite = tennisPickSide(b.market, b.sel) === rankGuard.favorite ? 1 : 0;
      if (aFavorite !== bFavorite) return bFavorite - aFavorite;
    }
    return b.p - a.p;
  };
  const sortedForRecs = [...recCands]
    .filter((c) => c.p >= CONFIG.pFallback && c.pStat != null && (c.odds ?? c.fair) >= CONFIG.oddsMin && (c.odds == null || c.odds <= 2.65))
    .sort(compareRecs);
  // Express high-confidence uses a deliberately different gate: real odds and
  // raw confidence are enough, while value/statistical display gates do not
  // hide an internal recommendation. Keep the existing event/market guards and
  // the conservative odds ceiling; missing/low odds and uncertain events never
  // enter this pool. The internal list stays capped; the separate display list
  // for the event page is built independently above.
  const highConfidenceForRecs = !uncertain
    ? recCands
        .filter((c) => recRawProbability(c) >= 0.8 && c.odds != null && c.odds >= CONFIG.oddsMin && c.odds <= 2.65)
        .sort((a, b) => recRawProbability(b) - recRawProbability(a))
    : [];
  const highConfidenceKeys = new Set(highConfidenceForRecs.map(recCandidateKey));
  const recPoolByKey = new Map<string, Pick>();
  for (const c of highConfidenceForRecs) {
    const key = recCandidateKey(c);
    if (!recPoolByKey.has(key)) recPoolByKey.set(key, c);
  }
  for (const c of sortedForRecs) {
    const key = recCandidateKey(c);
    if (!highConfidenceKeys.has(key) && !recPoolByKey.has(key)) recPoolByKey.set(key, c);
  }
  for (const c of bLeagueHandicapsFirst([...recPoolByKey.values()])) {
    const highConfidence = highConfidenceKeys.has(recCandidateKey(c));
    // The internal list stays capped, but a later high-confidence internal
    // candidate must not be hidden behind that cap.
    if (!highConfidence && recList.length >= 4) continue;
    const mKey = highConfidence ? recCandidateKey(c) : `${c.market}:${c.sel}`;
    if (usedKeys.has(mKey)) continue;
    if (!highConfidence && [...usedKeys].filter((k) => k.startsWith(`${c.market}:`)).length >= 2) continue;
    usedKeys.add(mKey);
    recList.push({
      market: c.market,
      sel: c.sel,
      label: c.label,
      line: c.line,
      unit: c.unit ?? null,
      p: c.p,
      pRaw: c.pRaw,
      pStat: c.pStat,
      noVigP: c.noVigP,
      odds: c.odds,
      fair: c.fair,
      book: c.book,
      edge: c.edge,
      ev: c.ev,
      safe: c.published,
    });
  }
  best.recs = recList;
  onDisplayRecommendations?.(selectDisplayRecommendations(best));

  const modelTitle = MODEL_BY_CAT[ev.cat];
  best.modelName = modelTitle;
  best.modelVer = CONFIG.modelVersion;
  best.rulesRev = CONFIG.rulesRev;
  best.fixedAt = now;

  const details: FactorItem[] = [
    { name: "Математическое ядро", value: `${modelTitle} (${CONFIG.modelVersion})`, impact: `вес стат-блока ${Math.round(ws * 100)}%` },
  ];

  if (best.book && best.odds) {
    best.factors.push(`${best.book} · кф ${f2(best.odds)}`);
    details.push({
      name: "Линия букмекера (no-vig)",
      value: `${best.book}: кф ${f2(best.odds)} · no-vig ${best.noVigP != null ? `${Math.round(best.noVigP * 100)}%` : "—"}`,
      impact: best.edge != null ? `edge ${best.edge >= 0 ? "+" : ""}${(best.edge * 100).toFixed(1)}%, EV ${best.ev != null && best.ev >= 0 ? "+" : ""}${((best.ev ?? 0) * 100).toFixed(1)}%` : "рыночная база",
    });
  } else {
    best.factors.push("Собственная линия модели");
    details.push({
      name: "Котировка рынка",
      value: "Букмекерская линия не опубликована",
      impact: `модельный кф ${f2(best.fair)}`,
    });
  }

  if (homeG.length && awayG.length) {
    best.factors.push(`Форма ${wl(homeG.slice(0, 5))} / ${wl(awayG.slice(0, 5))}`);
    const [H, A] = [homeG, awayG].map((g) => ({ gf: avg(g.map((x) => x.gf)), ga: avg(g.map((x) => x.ga)) }));
    details.push({
      name: `Форма (${Math.min(10, homeG.length)} / ${Math.min(10, awayG.length)} матчей)`,
      value: `${ev.home}: ${wl(homeG)} (${f1(H.gf)}:${f1(H.ga)}) · ${ev.away}: ${wl(awayG)} (${f1(A.gf)}:${f1(A.ga)})`,
      impact: `${m?.mean ? `ожидание ${f1(m.mean[0])} : ${f1(m.mean[1])}` : `победа П1 ${Math.round((m?.h ?? 0.5) * 100)}%`} · форма ${formShiftPp >= 0 ? "+" : ""}${f1(formShiftPp)} п.п.`,
    });
  }

  if (restInfo.home.days != null && restInfo.away.days != null) {
    best.factors.push(`Отдых ${f1(restInfo.home.days)}д / ${f1(restInfo.away.days)}д`);
    details.push({
      name: "Дни отдыха и свежесть",
      value: `${ev.home}: ${f1(restInfo.home.days)} дн. (${restInfo.home.label}) · ${ev.away}: ${f1(restInfo.away.days)} дн. (${restInfo.away.label})`,
      impact: restInfo.shiftPp === 0 ? "баланс 0,0 п.п." : `${restInfo.shiftPp > 0 ? "+" : ""}${f1(restInfo.shiftPp)} п.п. к хозяевам`,
    });
  }

  if (h2h.length > 0) {
    best.factors.push(`H2H ${h2h.length}/20 (${wl(h2h)})`);
    const h2hTotal = ev.cat === "football" ? h2hAverageTotal(h2h) : null;
    details.push({
      name: "Очные встречи (H2H)",
      value: `${h2h.length} из 20 в архиве · баланс ${wl(h2h)}${h2hTotal != null ? ` · тотал с затуханием ${h2hTotal.toFixed(2)} голов` : ""}`,
      impact:
        h2hTotal != null
          ? `исход: сдвиг ${h2hShiftPp(h2h).toFixed(1)} п.п.; тотал: вероятности ТМ/ТБ смещены к ${h2hTotal.toFixed(2)} (затухание: последние 12 встреч)`
          : h2h.length >= 3
            ? `сдвиг ${h2hShiftPp(h2h).toFixed(1)} п.п. (последние 5 встреч с затуханием + вся выборка)`
            : "мало данных (вес 0)",
    });
  }

  if (weakMatchup.active) {
    const formPart = (name: string, games: Game[]) =>
      games.length
        ? `${name} ${f1(avg(games.slice(0, 10).map((game) => game.gf)))}:${f1(avg(games.slice(0, 10).map((game) => game.ga)))}`
        : `${name} —`;
    const recentH2h = h2hGames.slice(0, 10);
    const h2hPart = recentH2h.length
      ? `${f1(avg(recentH2h.map((game) => game.gf)))}:${f1(avg(recentH2h.map((game) => game.ga)))} (тотал ${weakMatchup.h2hTotal != null ? f2(weakMatchup.h2hTotal) : "—"})`
      : "нет данных";
    best.factors.push("Слабые-vs-слабые: фора отключена");
    details.push({
      name: "Форма и H2H для ТБ/ТМ",
      value: `Последние 10: ${formPart(ev.home, homeG)} / ${formPart(ev.away, awayG)} · H2H забито/пропущено: ${h2hPart} · ожидание тотала: ${weakMatchup.expectedTotal != null ? f2(weakMatchup.expectedTotal) : "—"}`,
      impact:
        best.market === "total" && calculatedWeakTotal(best)
          ? `Выбран ${best.sel === "over" ? "ТБ" : "ТМ"} по расчёту забитых и пропущенных`
          : best.market === "total"
            ? "Выбрана другая линия; расчёт по форме/H2H не применён к этой линии"
            : "Фора исключена без явного преимущества; более уверенный другой рынок сохранён",
    });
  }

  if (stg && stg.hPos != null && stg.aPos != null) {
    best.factors.push(`Таблица #${stg.hPos} / #${stg.aPos}`);
    details.push({
      name: "Турнирная таблица и серия",
      value: `${ev.home}: #${stg.hPos}, ${Math.round(stg.hWinPct * 100)}% побед${stg.hStreak !== 0 ? `, серия ${stg.hStreak > 0 ? `+${stg.hStreak}` : stg.hStreak}` : ""} · ${ev.away}: #${stg.aPos}, ${Math.round(stg.aWinPct * 100)}% побед${stg.aStreak !== 0 ? `, серия ${stg.aStreak > 0 ? `+${stg.aStreak}` : stg.aStreak}` : ""}`,
      impact: standingShift === 0 ? "баланс 0,0 п.п." : `${standingShift >= 0 ? "+" : ""}${f1(standingShift * 100)} п.п. к хозяевам`,
    });
  }

  if (uncertain) best.uncertain = true;
  if (imp && (imp.home.pp || imp.away.pp)) {
    best.factors.push(`Травмы ${f1(imp.home.pp)} / ${f1(imp.away.pp)} п.п.`);
    const total = imp.home.off + imp.home.def + imp.away.off + imp.away.def;
    details.push({
      name: "Травмы по уровню игроков",
      value: `${ev.home}: ${f1(imp.home.pp)} п.п. · ${ev.away}: ${f1(imp.away.pp)} п.п. (${e.injurySource?.name ?? "протоколы"})`,
      impact: `фора ${f1(imp.away.margin - imp.home.margin)} к хозяевам, тотал ${f1(total)}${uncertain ? " · состав неясен, пороги отбора подняты" : ""}`,
    });
  }
  if (inj[0] + inj[1] > 0) {
    best.factors.push(`Потери ${inj[0]} / ${inj[1]}`);
    details.push({
      name: "Травмы и дисквалификации",
      value: `${ev.home}: ${inj[0]} · ${ev.away}: ${inj[1]} (${e.injurySource?.name ?? "Протокол"})`,
      impact: `${((inj[1] - inj[0]) * CONFIG.injuryStep * 100).toFixed(1)} п.п. к хозяевам`,
    });
  }

  if (e.tennisRanks?.hRank || e.tennisRanks?.aRank) {
    const r = e.tennisRanks;
    best.factors.push(`Рейтинг #${r.hRank ?? "—"} / #${r.aRank ?? "—"}`);
    details.push({
      name: "Рейтинг и покрытие",
      value: `#${r.hRank ?? "—"} vs #${r.aRank ?? "—"}${ev.surface ? ` · ${ev.surface}` : ""}`,
      impact: r.source,
    });
  }

  if (rankGuard) {
    const underdogName = rankGuard.underdog === "h" ? ev.home : ev.away;
    best.factors.push(`Рейтинговый разрыв ${rankGuard.rankGap} · серия аутсайдера ${rankGuard.underdogStreak}/4`);
    details.push({
      name: "Защита рейтинга",
      value: `${underdogName}: разрыв ${rankGuard.rankGap}, текущая серия ${rankGuard.underdogStreak} побед`,
      impact: "Прогнозы на аутсайдера исключены из будущих главных прогнозов, fallback и recs",
    });
  }

  const footballHome1XPresent = cands.some((c) => c.market === "dc" && c.sel === "1X");
  if (footballHome1XGuard && footballHome1XPresent) {
    best.factors.push("Футбол · предупреждение: 1X хозяев исключён — гости фаворит по модели, форме и H2H");
    details.push({
      name: "Контроль фаворита, формы и H2H",
      value: `${ev.away} — фаворит статистики; last-five ${wl(homeG.slice(0, 5))} / ${wl(awayG.slice(0, 5))}; H2H ${h2hHomeWins}/${h2hDraws}/${h2hAwayWins}`,
      impact: "1X хозяев исключён из главного прогноза, fallback, рекомендаций и внутренней сборки экспрессов; предупреждение остаётся в факторах",
    });
  }

  if (futureHockey) {
    best.factors.push("Хоккей · временная защита от ТМ");
    details.push({
      name: "Хоккей: осторожный отбор",
      value: hockeyFavorite
        ? `Приоритет фавориту: ${hockeyFavorite === "h" ? ev.home : ev.away}`
        : "Фаворит по смешанной аналитике не определён",
      impact: "ТМ исключены из главного прогноза, fallback и recs до стабилизации аналитики",
    });
  }
  if (futureBLeague) {
    best.factors.push("B.League · временный приоритет фор");
    details.push({
      name: "B.League: осторожный отбор",
      value: best.market === "hcp" ? "Выбрано фору из доступных линий" : "Подходящей форы нет — выбран другой рынок",
      impact: "Форы имеют приоритет, но не запрещают остальные рынки",
    });
  }

  best.factorDetails = details;

  const mlOf = (sel: string) => cands.find((c) => c.market === "ml" && c.sel === sel)?.p;
  const [ph, pa] = [mlOf("1"), mlOf("2")];
  if (ph != null && pa != null) best.winP = { h: ph, d: draws ? Math.max(0.02, 1 - ph - pa) : null, a: pa };
  const pHomeWin = ph != null && pa != null ? ph / (ph + pa) : m ? m.h + m.d * 0.5 : p3 ? p3[0] + p3[1] * 0.5 : 0.5;
  const favName = pHomeWin >= 0.5 ? ev.home : ev.away;
  const favPct = Math.round((ph != null && pa != null ? Math.max(ph, pa) : Math.max(pHomeWin, 1 - pHomeWin)) * 100);
  const withOt = ev.cat === "hockey" ? " с учётом овертайма" : "";
  const scTxt = best.score ? `, ожидаемый счёт ${best.score[0]}:${best.score[1]}` : "";
  const verdictLeader = rankGuard
    ? `${rankGuard.favorite === "h" ? ev.home : ev.away} — лидер по рейтингу`
    : best.published
      ? `${favName} — фаворит модели`
      : `${favName} имеет игровой перевес`;
  const verdictPct = rankGuard ? "" : ` (${favPct}%${withOt})`;
  best.verdict = best.published
    ? `${verdictLeader}${verdictPct}${scTxt}. Главный рынок — «${best.label}» (${Math.round(best.p * 100)}%${best.edge != null ? `, edge +${(best.edge * 100).toFixed(1)}%` : ""}).`
    : `${verdictLeader}${verdictPct}${scTxt}. Лучшая оценка среди рынков — «${best.label}» (${Math.round(best.p * 100)}%).`;

  if (m?.mean) {
    const [H, A] = [homeG, awayG].map((g) => ({ gf: avg(g.map((x) => x.gf)), ga: avg(g.map((x) => x.ga)) }));
    best.why = `${ev.home}: ${f1(H.gf)} забито / ${f1(H.ga)} пропущено, ${ev.away}: ${f1(A.gf)} / ${f1(A.ga)}. Математическое ожидание счёта (${modelTitle}): ${f1(m.mean[0])} : ${f1(m.mean[1])}.`;
  } else if (homeG.length && awayG.length) {
    best.why = `Форма последних матчей: ${ev.home} (${wl(homeG)}) против ${ev.away} (${wl(awayG)}) · ${modelTitle}.`;
  } else {
    best.why = `Оценка построена по рыночной линии без маржи и рейтингам (${modelTitle}).`;
  }

  return best;
}

export function computeLiveProb(ev: EvFull, en: Enrich | null): { h: number; d: number | null; a: number; note: string } | null {
  if (ev.state !== "in" || ev.hs == null || ev.as == null) return null;
  const m = en ? statModel(ev.cat, en, ev.bo, ev.surface) : null;
  const st = ev.status || "";
  let rem = 0.5;
  const minMatch = st.match(/(\d+)/);
  if (ev.cat === "football" && minMatch) rem = clamp((92 - Number(minMatch[1])) / 92, 0.04, 0.96);
  else if (ev.cat === "hockey") rem = st.includes("1-й") ? 0.78 : st.includes("2-й") ? 0.45 : st.includes("3-й") ? 0.18 : 0.1;
  else if (ev.cat === "basketball") rem = st.includes("1-я") ? 0.8 : st.includes("2-я") ? 0.55 : st.includes("3-я") ? 0.32 : 0.14;
  else {
    const doneSets = (ev.hs ?? 0) + (ev.as ?? 0);
    const maxSets = ev.bo ?? (ev.cat === "volleyball" ? 5 : 3);
    rem = clamp((maxSets - doneSets) / maxSets, 0.15, 0.85);
  }

  if (ev.cat === "football" || ev.cat === "hockey") {
    const [lh0, la0] = m?.mean ?? (ev.cat === "football" ? [1.4, 1.2] : [2.9, 2.7]);
    const [ph, pa] = [pois(lh0 * rem, 8), pois(la0 * rem, 8)];
    let h = 0;
    let d = 0;
    let a = 0;
    for (let i = 0; i <= 8; i++)
      for (let j = 0; j <= 8; j++) {
        const p = ph[i] * pa[j];
        const fh = ev.hs + i;
        const fa = ev.as + j;
        if (fh > fa) h += p;
        else if (fh === fa) d += p;
        else a += p;
      }
    return { h, d, a, note: `Live-пересчёт (${ev.status}, счёт ${ev.hs}:${ev.as}, остаток ~${Math.round(rem * 100)}% времени)` };
  }

  if (ev.cat === "basketball") {
    const preMargin = m?.mean ? m.mean[0] - m.mean[1] : 2;
    const expDiff = ev.hs - ev.as + preMargin * rem;
    const remSigma = (m?.sigma ?? 12) * Math.sqrt(rem);
    const h = 1 - cdf(-expDiff / Math.max(2, remSigma));
    return { h, d: null, a: 1 - h, note: `Live-темп (${ev.status}, счёт ${ev.hs}:${ev.as})` };
  }

  const baseH = m?.h ?? 0.5;
  const lead = ev.hs - ev.as;
  const h = clamp(baseH + lead * 0.24, 0.03, 0.97);
  return { h, d: null, a: 1 - h, note: `Live по сетам/картам (${ev.hs}:${ev.as})` };
}

/** Теннисная линия на геймы, а не на сеты: в Bo3 разница в сетах не больше 2, сумма не больше 3 (в Bo5 — 3 и 5). */
export function isGamesLine(cat: Cat, bo: number | null | undefined, market: Market, line: number | null): boolean {
  if (cat !== "tennis" || line == null) return false;
  const best = bo ?? 3;
  if (market === "total") return line > best;
  return market === "hcp" && Math.abs(line) > Math.ceil(best / 2);
}

/** Счёт матча по геймам. Супер-тай-брейк вместо решающего сета считается одним геймом. */
function gamesScore(ev: EvFull): [number, number] | null {
  if (!ev.periods?.length || /отказ/i.test(ev.status ?? "")) return null;
  return ev.periods.reduce<[number, number]>(([h, a], [x, y]) => (Math.max(x, y) >= 10 ? [h + +(x > y), a + +(y > x)] : [h + x, a + y]), [0, 0]);
}

/** Отказ, неявка или техническое поражение: матч не доигран, ставка возвращается. */
export const notPlayed = (ev: EvFull) => ev.state === "post" && /^(Отказ|Неявка|Тех)/.test(ev.status ?? "");

export function settle(ev: EvFull, p: Pick | { market: Market; sel: string; line: number | null; unit?: LineUnit | null }): PickStatus {
  if (ev.hs == null || ev.as == null || notPlayed(ev)) return "void";
  const final = ev.cat === "hockey" && p.market === "ml";
  const byGames = p.unit ? p.unit === "games" : isGamesLine(ev.cat, ev.bo, p.market, p.line);
  const score = byGames ? gamesScore(ev) : final ? [ev.hs, ev.as] : (ev.reg ?? [ev.hs, ev.as]);
  if (!score) return "void";
  const [h, a] = score;
  const yes = (v: boolean): PickStatus => (v ? "won" : "lost");
  if (p.market === "ml") return yes(p.sel === "1" ? h > a : a > h);
  if (p.market === "dc") return yes(p.sel === "1X" ? h >= a : a >= h);
  if (p.market === "btts") return yes(p.sel === "yes" ? h >= 1 && a >= 1 : h === 0 || a === 0);
  if (p.market === "total") return yes(p.sel === "over" ? h + a > p.line! : h + a < p.line!);
  if (p.market === "hcp" && p.line != null) {
    const margin = p.sel === "1" ? h + p.line - a : a + p.line - h;
    // В баскетболе целая азиатская фора при точном попадании — возврат,
    // а не проигрыш обеих сторон. Для остальных видов сохраняем прежнюю
    // логику settlement, чтобы не менять историю других лиг.
    if (ev.cat === "basketball" && margin === 0 && Number.isInteger(p.line)) return "void";
    return yes(margin > 0);
  }
  return "void";
}

export interface Change {
  component: string;
  from: number;
  to: number;
  reason: string;
}

/** Что именно меняет этот результат в модели: те же условия и шаги, что в learnFromOutcome. */
function lessonOf(cat: Cat, p: Pick, rest: RestComparison | null | undefined, retro: boolean): string {
  const name = CAT_RU[cat].toLowerCase();
  const out: string[] = [];
  if (p.market === "total" && p.line != null && !p.unit) out.push(`ожидаемый тотал (${name}) сдвинут ${p.sel === "over" ? "вниз" : "вверх"} на ${(0.4 * p.p).toFixed(1).replace(".", ",")}%`);
  if (tiredBacked(p, rest)) out.push("вес короткого отдыха увеличен");
  if (p.pStat != null && p.noVigP != null && Math.abs(p.pStat - p.noVigP) >= 0.005)
    out.push(p.pStat > p.noVigP ? `вес статистики против линии (${name}) уменьшен` : `вес статистики против линии (${name}) увеличен: она была осторожнее букмекера`);
  const text = out.length ? out.join("; ") : "веса не менялись, у этого рынка нет линии букмекера для сравнения";
  return `${text[0].toUpperCase()}${text.slice(1)}. Промах учтён в отборе экспрессов по виду «${CAT_RU[cat]} · ${MARKET_NAME[p.market]}».`;
}

const pickSide = (p: Pick) => (p.sel === "1" || p.sel === "1X" ? "home" : p.sel === "2" || p.sel === "X2" ? "away" : null);

/** Ставка на команду с коротким отдыхом против свежего соперника. */
function tiredBacked(p: Pick, rest?: RestComparison | null): { backed: number; opp: number } | null {
  const side = pickSide(p);
  if (!side || rest?.home.days == null || rest.away.days == null) return null;
  const [backed, opp] = side === "home" ? [rest.home.days, rest.away.days] : [rest.away.days, rest.home.days];
  return backed <= 2.1 && opp - backed >= 1.4 ? { backed, opp } : null;
}

export function classifyMiss(
  cat: Cat,
  statusStr: string,
  hs: number,
  as: number,
  p: Pick,
  rest?: RestComparison | null,
  retro = false,
): { tag: MissTag; tagLabel: string; why: string; lesson: string } {
  const lesson = lessonOf(cat, p, rest, retro);
  const score = `${hs}:${as}`;
  const side = pickSide(p);
  const drift = p.openOdds && p.odds ? p.odds / p.openOdds - 1 : 0;

  const tired = tiredBacked(p, rest);
  if (tired)
    return {
      tag: "fatigue_factor",
      tagLabel: "короткий отдых",
      why: `Выбранная сторона отдыхала ${f1(tired.backed)} дн. против ${f1(tired.opp)} дн. у соперника и уступила: ${score}.`,
      lesson,
    };

  // Перебитый тотал на больше при коротком отдыхе одной из команд: темп
  // обычно ниже расчётного, поэтому причину помечаем усталостью, а не ошибкой тотала.
  if (p.market === "total" && p.line != null && !p.unit && p.sel === "over" && rest?.home.days != null && rest?.away.days != null) {
    const tiredDays = Math.min(rest.home.days, rest.away.days);
    const freshDays = Math.max(rest.home.days, rest.away.days);
    if (tiredDays <= 2.1 && freshDays - tiredDays >= 1.4)
      return {
        tag: "fatigue_factor",
        tagLabel: "короткий отдых",
        why: `Тотал на больше не зашёл (${score}): одна из команд отдыхала всего ${f1(tiredDays)} дн. против ${f1(freshDays)} дн. у соперника, темп оказался ниже ожидаемого.`,
        lesson,
      };
  }

  if (p.market === "ml" && /ОТ|Буллиты|Пенальти/i.test(statusStr))
    return { tag: "external_shock", tagLabel: "решила концовка", why: `Основное время закончилось вничью, исход решился позже (${statusStr}, ${score}).`, lesson };

  if (p.market === "total" && p.line != null && !p.unit) {
    const sum = hs + as;
    const off = Math.abs(sum - p.line);
    const near = off <= (cat === "basketball" ? 5 : 1);
    return {
      tag: near ? "variance" : "model_error",
      tagLabel: near ? "не хватило немного" : "ошибка в тотале",
      why: `Вышло ${sum} (${score}) при линии ${p.line}: ${p.sel === "over" ? "меньше" : "больше"} на ${String(off).replace(".", ",")}.${p.score ? ` Модель ждала около ${p.score[0] + p.score[1]}.` : ""}`,
      lesson,
    };
  }

  if (p.market === "hcp" && p.line != null && !p.unit && side) {
    const diff = side === "home" ? hs - as : as - hs;
    const short = -(diff + p.line);
    const near = short <= (cat === "basketball" ? 4 : 0.5);
    return {
      tag: near ? "variance" : "model_error",
      tagLabel: near ? "не хватило немного" : "ошибка в силе команд",
      why: `Счёт ${score}, фора ${sgn(p.line)}: не хватило ${String(short).replace(".", ",")}.${near ? "" : " Разница в силе оценена неверно."}`,
      lesson,
    };
  }

  if (p.pStat != null && p.noVigP != null && p.pStat - p.noVigP > 0.06)
    return {
      tag: "model_error",
      tagLabel: "статистика завысила шанс",
      why: `Статистика давала ${Math.round(p.pStat * 100)}%, линия букмекера ${Math.round(p.noVigP * 100)}%. Линия оказалась ближе, счёт ${score}.`,
      lesson,
    };

  if (drift > 0.05)
    return {
      tag: "external_shock",
      tagLabel: "линия шла против",
      why: `К моменту прогноза коэффициент вырос с ${f2(p.openOdds!)} до ${f2(p.odds!)}: рынок верил в этот исход всё меньше. Счёт ${score}.`,
      lesson,
    };

  return {
    tag: "variance",
    tagLabel: "сыграл меньший шанс",
    why:
      p.market === "btts"
        ? `Счёт ${score}: ${p.sel === "yes" ? "забила только одна команда или никто" : "забили обе команды"}. Шанс такого исхода был ${Math.round((1 - p.p) * 100)}%.`
        : `Счёт ${score}. Прогноз давал ${Math.round(p.p * 100)}%, в ${Math.round((1 - p.p) * 100)}% случаев он и не должен заходить.`,
    lesson,
  };
}

/**
 * Самообучение модели на каждом рассчитанном событии:
 * корректирует вес формы по виду спорта, множитель результативности λ, вес отдыха B2B и домашний фактор.
 */
export function learnFromOutcome(
  st: ModelState,
  cat: Cat,
  p: Pick,
  hs: number,
  as: number,
  won: boolean,
  rest?: RestComparison | null,
  leagueKey?: string,
  leagueLabel?: string,
): Change[] {
  const out: Change[] = [];
  st.learned ??= freshLearned();
  const lw = st.learned;
  lw.trainedCount = (lw.trainedCount ?? 0) + 1;

  st.recent[p.market] = [...(st.recent[p.market] ?? []), won ? 1 : 0].slice(-12);
  st.streak = won ? 0 : st.streak + 1;

  // Шаг каждого веса пропорционален ошибке прогноза (исход − вероятность). Выигрыш на 75% двигает вес втрое слабее
  // проигрыша, поэтому в среднем верный прогноз веса не меняет и смещение не накапливается.
  const err = (won ? 1 : 0) - p.p;

  // 1. Множитель результативности (goalScaleByCat) на тоталах; геймы и сеты к нему не относятся
  if (p.market === "total" && p.line != null && !p.unit) {
    const old = lw.goalScaleByCat[cat] ?? 1;
    const next = clamp(round4(old + 0.004 * err * (p.sel === "over" ? 1 : -1)), 0.91, 1.09);
    lw.goalScaleByCat[cat] = next;
    if (Math.round(old * 100) !== Math.round(next * 100)) {
      out.push({
        component: `Ожидаемый тотал (${CAT_RU[cat].toLowerCase()}), %`,
        from: Math.round(old * 100),
        to: Math.round(next * 100),
        reason: `итог ${hs}:${as} при линии ${p.sel === "over" ? "ТБ" : "ТМ"} ${p.line}`,
      });
    }
  }

  // 2. Вес отдыха: учится на матчах, где ставили на уставшую команду против свежей
  const tired = tiredBacked(p, rest);
  if (tired) {
    const old = lw.restWeight;
    lw.restWeight = clamp(round4(old - 0.003 * err), 0.01, 0.036);
    if (Math.round(old * 1000) !== Math.round(lw.restWeight * 1000)) {
      out.push({
        component: "Вес отдыха команд, п.п.",
        from: Math.round(old * 1000) / 10,
        to: Math.round(lw.restWeight * 1000) / 10,
        reason: `короткий отдых (${f1(tired.backed)} дн. против ${f1(tired.opp)} дн.), ставка ${won ? "зашла" : "не зашла"}`,
      });
    }
  }

  // 3. Баланс «статистика или линия» по виду спорта: градиентный шаг по log-loss
  if (p.pStat != null && p.noVigP != null) {
    const old = lw.statWeightByCat[cat] ?? CONFIG.statWeight;
    const gap = clamp(p.pStat - p.noVigP, -lw.sosGuard, lw.sosGuard);
    const next = clamp(round4(old + (0.01 * err * gap) / (p.p * (1 - p.p))), CONFIG.statWeightMin, CONFIG.statWeightMax);
    lw.statWeightByCat[cat] = next;
    st.statWeight = avg(Object.values(lw.statWeightByCat));
    if (Math.round(old * 100) !== Math.round(next * 100)) {
      out.push({
        component: `Вес статистики (${CAT_RU[cat].toLowerCase()}), %`,
        from: Math.round(old * 100),
        to: Math.round(next * 100),
        reason: next < old ? "линия букмекера оказалась точнее статистики" : "статистика оказалась точнее линии букмекера",
      });
    }
  }

  // 4. Защитный отбор по виду ставок: если за последние 10 исходов модель
  // систематически обещала больше, чем заходило (actual < promised − 10 п.п.),
  // требуемый edge по этому виду ставок поднимаем на 1 п.п. (до +6 п.п.).
  // Когда заходы вернулись к обещанному — планку плавно опускаем обратно.
  st.keyRecent ??= {};
  lw.edgeBumpByKey ??= {};
  const key = `${cat}:${p.market}`;
  const hist = [...(st.keyRecent[key] ?? []), { p: p.p, won }].slice(-10);
  st.keyRecent[key] = hist;
  if (hist.length >= 5) {
    const promised = avg(hist.map((h) => h.p));
    const actual = hist.filter((h) => h.won).length / hist.length;
    const cur = lw.edgeBumpByKey[key] ?? 0;
    let next = cur;
    if (actual < promised - 0.1) next = Math.min(0.06, round4(cur + 0.01));
    else if (actual >= promised - 0.03 && cur > 0) next = Math.max(0, round4(cur - 0.01));
    if (next !== cur) {
      lw.edgeBumpByKey[key] = next;
      out.push({
        component: `Требуемый edge: ${CAT_RU[cat]} · ${MARKET_NAME[p.market]}, п.п.`,
        from: Math.round(cur * 1000) / 10,
        to: Math.round(next * 1000) / 10,
        reason: `за 10 исходов обещано ${Math.round(promised * 100)}%, зашло ${Math.round(actual * 100)}%`,
      });
    }
  }

  // 5. Защитный отбор по лиге: та же логика, что в правиле 4, но окно по leagueKey.
  // Лиги с завышенными шансами (Иран, женский баскетбол Китая) сами поднимают
  // планку edge, без хардкода названий — и опускают, когда заходы вернулись.
  if (leagueKey) {
    st.keyRecentLeague ??= {};
    lw.edgeBumpByLeague ??= {};
    const lkey = `${cat}:${leagueKey}`;
    const lhist = [...(st.keyRecentLeague[lkey] ?? []), { p: p.p, won }].slice(-10);
    st.keyRecentLeague[lkey] = lhist;
    if (lhist.length >= 5) {
      const lpromised = avg(lhist.map((h) => h.p));
      const lactual = lhist.filter((h) => h.won).length / lhist.length;
      const lcur = lw.edgeBumpByLeague[lkey] ?? 0;
      let lnext = lcur;
      if (lactual < lpromised - 0.1) lnext = Math.min(0.06, round4(lcur + 0.01));
      else if (lactual >= lpromised - 0.03 && lcur > 0) lnext = Math.max(0, round4(lcur - 0.01));
      if (lnext !== lcur) {
        lw.edgeBumpByLeague[lkey] = lnext;
        lw.edgeBumpLeagueMeta ??= {};
        lw.edgeBumpLeagueMeta[lkey] = { label: leagueLabel ?? leagueKey, at: Date.now() };
        out.push({
          component: `Требуемый edge: ${leagueLabel ?? leagueKey}, п.п.`,
          from: Math.round(lcur * 1000) / 10,
          to: Math.round(lnext * 1000) / 10,
          reason: `за 10 исходов обещано ${Math.round(lpromised * 100)}%, зашло ${Math.round(lactual * 100)}%`,
        });
      }
    }
  }

  return out;
}
