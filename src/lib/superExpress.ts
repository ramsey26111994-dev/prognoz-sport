import { buildExpresses, type ExpressBuildAttempt, type ExpressEvent } from "./express";
import { isExpressKind, isStalePendingExpress } from "./expressOrder";
import type { Express, ExpressStats } from "./types";

export const SUPER_EXPRESS_LEGS = 5;
export const SUPER_EXPRESS_KINDS = ["super-confident", "super-luck"] as const;
export type SuperExpressKind = (typeof SUPER_EXPRESS_KINDS)[number];

export interface SuperExpressRule {
  label: string;
  description: string;
  minOdds: number;
  averageOdds?: { target: number; tolerance: number };
}

/**
 * Coefficients are rules for the individual legs, not for the product of all
 * five odds. The UI shows both the average/minimum leg odds and the final
 * combined odds so there is no hidden change of meaning.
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
    description: "5 событий · кф каждой ноги от 1,90",
    minOdds: 1.9,
  },
};

/** Последний fallback разрешён пользователем только для супер-экспрессов. */
const SUPER_RELAXED_RULES: Record<SuperExpressKind, SuperExpressRule> = {
  "super-confident": {
    ...SUPER_EXPRESS_RULES["super-confident"],
    minOdds: 1.2,
    averageOdds: { target: 1.5, tolerance: 0.5 },
  },
  "super-luck": {
    ...SUPER_EXPRESS_RULES["super-luck"],
    minOdds: 1.25,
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
 * опускают порог и только затем разрешают слабые источники. Real odds и guard
 * uncertain остаются обязательными на каждом этапе.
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
    {
      name: "luck-relaxed",
      minLegP: 0.5,
      combinedThresholds: [0.05],
      allowWeakSources: true,
      rule: SUPER_RELAXED_RULES["super-luck"],
    },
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
  generated: Express[];
  attempts: ExpressBuildAttempt[];
  ready: boolean;
  reason?: string;
  stage?: string;
}

export interface SuperExpressBatchResult {
  existing: Express[];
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

/** Проверяет пятиногий состав и правило коэффициентов подходящего этапа. */
export function validSuperExpress(
  card: Express,
  kind: SuperExpressKind,
  canonicalKey: (key: string) => string = identity,
): boolean {
  if (!isExpressKind(card, kind) || card.legs.length !== SUPER_EXPRESS_LEGS) return false;
  const keys = card.legs.map((leg) => canonicalKey(leg.key));
  if (new Set(keys).size !== SUPER_EXPRESS_LEGS) return false;
  if (card.legs.some((leg) => !leg.real || !Number.isFinite(leg.odds) || leg.odds <= 0)) return false;
  const rule = ruleForStage(kind, card.selectionStage);
  if (card.legs.some((leg) => leg.odds < rule.minOdds - 1e-9)) return false;
  if (kind === "super-luck") return true;
  const average = card.legs.reduce((sum, leg) => sum + leg.odds, 0) / card.legs.length;
  const target = rule.averageOdds!;
  return Math.abs(average - target.target) <= target.tolerance + 1e-9;
}

/** Строит не более одной карточки выбранного типа на целевой МСК-день. */
export function buildSuperExpress(input: SuperExpressBuildInput): SuperExpressBuildResult {
  const { kind, have, events, now, day, dayEnd, factors } = input;
  const canonicalKey = input.canonicalKey ?? identity;
  const existing = have.filter((card) =>
    card.day === day && isExpressKind(card, kind) && !isStalePendingExpress(card, now),
  );
  if (existing.length > 0) {
    const ready = existing.length === 1 && validSuperExpress(existing[0], kind, canonicalKey);
    return {
      kind,
      existing,
      generated: [],
      attempts: [],
      ready,
      reason: ready ? undefined : existing.length > 1 ? "duplicate-existing" : "invalid-existing",
    };
  }

  const attempts: ExpressBuildAttempt[] = [];
  for (const stage of SUPER_STAGES[kind]) {
    const rule = stage.rule ?? SUPER_EXPRESS_RULES[kind];
    const result = buildExpresses(have, events, now, day, dayEnd, factors, stage.minLegP, {
      includeAllMarkets: true,
      includeInternalHighConfidence: true,
      minOdds: rule.minOdds,
      ...(rule.averageOdds ? { averageOdds: rule.averageOdds } : {}),
      targetTotal: 1,
      kind,
      legCount: SUPER_EXPRESS_LEGS,
      canonicalKey,
      combinedThresholds: stage.combinedThresholds,
      allowWeakSources: stage.allowWeakSources === true,
      selectionStage: stage.name,
      onAttempt: (attempt) => attempts.push({ ...attempt, stage: stage.name }),
    });
    const generated = result.filter((card) => validSuperExpress(card, kind, canonicalKey));
    if (generated.length === 1) {
      return { kind, existing, generated, attempts, ready: true, stage: stage.name };
    }
  }
  return {
    kind,
    existing,
    generated: [],
    attempts,
    ready: false,
    reason: "insufficient-candidates",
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
  const working = [...have];
  const existing: Express[] = [];
  const generated: Express[] = [];
  const attempts: ExpressBuildAttempt[] = [];
  const byKind = {} as Record<SuperExpressKind, SuperExpressBuildResult>;
  for (const kind of SUPER_EXPRESS_KINDS) {
    const result = buildSuperExpress({ kind, have: working, events, now, day, dayEnd, factors, canonicalKey });
    byKind[kind] = result;
    existing.push(...result.existing);
    attempts.push(...result.attempts);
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
    generated,
    targetCards,
    attempts,
    ready,
    reason: ready ? undefined : firstNotReady?.reason ?? "insufficient-candidates",
    byKind,
  };
}
