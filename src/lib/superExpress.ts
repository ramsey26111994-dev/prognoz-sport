import { buildExpresses, expressSelectionAllowed, type ExpressBuildAttempt, type ExpressEvent } from "./express";
import { isExpressKind, isStalePendingExpress } from "./expressOrder";
import type { Express, ExpressStats, Market } from "./types";

export const SUPER_EXPRESS_LEGS = 5;
export const SUPER_LUCK_MIN_LEGS = 4;
export const SUPER_LUCK_MAX_LEGS = 6;
export const SUPER_LUCK_MIN_COMBINED_ODDS = 8;
export const SUPER_LUCK_LEG_COUNTS = [SUPER_LUCK_MIN_LEGS, 5, SUPER_LUCK_MAX_LEGS];
export const SUPER_EXPRESS_KINDS = ["super-confident", "super-luck"] as const;
export type SuperExpressKind = (typeof SUPER_EXPRESS_KINDS)[number];

/** Только рынки, которые пользователь явно запросил для этого прохода.
 * Фильтр также применяется к внутренним recs, чтобы углы/форы не вернулись
 * через другой путь кандидатов. */
export const SUPER_LUCK_ALLOWED_SELECTIONS: Partial<Record<Market, readonly string[]>> = {
  ml: ["1", "2"],
  dc: ["1X", "X2"],
  total: ["over", "under"],
};

export interface SuperExpressRule {
  label: string;
  description: string;
  /** Minimum individual odds for confident. Luck uses zero only as a technical
   * floor; its real-positive-odds guard and combined product are the actual rule. */
  minOdds?: number;
  averageOdds?: { target: number; tolerance: number };
  legCounts?: number[];
  minCombinedOdds?: number;
  allowedSelections?: Partial<Record<Market, readonly string[]>>;
}

/**
 * Coefficients for confident are rules for the individual legs. Luck is a
 * different contract: 4–6 unique events and a real combined odds product of
 * at least 8. The UI shows both values so the meaning cannot be hidden.
 */
export const SUPER_EXPRESS_RULES: Record<SuperExpressKind, SuperExpressRule> = {
  "super-confident": {
    label: "Уверенный",
    description: "5 событий · средний кф ног около 1,50",
    minOdds: 1.25,
    averageOdds: { target: 1.5, tolerance: 0.15 },
  },
  "super-luck": {
    label: "На удачу",
    description: "4–6 событий · общий кф от 8,00",
    minOdds: 0,
    legCounts: SUPER_LUCK_LEG_COUNTS,
    minCombinedOdds: SUPER_LUCK_MIN_COMBINED_ODDS,
    allowedSelections: SUPER_LUCK_ALLOWED_SELECTIONS,
  },
};

/** Last-resort fallback for confident only. Luck never relaxes its combined
 * odds or market guards; its stages may relax probability/source quality only. */
const SUPER_RELAXED_RULES: Partial<Record<SuperExpressKind, SuperExpressRule>> = {
  "super-confident": {
    ...SUPER_EXPRESS_RULES["super-confident"],
    minOdds: 1.2,
    averageOdds: { target: 1.5, tolerance: 0.5 },
  },
};

interface SuperStage {
  name: string;
  minLegP: number;
  combinedThresholds: number[];
  allowWeakSources?: boolean;
  rule?: SuperExpressRule;
}

/**
 * Сначала пробуем уверенные исходы. Если их недостаточно, этапы последовательно
 * опускают порог и только затем разрешают слабые источники. Real odds, точный
 * market filter и guard uncertain остаются обязательными на каждом этапе.
 */
const SUPER_STAGES: Record<SuperExpressKind, SuperStage[]> = {
  "super-confident": [
    { name: "confident", minLegP: 0.8, combinedThresholds: [0.3] },
    { name: "confident-soft", minLegP: 0.75, combinedThresholds: [0.24] },
    { name: "confident-fallback", minLegP: 0.68, combinedThresholds: [0.18], allowWeakSources: true },
    {
      name: "confident-relaxed",
      minLegP: 0.5,
      combinedThresholds: [0.05],
      allowWeakSources: true,
      rule: SUPER_RELAXED_RULES["super-confident"],
    },
  ],
  "super-luck": [
    { name: "luck", minLegP: 0.8, combinedThresholds: [0.25] },
    { name: "luck-soft", minLegP: 0.75, combinedThresholds: [0.2] },
    { name: "luck-fallback", minLegP: 0.68, combinedThresholds: [0.15], allowWeakSources: true },
    { name: "luck-relaxed", minLegP: 0.5, combinedThresholds: [0.05], allowWeakSources: true },
  ],
};

export interface SuperExpressBuildInput {
  kind: SuperExpressKind;
  have: Express[];
  events: ExpressEvent[];
  now: number;
  day: number;
  dayEnd: number;
  factors: ExpressStats["factors"];
  canonicalKey?: (key: string) => string;
}

