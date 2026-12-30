import type { Cat, EvFull, Express, ExpressKind, ExpressLeg, ExpressStats, LineUnit, Market, Pick, PickStatus } from "./types";
import { CAT_RU, MARKET_NAME, classifyMiss, isGamesLine, settle } from "./model";
import { clamp } from "./http";
import { isExpressKind, isStalePendingExpress } from "./expressOrder";

/** Экспрессы дня: три события в каждом. Состав фиксируется при создании и дальше не меняется. */
const HOUR = 3_600_000;
export const LEGS = 3;
const OPEN_MIN = 5;
const PER_DAY = 12;

// Экспресс — не просто три главных прогноза матча. Здесь нужен более
// консервативный отбор: одна неудача обнуляет всю комбинацию. Поэтому не
// опускаем планку, когда матчей мало, и не подменяем ноги ради красивого кф.
const EXPRESS_MIN_P = 0.82;
const EXPRESS_MIN_STAT_P = 0.76;
const EXPRESS_MIN_MARKET_P = 0.7;
const EXPRESS_MIN_ODDS = 1.25;
const EXPRESS_MIN_COMBINED_P = 0.65;
// Временное исключение только для текущего МСК-дня. Со следующего дня снова 65%.
const EXPRESS_MIN_COMBINED_P_TODAY = 0.6;
const EXPRESS_MAX_SOURCE_GAP = 0.15;
const EXPRESS_MIN_EDGE = 0.02;

/** Одна нога-кандидат. source отличает главный прогноз от внутренней рекомендации:
 * старые рекомендации не хранили pStat, поэтому их недостаток не должен
 * превращаться в выдуманную статистическую оценку. */
export interface ExpressEvent {
  ev: EvFull;
  pick: Pick;
  status: PickStatus;
  source?: "main" | "internal";
}

/** Явно запрошенные исключения для разовой или ежедневной сборки экспрессов. */
export interface ExpressSelectionOptions {
  includeAllMarkets?: boolean;
  minOdds?: number;
  /** Дополнительный точный фильтр рынков и исходов. Он не отменяется
   * includeAllMarkets: так super-luck не может неожиданно взять фору, обе
   * забьют или углы из внутренних рекомендаций. */
  allowedSelections?: Partial<Record<Market, readonly string[]>>;
  /** Явно разрешённые пользователем внутренние прогнозы с raw p ≥ 0.8.
   * Для них confidence заменяет value/statistical gates и исторический factor;
   * реальный кф и исключение uncertain сохраняются. */
  includeInternalHighConfidence?: boolean;
  /** Last-resort daily fallback only. Real odds and the uncertain guard remain. */
  allowWeakSources?: boolean;
}

export interface ExpressBuildAttempt {
  stage: string;
  minLegP: number;
  combinedThresholds: number[];
  allowWeakSources: boolean;
  cards: number;
  needed: number;
  kind?: ExpressKind;
  legCount?: number;
  legCounts?: number[];
  minCombinedOdds?: number;
}

/** Параметры сборки, которые не влияют на eligibility отдельных ног. */
export interface ExpressBuildOptions extends ExpressSelectionOptions {
  /** Сколько всего карточек должно быть на целевом дне, включая уже существующие. */
  targetTotal?: number;
  /** Canonical key for legacy event aliases (used to protect existing legs). */
  canonicalKey?: (key: string) => string;
  /** Daily generation may try progressively weaker batches until the target is met. */
  ensureTarget?: boolean;
  /** Internal stage override used by the staged daily fallback. */
  combinedThresholds?: number[];
  /** Отдельная коллекция карточек. По умолчанию — старые обычные экспрессы. */
  kind?: ExpressKind;
  /** Количество ног; обычный путь по умолчанию остаётся равным трём. */
  legCount?: number;
  /** Для confident проверяется средний кф ног. Для luck вместо этого можно
   * задать минимальный произведённый кф всей комбинации. */
  averageOdds?: { target: number; tolerance: number };
  /** Минимальный кф произведения реальных ног. Не меняет обычные экспрессы. */
  minCombinedOdds?: number;
  /** Допустимые количества уникальных событий для специального супер-пути. */
  legCounts?: number[];
  /** Этап отбора сохраняется в карточке для прозрачного fallback. */
  selectionStage?: string;
  /** Visible dry-run/apply diagnostics; no persistence or write side effects. */
  onAttempt?: (attempt: ExpressBuildAttempt) => void;
}

type ExpressRecommendation = NonNullable<Pick["recs"]>[number];

function pickKey(pick: Pick): string {
  return `${pick.market}:${pick.sel}:${pick.line ?? "null"}:${pick.unit ?? "null"}`;
}

/** Raw confidence is only the explicit internal high-confidence admission gate.
 * It is not the express ranking or display metric: those use calibrated p.
 * Older rows do not have pRaw, so their calibrated p remains the fallback. */
export function expressPickConfidence(pick: Pick): number {
  return pick.pRaw ?? pick.p;
}

/** В старых recs единицы линии нет. Восстанавливаем её по тем же правилам,
 * что и при построении модели; для новых записей unit сохраняется явно. */
function recommendationUnit(ev: EvFull, rec: ExpressRecommendation): LineUnit | null {
  if (rec.unit != null) return rec.unit;
  if (rec.line == null) return null;
  if (isGamesLine(ev.cat, ev.bo, rec.market, rec.line)) return "games";
  return ev.cat === "tennis" || ev.cat === "volleyball" ? "sets" : null;
}