export interface SuperExpressBuildResult {
  kind: SuperExpressKind;
  existing: Express[];
  /** Invalid pending card replaced by generated[0], if any. It is never a
   * settled card or a card with a started/settled leg. */
  replacement?: Express;
  generated: Express[];
  attempts: ExpressBuildAttempt[];
  ready: boolean;
  reason?: string;
  stage?: string;
}

export interface SuperExpressBatchResult {
  existing: Express[];
  replaced: Express[];
  generated: Express[];
  targetCards: Express[];
  attempts: ExpressBuildAttempt[];
  ready: boolean;
  reason?: string;
  byKind: Record<SuperExpressKind, SuperExpressBuildResult>;
}

const identity = (key: string) => key;

function ruleForStage(kind: SuperExpressKind, stageName?: string): SuperExpressRule {
  const stage = SUPER_STAGES[kind].find((item) => item.name === stageName);
  return stage?.rule ?? SUPER_EXPRESS_RULES[kind];
}

function combinedOdds(legs: Express["legs"]): number {
  return legs.reduce((value, leg) => value * leg.odds, 1);
}

/** Проверяет состав и правило подходящего этапа. Для luck важен не минимум
 * отдельной ноги, а именно произведение реальных коэффициентов. */
export function validSuperExpress(
  card: Express,
  kind: SuperExpressKind,
  canonicalKey: (key: string) => string = identity,
): boolean {
  if (!isExpressKind(card, kind) || card.legs.length === 0) return false;
  const keys = card.legs.map((leg) => canonicalKey(leg.key));
  if (new Set(keys).size !== card.legs.length) return false;
  if (card.legs.some((leg) => !leg.real || !Number.isFinite(leg.odds) || leg.odds <= 0)) return false;
  const rule = ruleForStage(kind, card.selectionStage);
  if (kind === "super-confident") {
    if (card.legs.length !== SUPER_EXPRESS_LEGS) return false;
    if (card.legs.some((leg) => rule.minOdds != null && leg.odds < rule.minOdds - 1e-9)) return false;
    const average = card.legs.reduce((sum, leg) => sum + leg.odds, 0) / card.legs.length;
    const target = rule.averageOdds!;
    return Math.abs(average - target.target) <= target.tolerance + 1e-9;
  }
  if (card.legs.length < SUPER_LUCK_MIN_LEGS || card.legs.length > SUPER_LUCK_MAX_LEGS) return false;
  if (card.legs.some((leg) => !expressSelectionAllowed(leg, SUPER_LUCK_ALLOWED_SELECTIONS))) return false;
  const product = combinedOdds(card.legs);
  if (!Number.isFinite(product) || product + 1e-9 < SUPER_LUCK_MIN_COMBINED_ODDS) return false;
  // Не даём сохранить старую несовместимую сводку вместе с новыми ногами.
  return Number.isFinite(card.odds) && card.odds + 1e-9 >= SUPER_LUCK_MIN_COMBINED_ODDS;
}

function isReplaceableInvalidLuck(card: Express, now: number, canonicalKey: (key: string) => string): boolean {
  if (card.kind !== "super-luck" || card.status !== "pending" || card.settledAt != null) return false;
  if (validSuperExpress(card, "super-luck", canonicalKey)) return false;
  // Перезапись возможна только до старта и пока все ноги ещё pending. Иначе
  // в строке уже есть результат, который нельзя незаметно потерять.
  return card.legs.every((leg) => leg.status === "pending" && leg.ts > now);
}

function findReplaceableInvalidLuck(
  have: Express[],
  day: number,
  now: number,
  canonicalKey: (key: string) => string,
): Express | undefined {
  const cards = have.filter((card) =>
    card.day === day && isExpressKind(card, "super-luck") && !isStalePendingExpress(card, now),
  );
  if (cards.length !== 1) return undefined;
  return isReplaceableInvalidLuck(cards[0], now, canonicalKey) ? cards[0] : undefined;
}

/** Строит не более одной карточки выбранного типа на целевой МСК-день. */
export function buildSuperExpress(input: SuperExpressBuildInput): SuperExpressBuildResult {
  const { kind, events, now, day, dayEnd, factors } = input;
  const have = input.have;
  const canonicalKey = input.canonicalKey ?? identity;
  const existing = have.filter((card) =>
    card.day === day && isExpressKind(card, kind) && !isStalePendingExpress(card, now),
  );
  const validExisting = existing.length === 1 && validSuperExpress(existing[0], kind, canonicalKey);
  const replacement = kind === "super-luck" && existing.length === 1 && !validExisting
    ? findReplaceableInvalidLuck(have, day, now, canonicalKey)
    : undefined;
  if (existing.length > 0 && !replacement) {
    const ready = validExisting;
    return {
      kind,
      existing,
      generated: [],
      attempts: [],
      ready,
      reason: ready ? undefined : existing.length > 1 ? "duplicate-existing" : "invalid-existing",
    };
  }

  // Invalid pending luck is removed only from the construction pool. Its row
  // is updated by the caller after a fresh ready dry-run; settled history is
  // never included in this path.
  const buildHave = replacement ? have.filter((card) => card.id !== replacement.id) : have;
  const attempts: ExpressBuildAttempt[] = [];
  for (const stage of SUPER_STAGES[kind]) {
    const rule = stage.rule ?? SUPER_EXPRESS_RULES[kind];
    const result = buildExpresses(buildHave, events, now, day, dayEnd, factors, stage.minLegP, {
      includeAllMarkets: true,
      includeInternalHighConfidence: true,
      ...(rule.minOdds != null ? { minOdds: rule.minOdds } : {}),
      ...(rule.averageOdds ? { averageOdds: rule.averageOdds } : {}),
      ...(rule.legCounts ? { legCounts: rule.legCounts } : {}),
      ...(rule.minCombinedOdds != null ? { minCombinedOdds: rule.minCombinedOdds } : {}),
      ...(rule.allowedSelections ? { allowedSelections: rule.allowedSelections } : {}),
      targetTotal: 1,
      kind,
      ...(kind === "super-confident" ? { legCount: SUPER_EXPRESS_LEGS } : {}),
      canonicalKey,
      combinedThresholds: stage.combinedThresholds,
      allowWeakSources: stage.allowWeakSources === true,
      selectionStage: stage.name,
      onAttempt: (attempt) => attempts.push({ ...attempt, stage: stage.name }),
    });
    let generated = result.filter((card) => validSuperExpress(card, kind, canonicalKey));
    if (replacement && generated.length === 1) {
      // Сохраняем id строки, а не создаём второй pendingCard того же типа.
      generated = [{ ...generated[0], id: replacement.id }];
    }
    if (generated.length === 1) {
      return { kind, existing, replacement, generated, attempts, ready: true, stage: stage.name };
    }
  }
  return {
    kind,
    existing,
    replacement,
    generated: [],
    attempts,
    ready: false,
    reason: existing.length > 1 ? "duplicate-existing" : existing.length === 1 && !replacement ? "invalid-existing" : "insufficient-candidates",
  };
}

/**
 * Строит оба типа последовательно. Второй тип видит ноги первого, поэтому
 * внутри новогоднего блока события не дублируются. Обычные экспрессы дня в
 * этой коллекции не участвуют и их генерация не меняется.
 */
export function buildSuperBatch(
  have: Express[],
  events: ExpressEvent[],
  now: number,
  day: number,
  dayEnd: number,
  factors: ExpressStats["factors"],
  canonicalKey: (key: string) => string = identity,
): SuperExpressBatchResult {
  let working = [...have];
  const existing: Express[] = [];
  const replaced: Express[] = [];
  const generated: Express[] = [];
  const attempts: ExpressBuildAttempt[] = [];
  const byKind = {} as Record<SuperExpressKind, SuperExpressBuildResult>;
  // Invalid luck must not reserve its events while confident is built. The
  // luck build itself still receives the original row and performs the same
  // guarded replacement check.
  const luckReplacement = findReplaceableInvalidLuck(have, day, now, canonicalKey);
  for (const kind of SUPER_EXPRESS_KINDS) {
    const buildHave = kind === "super-confident" && luckReplacement
      ? working.filter((card) => card.id !== luckReplacement.id)
      : working;
    const result = buildSuperExpress({ kind, have: buildHave, events, now, day, dayEnd, factors, canonicalKey });
    byKind[kind] = result;
    attempts.push(...result.attempts);
    const didReplace = Boolean(result.replacement && result.generated.length === 1);
    if (didReplace && result.replacement) {
      replaced.push(result.replacement);
      existing.push(...result.existing.filter((card) => card.id !== result.replacement!.id));
      working = working.filter((card) => card.id !== result.replacement!.id);
    } else {
      existing.push(...result.existing);
    }
    if (result.generated.length === 1) {
      generated.push(...result.generated);
      working.push(...result.generated);
    }
  }
  const targetCards = [...existing, ...generated];
  const ready = SUPER_EXPRESS_KINDS.every((kind) => {
    const cards = targetCards.filter((card) => card.day === day && isExpressKind(card, kind));
    return cards.length === 1 && validSuperExpress(cards[0], kind, canonicalKey);
  });
  const firstNotReady = SUPER_EXPRESS_KINDS.map((kind) => byKind[kind]).find((result) => !result.ready);
  return {
    existing,
    replaced,
    generated,
    targetCards,
    attempts,
    ready,
    reason: ready ? undefined : firstNotReady?.reason ?? "insufficient-candidates",
    byKind,
  };
}