function recommendationPick(ev: EvFull, main: Pick, rec: ExpressRecommendation): Pick {
  return {
    market: rec.market,
    sel: rec.sel,
    label: rec.label,
    line: rec.line,
    unit: recommendationUnit(ev, rec),
    p: rec.p,
    pRaw: rec.pRaw,
    pStat: rec.pStat ?? null,
    noVigP: rec.noVigP,
    odds: rec.odds,
    openOdds: null,
    firstOdds: null,
    book: rec.book,
    fair: rec.fair,
    edge: rec.edge,
    ev: rec.ev,
    published: rec.safe,
    lowConf: !rec.safe,
    uncertain: main.uncertain,
    score: null,
    factors: [],
    why: "",
    pMarket: rec.noVigP,
  };
}

/** Добавляет главный прогноз и каждую внутреннюю рекомендацию события в пул
 * кандидатов. Одинаковый исход не дублируем, но разные рынки/линии сохраняем.
 * Обычная генерация экспрессов вызывает этот helper только по явному запросу. */
export function expandExpressEvents(events: ExpressEvent[]): ExpressEvent[] {
  const out: ExpressEvent[] = [];
  for (const item of events) {
    // Main and internal are different eligibility paths. Keep both when the
    // same outcome occurs in recs: construction compares their calibrated p,
    // while diagnostics retain every candidate.
    const seen = new Set<string>();
    const add = (pick: Pick, source: "main" | "internal") => {
      const key = `${source}:${pickKey(pick)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...item, pick, source });
    };
    add(item.pick, item.source ?? "main");
    for (const rec of item.pick.recs ?? []) add(recommendationPick(item.ev, item.pick, rec), "internal");
  }
  return out;
}

export interface Settled {
  cat: string;
  market: string;
  p: number;
  won: boolean;
}

interface ExpressLookup {
  ev?: EvFull;
  pick?: Pick;
  /** Сохранённый результат прогноза — резерв, если событие уже не в events. */
  status?: PickStatus;
  scoreHome?: number | null;
  scoreAway?: number | null;
  /** Актуальная дата старта сохранённого прогноза, если карточка события отсутствует. */
  commence?: Date | number;
}
type FindExpress = (key: string) => ExpressLookup;

function samePick(pick: Pick | undefined, leg: ExpressLeg): boolean {
  return Boolean(
    pick &&
      pick.market === leg.market &&
      pick.sel === leg.sel &&
      pick.line === leg.line &&
      (pick.unit ?? null) === (leg.unit ?? null),
  );
}

/**
 * Насколько вид ставки держит обещанную вероятность. Каждый рассчитанный матч сдвигает оценку,
 * но 25 условных матчей «всё по плану» не дают ей прыгать от одной неудачи.
 */
export function pickFactors(done: Settled[]): ExpressStats["factors"] {
  const m = new Map<string, Settled[]>();
  for (const d of done) if (d.p >= 0.66) m.set(`${d.cat}:${d.market}`, [...(m.get(`${d.cat}:${d.market}`) ?? []), d]);
  return [...m]
    .map(([name, xs]) => {
      const promised = xs.reduce((s, x) => s + x.p, 0) / xs.length;
      const actual = xs.filter((x) => x.won).length / xs.length;
      const k = (actual * xs.length + promised * 25) / (xs.length + 25) / promised;
      const [cat, market] = name.split(":");
      return { key: name, name: `${CAT_RU[cat as Cat] ?? cat} · ${MARKET_NAME[market as Pick["market"]] ?? market}`, n: xs.length, promised, actual, k: Math.round(clamp(k, 0.8, 1.05) * 1000) / 1000 };
    })
    .sort((a, b) => b.n - a.n);
}

export function expressSelectionAllowed(
  pick: { market: Market; sel: string },
  allowed?: Partial<Record<Market, readonly string[]>>,
): boolean {
  if (!allowed) return true;
  const selections = allowed[pick.market];
  return Boolean(selections && selections.includes(pick.sel));
}

/**
 * Строгий фильтр для ноги экспресса. Главный прогноз матча может быть полезен
 * и при более низком шансе, но в комбинацию берём только исходы, где форма,
 * статистика, калиброванная модель и линия bookmaker не противоречат друг другу.
 * По умолчанию форы исключаем: глубокая фора часто выглядит как 80–90% только
 * из-за небольшого кф, а одна разница в счёте ломает весь пресс. includeAllMarkets
 * и minOdds в options нужны только явно запрошенной разовой сборке replacements.
 */
export function expressPickEligible(
  pick: Pick,
  minP = EXPRESS_MIN_P,
  factor = 1,
  allowMissingStat = false,
  options: ExpressSelectionOptions = {},
  internal = false,
): boolean {
  const includeAllMarkets = options.includeAllMarkets ?? false;
  const minOdds = options.minOdds ?? EXPRESS_MIN_ODDS;
  if (pick.odds != null && (!Number.isFinite(pick.odds) || pick.odds <= 0)) return false;
  if (!expressSelectionAllowed(pick, options.allowedSelections)) return false;
  // Пользователь явно разрешил всегда брать дополнительные прогнозы события
  // с raw p ≥ 80% и не применять к ним исторический factor. Для них confidence —
  // основной критерий: value-publish, edge/EV и дополнительные статистические
  // пороги не должны скрывать такие исходы. Uncertain-событие, отсутствие
  // реальной линии/bookmaker и исходный порог minP по-прежнему запрещены.
  const highConfidenceInternal = internal && options.includeInternalHighConfidence === true && expressPickConfidence(pick) >= 0.8;
  if (pick.uncertain) return false;
  if (highConfidenceInternal) {
    return (includeAllMarkets || pick.market !== "hcp") &&
      pick.odds != null && pick.odds >= minOdds &&
      // The raw-confidence exception replaces the historical-factor gate;
      // the calibrated leg probability still feeds the combined-p threshold.
      expressPickConfidence(pick) >= minP;
  }
  if (options.allowWeakSources === true) {
    // The final daily fallback deliberately relaxes publication, statistical,
    // value and historical-factor gates. It never invents odds or admits an
    // uncertain event; those are validity guards, not quality preferences.
    return (includeAllMarkets || pick.market !== "hcp") &&
      pick.odds != null && pick.odds >= minOdds &&
      pick.p >= minP;
  }
  if (!pick.published || pick.lowConf) return false;
  // Главный прогноз без pStat по-прежнему не участвует. У старой внутренней
  // рекомендации pStat не сериализовался; для неё проверяем все доступные
  // источники, а недостающий pStat не подменяем noVigP.
  if (pick.pStat == null && !allowMissingStat) return false;
  if (pick.market === "hcp" && !includeAllMarkets) return false;
  // Только реальная линия bookmaker: модельный fair не даёт проверить, что
  // рынок вообще предлагает эту ставку, и не должен создавать видимость надёжности.
  if (pick.odds == null || pick.odds < minOdds || pick.noVigP == null) return false;
  if (pick.p < minP || pick.p * factor < minP) return false;
  if (pick.pStat != null && pick.pStat < EXPRESS_MIN_STAT_P) return false;
  if (pick.noVigP < EXPRESS_MIN_MARKET_P) return false;
  if (pick.pStat != null && Math.abs(pick.pStat - pick.noVigP) > EXPRESS_MAX_SOURCE_GAP) return false;
  // Обычные прогнозы проходят value-отбор, но поля проверяем явно: старые
  // записи без edge/EV не должны попадать в новый консервативный пресс.
  if (pick.edge == null || pick.edge < EXPRESS_MIN_EDGE || pick.ev == null || pick.ev < EXPRESS_MIN_EDGE) return false;
  return true;
}

interface Cand {
  leg: ExpressLeg;
  score: number;
  pick: Pick;
  source: "main" | "internal";
}

/** Calibrated p is the primary express-selection metric. Score and source are
 * only deterministic tie-breakers: a raw probability or a main-pick preference
 * must never make a lower-p candidate win over a higher-p alternative. */
function compareCandidates(a: Cand, b: Cand): number {
  if (a.leg.p !== b.leg.p) return b.leg.p - a.leg.p;
  if (a.score !== b.score) return b.score - a.score;
  if (a.source !== b.source) return a.source === "main" ? -1 : 1;
  return 0;
}

function preferCandidate(candidate: Cand, previous: Cand): boolean {
  return compareCandidates(candidate, previous) < 0;
}

/** Keep the highest-calibrated-p candidate for each event. Diagnostics still
 * expose every candidate; construction receives one representative per event. */
function preferredCandidates(candidates: Cand[], canonicalKey: (key: string) => string): Cand[] {
  const byEvent = new Map<string, Cand>();
  for (const candidate of candidates) {
    const key = canonicalKey(candidate.leg.key);
    const previous = byEvent.get(key);
    if (!previous || preferCandidate(candidate, previous)) byEvent.set(key, candidate);
  }
  return [...byEvent.values()].sort(compareCandidates);
}

function candidates(events: ExpressEvent[], now: number, horizon: number, factors: ExpressStats["factors"], minP: number, options: ExpressSelectionOptions = {}): Cand[] {
  const k = new Map(factors.map((f) => [f.key, f.k]));
  const includeAllMarkets = options.includeAllMarkets ?? false;
  return events
    .filter(({ ev, pick, status, source }) => {
      // В обычной генерации временная защита хоккея распространяется на ноги
      // новых экспрессов: старая pending-нога ТМ не должна обойти правило модели.
      // Разовая all-markets сборка явно отменяет только это market-ограничение.
      if (!includeAllMarkets && ev.cat === "hockey" && ev.state === "pre" && pick.market === "total" && pick.sel === "under") return false;
      const factor = Math.min(1, k.get(`${ev.cat}:${pick.market}`) ?? 1);
      return status === "pending" && ev.state === "pre" && ev.ts > now + 25 * 60_000 && ev.ts < horizon && expressPickEligible(pick, minP, factor, source === "internal", options, source === "internal");
    })
    .map(({ ev, pick, source = "main" }) => {
      // Историческая поправка участвует в фильтре выше, но не подменяет
      // калиброванную вероятность при выборе ноги. Score — только tie-breaker.
      // Фильтр выше уже оставил только реальные коэффициенты.
      const odds = pick.odds!;
      return {
        leg: {
          key: ev.key,
          cat: ev.cat,
          home: ev.home,
          away: ev.away,
          homeLogo: ev.homeLogo,
          awayLogo: ev.awayLogo,
          league: ev.league,
          ts: ev.ts,
          market: pick.market,
          sel: pick.sel,
          line: pick.line,
          unit: pick.unit ?? null,
          label: pick.label,
          p: pick.p,
          odds,
          real: true,
          status: "pending" as const,
        },
        // p — основной критерий; остальные поля лишь разбивают равенство.
        score: pick.p + 0.1 * Math.min(pick.pStat ?? 0, pick.noVigP ?? 0) + 0.05 * (pick.edge ?? 0),
        pick,
        source,
      };
    })
    .sort(compareCandidates);
}

/** Кандидаты с теми же строгими фильтрами, для cron-диагностики. В ответе
 * сохраняем состав ноги, чтобы несколько recs одного события не смешивались. */
export function expressCandidateSummary(
  events: ExpressEvent[],
  now: number,
  horizon: number,
  factors: ExpressStats["factors"],
  minP = EXPRESS_MIN_P,
  options: ExpressSelectionOptions = {},
) {
  return candidates(events, now, horizon, factors, minP, options).map((c) => ({
    key: c.leg.key,
    cat: c.leg.cat,
    p: c.leg.p,
    pRaw: c.pick.pRaw ?? null,
    confidence: c.leg.p,
    score: c.score,
    market: c.leg.market,
    sel: c.leg.sel,
    line: c.leg.line,
    unit: c.leg.unit ?? null,
    label: c.leg.label,
    pStat: c.pick.pStat,
    noVigP: c.pick.noVigP,
    odds: c.pick.odds,
    edge: c.pick.edge,
    ev: c.pick.ev,
    source: c.source,
  }));
}

interface ExpressTriple {
  keys: string[];
  legs: ExpressLeg[];
  probability: number;
}

/**
 * Ищет полный набор непересекающихся троек для дневного targetTotal.
 * Greedy может потратить сильные события на первую карточку и оставить
 * последнюю ниже combined-p, хотя допустимый batch существует. Здесь каждый
 * event представлен лучшей допустимой ногой, а порог combined-p не изменён.
 * Ограничение узлов защищает serverless от combinatorial explosion; при его
 * исчерпании caller просто продолжит прежний greedy-путь.
 */
function findCompleteExpressBatch(
  events: ExpressEvent[],
  now: number,
  horizons: number[],
  factors: ExpressStats["factors"],
  minLegP: number,
  options: ExpressBuildOptions,
  used: Set<string>,
  need: number,
  threshold: number,
): ExpressLeg[][] | null {
  const canonicalKey = options.canonicalKey ?? ((key: string) => key);
  const available = horizons.flatMap((horizon) =>
    candidates(events, now, horizon, factors, minLegP, options)
      .filter((candidate) => !used.has(canonicalKey(candidate.leg.key))),
  );
  const selected = preferredCandidates(available, canonicalKey);
  const entries = selected.map((candidate) => ({ key: canonicalKey(candidate.leg.key), candidate }));
  if (entries.length < need * LEGS) return null;

  const triples: ExpressTriple[] = [];
  for (let i = 0; i < entries.length - 2; i++) {
    for (let j = i + 1; j < entries.length - 1; j++) {
      for (let k = j + 1; k < entries.length; k++) {
        const chosen = [entries[i], entries[j], entries[k]];
        const probability = chosen.reduce((value, entry) => value * entry.candidate.leg.p, 1);
        if (probability < threshold) continue;
        triples.push({
          keys: chosen.map((entry) => entry.key),
          legs: chosen.map((entry) => entry.candidate.leg),
          probability,
        });
      }
    }
  }
  const greedyBatch = (ordered: ExpressTriple[]): ExpressTriple[] | null => {
    const blocked = new Set<string>();
    const chosen: ExpressTriple[] = [];
    for (const triple of ordered) {
      if (triple.keys.some((key) => blocked.has(key))) continue;
      chosen.push(triple);
      for (const key of triple.keys) blocked.add(key);
      if (chosen.length === need) return chosen;
    }
    return null;
  };
  // A cheap disjoint pass avoids exponential search in the common case. Try
  // the original high-probability order first, then the alternative order that
  // preserves scarce events for the remaining cards.
  const descending = [...triples].sort((a, b) => b.probability - a.probability);
  const ascending = [...triples].sort((a, b) => a.probability - b.probability);
  const greedyDescending = greedyBatch(descending);
  if (greedyDescending) return greedyDescending.map((triple) => triple.legs);
  const greedyAscending = greedyBatch(ascending);
  if (greedyAscending) return greedyAscending.map((triple) => triple.legs);

  const maxNodes = 100_000;
  let nodes = 0;
  const search = (start: number, blocked: Set<string>, chosen: ExpressTriple[]): ExpressTriple[] | null => {
    if (chosen.length === need) return chosen;
    if (nodes >= maxNodes) return null;
    nodes++;
    const remaining = need - chosen.length;
    if (triples.length - start < remaining) return null;
    let available = 0;
    for (const { key } of entries) if (!blocked.has(key)) available++;
    if (available < remaining * LEGS) return null;
    for (let i = start; i <= triples.length - remaining; i++) {
      if (nodes >= maxNodes) return null;
      const triple = triples[i];
      if (triple.keys.some((key) => blocked.has(key))) continue;
      const nextBlocked = new Set(blocked);
      for (const key of triple.keys) nextBlocked.add(key);
      const result = search(i + 1, nextBlocked, [...chosen, triple]);
      if (result) return result;
    }
    return null;
  };
  // High-probability triples can consume the scarce events needed by the
  // remaining cards and exhaust the node budget. Keep the original ordering
  // first, then try the opposite order before declaring a batch impossible.
  // Both passes use the same threshold and the same disjoint-event guard.
  let found: ExpressTriple[] | null = null;
  for (const direction of ["descending", "ascending"] as const) {
    triples.sort((a, b) => direction === "descending"
      ? b.probability - a.probability
      : a.probability - b.probability);
    nodes = 0;
    found = search(0, new Set(), []);
    if (found) break;
  }
  return found?.map((triple) => triple.legs) ?? null;
}

function customAverageOddsValid(legs: ExpressLeg[], options: ExpressBuildOptions): boolean {
  const rule = options.averageOdds;
  if (!rule) return true;
  if (!legs.length) return false;
  const average = legs.reduce((sum, leg) => sum + leg.odds, 0) / legs.length;
  return Math.abs(average - rule.target) <= rule.tolerance + 1e-9;
}

function combinedLegOdds(legs: ExpressLeg[]): number {
  return legs.reduce((value, leg) => value * leg.odds, 1);
}

function customCombinationValid(legs: ExpressLeg[], options: ExpressBuildOptions, threshold: number): boolean {
  const probability = legs.reduce((value, leg) => value * leg.p, 1);
  if (probability < threshold || !customAverageOddsValid(legs, options)) return false;
  if (options.minCombinedOdds != null) {
    const combinedOdds = combinedLegOdds(legs);
    if (!Number.isFinite(combinedOdds) || combinedOdds + 1e-9 < options.minCombinedOdds) return false;
  }
  return true;
}

/**
 * Комбинаторный поиск нужен только для специальных супер-экспрессов.
 * Обычный трёхногий путь ниже остаётся неизменным. Поиск не выдумывает ноги:
 * все кандидаты прошли expressPickEligible, имеют реальный кф и не uncertain.
 * Для luck одновременно проверяются 4–6 уникальных событий и кф произведения;
 * для confident параметры остаются прежними: ровно пять ног и средний кф.
 */
function findCustomCombination(
  pool: Cand[],
  blocked: Set<string>,
  legCount: number,
  threshold: number,
  options: ExpressBuildOptions,
  canonicalKey: (key: string) => string,
): Cand[] | null {
  const legCounts = options.legCounts?.length
    ? [...new Set(options.legCounts)].filter((count) => Number.isInteger(count) && count >= 1)
    : [legCount];
  if (!legCounts.length) return null;
  const minLegCount = Math.min(...legCounts);
  const maxLegCount = Math.max(...legCounts);
  if (pool.length < minLegCount) return null;
  const byProbability = [...pool].sort(compareCandidates);
  const byOdds = [...pool].sort((a, b) => b.leg.odds - a.leg.odds || compareCandidates(a, b));
  // Сначала пробуем высокий кф для luck: иначе поиск может потратить весь
  // бюджет на вероятные, но заведомо низкие по произведению комбинации.
  const orders = options.minCombinedOdds != null ? [byOdds, byProbability] : [byProbability];
  if (options.averageOdds) {
    const target = options.averageOdds.target;
    orders.push([...pool].sort((a, b) =>
      Math.abs(a.leg.odds - target) - Math.abs(b.leg.odds - target) || compareCandidates(a, b),
    ));
  }
  const caps = [...new Set([1, 2, 3, maxLegCount])].filter((cap) => cap >= 1 && cap <= maxLegCount);
  for (const cap of caps) {
    for (const ordered of orders) {
      let nodes = 0;
      const maxNodes = 80_000;
      const search = (start: number, chosen: Cand[], used: Set<string>): Cand[] | null => {
        if (nodes >= maxNodes) return null;
        nodes++;
        const probability = chosen.reduce((value, item) => value * item.leg.p, 1);
        // Добавление ног с p ≤ 1 не может повысить вероятность. Эта отсечка
        // безопасна и для фиксированной, и для переменной длины комбинации.
        if (probability < threshold) return null;
        if (legCounts.includes(chosen.length)) {
          const legs = chosen.map((item) => item.leg);
          if (customCombinationValid(legs, options, threshold)) return chosen;
        }
        if (chosen.length >= maxLegCount) return null;
        const neededToMin = Math.max(0, minLegCount - chosen.length);
        if (ordered.length - start < neededToMin) return null;
        if (options.minCombinedOdds != null && chosen.length > 0) {
          // Оптимистичная верхняя граница: даже все оставшиеся ноги с самым
          // большим кф не должны быть ниже минимального произведения.
          const currentOdds = chosen.reduce((value, item) => value * item.leg.odds, 1);
          const additional = maxLegCount - chosen.length;
          let remainingProduct = 1;
          let maxRemainingProduct = 1;
          let taken = 0;
          for (const candidate of byOdds) {
            if (taken >= additional) break;
            if (used.has(canonicalKey(candidate.leg.key))) continue;
            remainingProduct *= candidate.leg.odds;
            taken++;
            // Consider every possible extension length, not only the maximum:
            // this remains a safe upper bound for positive odds below 1 too.
            maxRemainingProduct = Math.max(maxRemainingProduct, remainingProduct);
          }
          const upperBound = currentOdds * maxRemainingProduct;
          if (upperBound + 1e-9 < options.minCombinedOdds) return null;
        }
        const lastIndex = ordered.length - Math.max(1, neededToMin);
        for (let i = start; i <= lastIndex; i++) {
          if (nodes >= maxNodes) return null;
          const candidate = ordered[i];
          const key = canonicalKey(candidate.leg.key);
          if (used.has(key)) continue;
          if (chosen.filter((item) => item.leg.cat === candidate.leg.cat).length >= cap) continue;
          const nextUsed = new Set(used);
          nextUsed.add(key);
          const result = search(i + 1, [...chosen, candidate], nextUsed);
          if (result) return result;
        }
        return null;
      };
      const found = search(0, [], new Set(blocked));
      if (found) return found;
    }
  }
  return null;
}

function nextCustomExpressId(day: number, kind: ExpressKind, cards: Express[]): string {
  const ids = new Set(cards.map((card) => card.id));
  let n = 1;
  while (ids.has(`${day}-${kind}-${n}`)) n++;
  return `${day}-${kind}-${n}`;
}

function buildCustomExpresses(
  have: Express[],
  events: ExpressEvent[],
  now: number,
  day: number,
  dayEnd: number,
  factors: ExpressStats["factors"],
  minLegP: number,
  options: ExpressBuildOptions,
  used: Set<string>,
  need: number,
): Express[] {
  const kind = options.kind ?? "daily";
  const legCount = options.legCount ?? LEGS;
  const canonicalKey = options.canonicalKey ?? ((key: string) => key);
  const blocked = new Set(used);
  const out: Express[] = [];
  const thresholds = options.combinedThresholds ?? [0];
  for (let cardIndex = 0; cardIndex < need; cardIndex++) {
    // Caller для super передаёт события только целевого МСК-дня, поэтому все
    // они уже попадают в dayEnd. Не запускаем идентичный поиск ещё дважды.
    const pool = candidates(events, now, dayEnd, factors, minLegP, options)
      .filter((candidate) => !blocked.has(canonicalKey(candidate.leg.key)));
    let chosen: Cand[] | null = null;
    for (const threshold of thresholds) {
      chosen = findCustomCombination(pool, blocked, legCount, threshold, options, canonicalKey);
      if (chosen) break;
    }
    if (!chosen) break;
    const legs = chosen.map((candidate) => candidate.leg).sort((a, b) => a.ts - b.ts);
    legs.forEach((leg) => blocked.add(canonicalKey(leg.key)));
    const id = nextCustomExpressId(day, kind, [...have, ...out]);
    out.push({
      id,
      day,
      createdAt: now,
      legs,
      p: legs.reduce((value, leg) => value * leg.p, 1),
      odds: Math.round(legs.reduce((value, leg) => value * leg.odds, 1) * 100) / 100,
      status: "pending",
      settledAt: null,
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.selectionStage ? { selectionStage: options.selectionStage } : {}),
    });
  }
  return out;
}

/** Собирает экспрессы только из строго отобранных ног. Цель — пять открытых
 *  комбинаций, но при нехватке качественных матчей публикуем меньше или ничего:
 *  планку уверенности ради количества не опускаем по умолчанию, кроме временного исключения для текущего дня.
 *  minLegP и options — явные параметры операции; по умолчанию сохраняются
 *  строгая планка, minOdds=1.25 и обычные market-фильтры. */
function buildExpressesStrict(have: Express[], events: ExpressEvent[], now: number, day: number, dayEnd: number, factors: ExpressStats["factors"], minLegP = EXPRESS_MIN_P, options: ExpressBuildOptions = {}): Express[] {
  const currentDay = Math.floor((now + 3 * HOUR) / (24 * HOUR));
  const minCombinedP = day === currentDay ? EXPRESS_MIN_COMBINED_P_TODAY : EXPRESS_MIN_COMBINED_P;
  const kind = options.kind ?? "daily";
  const legCount = options.legCount ?? LEGS;
  // Старый pending не должен ни занимать место в цели дня, ни блокировать
  // подходящие ноги новым экспрессам. Рассчитанная история остаётся в have.
  // kind нужен только для отдельной коллекции super; обычный путь по умолчанию
  // по-прежнему видит только обычные карточки.
  const active = have.filter((x) => !isStalePendingExpress(x, now) && isExpressKind(x, kind));
  const open = active.filter((e) => e.day === day && e.status === "pending" && e.legs.every((l) => l.ts > now));
  const today = active.filter((e) => e.day === day);
  // Для обычной генерации сохраняем прежнюю цель по открытым карточкам.
  // Ежедневная вечерняя сборка явно задаёт общее количество на день, включая уже
  // существующие карточки, чтобы не создавать лишние дубли после повторного запуска.
  const targetTotal = options.targetTotal;
  let need = targetTotal == null
    ? Math.min(OPEN_MIN - open.length, PER_DAY - today.length)
    : Math.min(targetTotal - today.length, PER_DAY - today.length);
  if (need <= 0) return [];
  // Заняты только ещё не рассчитанные ноги активных экспрессов. Уже сыгравшая
  // нога не должна блокировать матч навсегда, но будущие ноги начатого экспресса
  // остаются заняты, чтобы не дублировать ставку в новом пресс-е.
  const canonicalKey = options.canonicalKey ?? ((key: string) => key);
  // Внутри super две коллекции не должны повторять события друг друга. Для
  // обычных карточек have содержит только их, поэтому старое поведение не меняется.
  const used = new Set(have.filter((e) => !isStalePendingExpress(e, now) && e.status === "pending").flatMap((e) => e.legs.filter((l) => l.status === "pending").map((l) => canonicalKey(l.key))));
  if (need > 0 && (legCount !== LEGS || options.legCounts != null || options.minCombinedOdds != null || options.averageOdds || kind !== "daily")) {
    return buildCustomExpresses(have, events, now, day, dayEnd, factors, minLegP, options, used, need);
  }
  if (options.targetTotal != null && need > 0) {
    // Keep the same threshold order as the greedy path: never choose a
    // lower-probability complete batch while a valid batch at the original
    // threshold exists. The today-only fallback remains unchanged.
    const combinedThresholds = options.combinedThresholds ?? (day === currentDay
      ? [EXPRESS_MIN_COMBINED_P, minCombinedP]
      : [EXPRESS_MIN_COMBINED_P]);
    let optimized: ExpressLeg[][] | null = null;
    for (const threshold of combinedThresholds) {
      optimized = findCompleteExpressBatch(
        events,
        now,
        [dayEnd, dayEnd + 24 * HOUR, dayEnd + 48 * HOUR],
        factors,
        minLegP,
        options,
        used,
        need,
        threshold,
      );
      if (optimized) break;
    }
    if (optimized) {
      const firstId = Math.max(0, ...today.map((e) => +(e.id.split("-")[1] ?? 0))) + 1;
      return optimized.map((legs, index) => ({
        id: `${day}-${firstId + index}`,
        day,
        createdAt: now,
        legs: [...legs].sort((a, b) => a.ts - b.ts),
        p: legs.reduce((value, leg) => value * leg.p, 1),
        odds: Math.round(legs.reduce((value, leg) => value * leg.odds, 1) * 100) / 100,
        status: "pending" as const,
        settledAt: null,
      }));
    }
  }
  const out: Express[] = [];
  // Сначала матчи этого дня, затем завтрашние и матчи через 48 часов.
  // Горизонт расширяем, а минимальную уверенность — нет.
  for (const horizon of [dayEnd, dayEnd + 24 * HOUR, dayEnd + 48 * HOUR]) {
    const pool = preferredCandidates(
      candidates(events, now, horizon, factors, minLegP, options)
        .filter((c) => !used.has(canonicalKey(c.leg.key))),
      canonicalKey,
    );
    const qualityPool = [...pool].sort(compareCandidates);
    while (need > 0) {
      const greedy: ExpressLeg[] = [];
      for (const cap of [1, 2, 3])
        for (const c of pool) {
          if (greedy.length >= LEGS) break;
          if (used.has(canonicalKey(c.leg.key)) || greedy.some((l) => canonicalKey(l.key) === canonicalKey(c.leg.key))) continue;
          if (greedy.filter((l) => l.cat === c.leg.cat).length >= cap) continue;
          greedy.push(c.leg);
        }
      const attempts: ExpressLeg[][] = [greedy];
      // Неудачный или просто менее вероятный жадный набор не должен скрывать
      // другую допустимую комбинацию. Каждый cap пробуем независимо, а при cap=3
      // ищем самую вероятную тройку по p.
      for (const cap of [1, 2, 3]) {
        const attempt: ExpressLeg[] = [];
        const attemptPool = cap === 3 ? qualityPool : pool;
        for (const c of attemptPool) {
          if (attempt.length >= LEGS) break;
          if (used.has(canonicalKey(c.leg.key)) || attempt.some((l) => canonicalKey(l.key) === canonicalKey(c.leg.key))) continue;
          if (attempt.filter((l) => l.cat === c.leg.cat).length >= cap) continue;
          attempt.push(c.leg);
        }
        if (attempt.length === LEGS) attempts.push(attempt);
      }
      let legs: ExpressLeg[] | null = null;
      let combinedP = 0;
      // Сначала сохраняем прежний порядок выбора и планку 65% для всех дней.
      // Только для текущего дня, если нет допустимой тройки >=65%, пробуем 60%.
      const thresholds = options.combinedThresholds ?? (day === currentDay ? [EXPRESS_MIN_COMBINED_P, minCombinedP] : [EXPRESS_MIN_COMBINED_P]);
      for (const threshold of thresholds) {
        for (const attempt of attempts) {
          if (attempt.length !== LEGS) continue;
          const probability = attempt.reduce((s, l) => s * l.p, 1);
          if (probability < threshold) continue;
          legs = attempt;
          combinedP = probability;
          break;
        }
        if (legs) break;
      }
      if (!legs) break;
      legs.forEach((l) => used.add(canonicalKey(l.key)));
      legs.sort((a, b) => a.ts - b.ts);
      const n = Math.max(0, ...[...today, ...out].map((e) => +(e.id.split("-")[1] ?? 0))) + 1;
      out.push({
        id: `${day}-${n}`,
        day,
        createdAt: now,
        legs,
        p: combinedP,
        odds: Math.round(legs.reduce((s, l) => s * l.odds, 1) * 100) / 100,
        status: "pending",
        settledAt: null,
      });
      need--;
    }
    if (need <= 0) break;
  }
  return out;
}

/**
 * Builds express cards without changing the strict default. Daily callers can
 * opt into `ensureTarget`: strict requirements are tried first, then combined-p
 * and leg-p are lowered gradually, and only the last stages relax source and
 * statistical gates. Every attempt starts from the same protected `have` set,
 * so a fallback cannot duplicate existing legs or card IDs.
 */
export function buildExpresses(have: Express[], events: ExpressEvent[], now: number, day: number, dayEnd: number, factors: ExpressStats["factors"], minLegP = EXPRESS_MIN_P, options: ExpressBuildOptions = {}): Express[] {
  const currentDay = Math.floor((now + 3 * HOUR) / (24 * HOUR));
  const defaultCombinedThresholds = day === currentDay
    ? [EXPRESS_MIN_COMBINED_P, EXPRESS_MIN_COMBINED_P_TODAY]
    : [EXPRESS_MIN_COMBINED_P];
  const kind = options.kind ?? "daily";
  const active = have.filter((x) => !isStalePendingExpress(x, now) && isExpressKind(x, kind));
  const today = active.filter((x) => x.day === day);
  const needed = options.targetTotal == null
    ? null
    : Math.max(0, Math.min(options.targetTotal - today.length, PER_DAY - today.length));

  const runStage = (stage: string, stageMinLegP: number, stageOptions: ExpressBuildOptions): Express[] => {
    const result = buildExpressesStrict(have, events, now, day, dayEnd, factors, stageMinLegP, stageOptions);
    stageOptions.onAttempt?.({
      stage,
      minLegP: stageMinLegP,
      combinedThresholds: stageOptions.combinedThresholds ?? defaultCombinedThresholds,
      allowWeakSources: stageOptions.allowWeakSources === true,
      cards: result.length,
      needed: needed ?? result.length,
      ...(stageOptions.kind ? { kind: stageOptions.kind } : {}),
      ...(stageOptions.legCount ? { legCount: stageOptions.legCount } : {}),
      ...(stageOptions.legCounts ? { legCounts: stageOptions.legCounts } : {}),
      ...(stageOptions.minCombinedOdds != null ? { minCombinedOdds: stageOptions.minCombinedOdds } : {}),
    });
    return result;
  };

  const initial = runStage("strict", minLegP, options);
  if (!options.ensureTarget || needed == null || needed <= 0 || initial.length === needed) return initial;

  const baseCombined = day === currentDay ? EXPRESS_MIN_COMBINED_P_TODAY : EXPRESS_MIN_COMBINED_P;
  const stages: Array<{
    name: string;
    minLegP: number;
    combinedThresholds: number[];
    allowWeakSources?: boolean;
  }> = [
    { name: "combined-3", minLegP, combinedThresholds: [Math.max(0, baseCombined - 0.03)] },
    { name: "combined-6", minLegP, combinedThresholds: [Math.max(0, baseCombined - 0.06)] },
    { name: "leg-78", minLegP: Math.max(0.7, minLegP - 0.02), combinedThresholds: [Math.max(0, baseCombined - 0.06)] },
    { name: "leg-75", minLegP: Math.max(0.7, minLegP - 0.05), combinedThresholds: [Math.max(0, baseCombined - 0.09)] },
    {
      name: "relaxed-soft",
      minLegP: Math.max(0.7, minLegP - 0.1),
      combinedThresholds: [Math.max(0.4, baseCombined - 0.2)],
      allowWeakSources: true,
    },
    {
      name: "relaxed",
      minLegP: Math.max(0.6, minLegP - 0.2),
      combinedThresholds: [Math.max(0.3, baseCombined - 0.35)],
      allowWeakSources: true,
    },
  ];

  let best = initial;
  for (const stage of stages) {
    const result = runStage(stage.name, stage.minLegP, {
      ...options,
      combinedThresholds: stage.combinedThresholds,
      allowWeakSources: stage.allowWeakSources === true,
    });
    // On a tie keep the earlier, stricter result. A later stage wins only when
    // it produces more cards, and immediately stops once the target is met.
    if (result.length > best.length) best = result;
    if (result.length === needed) return result;
  }
  return best;
}

/** Обновляет исход каждого события. Возвращает новый экспресс, если что-то изменилось. */
export function settleExpress(x: Express, find: FindExpress, now: number): Express | null {
  if (x.status !== "pending") return null;
  let changed = false;
  const legs = x.legs.map((l) => {
    if (l.status !== "pending") return l;
    const { ev, pick, status: savedStatus, scoreHome, scoreAway, commence } = find(l.key);
    let status: PickStatus = "pending";
    let score: string | undefined;
    if (ev?.state === "post") {
      status = settle(ev, l);
      score = ev.hs != null && ev.as != null ? `${ev.hs}:${ev.as}` : undefined;
    }
    const legTs = ev?.ts ?? (commence != null ? +commence : l.ts);
    const expired =
      now - legTs > 48 * HOUR ||
      (ev?.state === "off" && now - legTs > 3 * HOUR) ||
      (ev?.state === "pre" && ev.hs == null && ev.as == null && now - ev.ts > 4 * HOUR);
    // Главный прогноз и экспресс могут быть посчитаны в разные проходы. Если
    // карточки события нет, сохранённый результат той же ноги — резерв. Не
    // переносим его на перенесённый вперёд матч: актуальный commence защищает
    // от ошибочного возврата или исхода. Возврат также завершает ногу.
    const savedResultIsCurrent = !ev && samePick(pick, l) && savedStatus && savedStatus !== "pending" && (commence == null || +commence <= now);
    if (status === "pending" && !expired && savedResultIsCurrent) {
      status = savedStatus;
      score = scoreHome != null && scoreAway != null ? `${scoreHome}:${scoreAway}` : score;
    } else if (status === "pending" && expired) status = "void";
    if (status === "pending") return l;
    changed = true;
    return { ...l, status, score };
  });
  const lost = legs.filter((l) => l.status === "lost");
  const waiting = legs.some((l) => l.status === "pending");
  // Если ноги уже рассчитаны, а у экспресса остался старый pending, всё равно
  // закрываем его. Иначе такая карточка висит бесконечно и не даёт собрать новые.
  if (!changed && waiting) return null;
  // Экспресс считаем закрытым только когда подсчитаны все ноги: пока есть
  // ожидающие, показываем «в игре» и индивидуальные исходы каждой ноги.
  const status: PickStatus = waiting ? "pending" : lost.length ? "lost" : legs.some((l) => l.status === "won") ? "won" : "void";
  return { ...x, legs, status, settledAt: status === "pending" ? null : now, analysis: !waiting && lost.length ? explain(lost, find) : undefined };
}

/** Экспресс, закрытый по старому правилу при ещё ожидающих ногах: досчитываем
 *  остальные и возвращаем его в «в игре», пока все ноги не подсчитаны. */
export function finishLegs(x: Express, find: FindExpress, now: number): Express | null {
  if (x.status === "pending" || !x.legs.some((l) => l.status === "pending")) return null;
  return settleExpress({ ...x, status: "pending", settledAt: null }, find, now);
}

function explain(lost: ExpressLeg[], find: FindExpress): Express["analysis"] {
  return lost.map((l) => {
    const { ev, pick } = find(l.key);
    const [hs, as] = [ev?.hs ?? 0, ev?.as ?? 0];
    const base: Pick = pick && samePick(pick, l) ? pick : { market: l.market, sel: l.sel, label: l.label, line: l.line, unit: l.unit, p: l.p, pStat: null, noVigP: null, pMarket: null, odds: l.real ? l.odds : null, openOdds: null, book: null, fair: l.odds, edge: null, ev: null, published: true, score: null, factors: [], why: "" };
    const info = classifyMiss(l.cat, ev?.status ?? "", hs, as, base, null);
    return { key: l.key, label: `${l.home} — ${l.away} · ${l.label}`, tag: info.tagLabel, why: info.why, lesson: `Вид ставки «${CAT_RU[l.cat]} · ${MARKET_NAME[l.market]}» получил более низкий приоритет при отборе следующих экспрессов.` };
  });
}

export { sortExpressesByLostLeg } from "./expressOrder";

export function expressStats(all: Express[], factors: ExpressStats["factors"]): ExpressStats {
  const done = all.filter((x) => x.status === "won" || x.status === "lost");
  const settled = all.filter((x) => x.status !== "pending");
  const legs = done.flatMap((x) => x.legs).filter((l) => l.status === "won" || l.status === "lost");
  return {
    n: done.length,
    won: done.filter((x) => x.status === "won").length,
    lost: done.filter((x) => x.status === "lost").length,
    pending: all.filter((x) => x.status === "pending").length,
    expected: done.length ? done.reduce((s, x) => s + x.p, 0) / done.length : null,
    legs: { n: legs.length, won: legs.filter((l) => l.status === "won").length },
    // Статистика — это полный архив, а не только 12 последних карточек.
    // Возвраты тоже показываем в архиве, но не включаем их в won/lost.
    last: [...settled].sort(
      (a, b) =>
        (b.settledAt ?? b.createdAt) - (a.settledAt ?? a.createdAt) ||
        b.createdAt - a.createdAt ||
        a.id.localeCompare(b.id),
    ),
    factors: factors.filter((f) => f.n >= 3).slice(0, 8),
  };
}

