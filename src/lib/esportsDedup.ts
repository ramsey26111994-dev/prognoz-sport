import type { EvFull } from "./types";
import { norm } from "./http";

const MINUTE = 60_000;
const LEGACY_STATE_CHANGE_WINDOW = 20 * MINUTE;
const LEGACY_SCORE_WINDOW = 5 * MINUTE;

/** The small subset of prediction metadata needed to choose a lossless canonical row. */
export interface EsportsPredictionIdentity {
  eventKey: string;
  status: string;
  retro?: boolean;
  published?: boolean;
  /** market + selection + line + unit; used to detect conflicting forecasts. */
  pickIdentity?: string;
}

export interface EsportsDedupResult {
  /** One event per accepted group; duplicate groups contain merged event data. */
  canonical: EvFull[];
  /** duplicate event key -> canonical event key */
  aliases: Map<string, string>;
  /** groups which were deliberately left separate because forecasts conflict */
  ambiguous: string[];
}

const stateRank = (state: EvFull["state"]): number => {
  if (state === "off") return 3;
  if (state === "post") return 2;
  if (state === "in") return 1;
  return 0;
};

const completeScore = (event: EvFull): boolean => event.hs != null && event.as != null;
const scoreTotal = (event: EvFull): number => (event.hs ?? -1) + (event.as ?? -1);
const gameKey = (event: EvFull): string => norm(event.game ?? event.sport);
const matchId = (event: EvFull): string | undefined => {
  const raw = event.esportsMatchId?.trim();
  if (!raw) return undefined;
  // Accept both the internal ID and the provider's Match:ID_…/URL form.
  // Namespace the result so equal strings from different providers can never
  // accidentally become authoritative identities for one another.
  let value = raw.replace(/^Match(?::|%3A)/i, "").trim();
  const family = sourceFamily(event.source);
  if (family && value.toLowerCase().startsWith(`${family}:`)) value = value.slice(family.length + 1);
  const pageId = value.match(/Match(?::|%3A)(ID_[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*)/i);
  if (pageId) value = pageId[1];
  return value ? (family ? `${family}:${value}` : value) : undefined;
};

function sourceFamily(source: string): string {
  const value = norm(source);
  // Prefer the leading provider name: fallback labels often mention the other
  // provider in their human-readable description.
  if (value.startsWith("liquipedia")) return "liquipedia";
  if (value.startsWith("leaguepedia")) return "leaguepedia";
  if (value.startsWith("opendota")) return "opendota";
  if (value.includes("leaguepedia")) return "leaguepedia";
  if (value.includes("liquipedia")) return "liquipedia";
  if (value.includes("opendota")) return "opendota";
  return value;
}

/** 1 for the same orientation, -1 for reversed home/away, 0 for different teams. */
function teamOrientation(a: EvFull, b: EvFull): 1 | -1 | 0 {
  const ah = norm(a.home);
  const aa = norm(a.away);
  const bh = norm(b.home);
  const ba = norm(b.away);
  if (!ah || !aa || !bh || !ba) return 0;
  if (ah === bh && aa === ba) return 1;
  if (ah === ba && aa === bh) return -1;
  return 0;
}

function orientedScore(event: EvFull, orientation: 1 | -1): [number | null, number | null] {
  return orientation === 1 ? [event.hs, event.as] : [event.as, event.hs];
}

function scoresCompatible(a: EvFull, b: EvFull, orientation: 1 | -1): boolean {
  if (!completeScore(a) || !completeScore(b)) return true;
  const [ah, aa] = orientedScore(a, orientation);
  const [bh, ba] = orientedScore(b, orientation);
  return ah === bh && aa === ba;
}

function boCompatible(a: EvFull, b: EvFull): boolean {
  return a.bo == null || b.bo == null || a.bo === b.bo;
}

function boEqual(a: EvFull, b: EvFull): boolean {
  return a.bo != null && b.bo != null ? a.bo === b.bo : a.bo == null && b.bo == null;
}

const cancelledStatus = (event: EvFull): boolean =>
  event.state === "off" || (event.state === "post" && /^(?:Отказ|Неявка|Тех)/i.test(event.status ?? ""));

function terminalStatusCompatible(a: EvFull, b: EvFull): boolean {
  const aTerminal = a.state === "post" || a.state === "off";
  const bTerminal = b.state === "post" || b.state === "off";
  // A normal final score and a cancellation/forfeit are contradictory, even
  // when a provider reused an ID or two feeds disagree about the status.
  return !(aTerminal && bTerminal && cancelledStatus(a) !== cancelledStatus(b));
}

function isProgression(a: EvFull, b: EvFull): boolean {
  const rankA = stateRank(a.state);
  const rankB = stateRank(b.state);
  if (rankA === rankB) return false;
  const [lower, higher] = rankA < rankB ? [a, b] : [b, a];
  return (lower.state === "pre" && higher.state !== "pre") ||
    (lower.state === "in" && (higher.state === "post" || higher.state === "off"));
}

function sameLeague(a: EvFull, b: EvFull): boolean {
  const left = norm(a.league);
  const right = norm(b.league);
  return Boolean(left && right && left === right);
}

/**
 * Whether two rows can safely represent the same esports fixture.
 *
 * A provider match ID is authoritative only inside the same provider and with
 * compatible teams. Different IDs always fail closed. Legacy rows without an
 * ID need the same game, exact normalized teams and tournament, a nearby start,
 * compatible Bo/score, and either a state transition or strong score evidence.
 * In particular, two upcoming rows with only similar names are never merged.
 */
export function esportsEventsMatch(a: EvFull, b: EvFull): boolean {
  if (a.kind !== "esport" || b.kind !== "esport") return false;
  if (gameKey(a) !== gameKey(b) || !gameKey(a)) return false;
  if (!Number.isFinite(a.ts) || !Number.isFinite(b.ts)) return false;

  const orientation = teamOrientation(a, b);
  if (!orientation) return false;
  if (!boCompatible(a, b)) return false;
  if (!scoresCompatible(a, b, orientation)) return false;
  if (!terminalStatusCompatible(a, b)) return false;

  const aId = matchId(a);
  const bId = matchId(b);
  const aFamily = sourceFamily(a.source);
  const bFamily = sourceFamily(b.source);
  const sameSource = Boolean(aFamily && bFamily && aFamily === bFamily);
  if (aId && bId && sameSource) return aId === bId;
  // Different provider namespaces are not conflicting ids: a completed
  // cross-source row can still be aligned by the strict evidence below.
  // A single id never makes an ambiguous upcoming pair safe.
  if (!sameLeague(a, b)) return false;
  const delta = Math.abs(a.ts - b.ts);
  const bothPost = a.state === "post" && b.state === "post";
  const scoreEvidence = delta <= LEGACY_SCORE_WINDOW &&
    ((completeScore(a) !== completeScore(b) && a.state !== "pre" && b.state !== "pre") ||
      (bothPost && completeScore(a) && completeScore(b) && boEqual(a, b)));
  const sameTime = delta === 0 && sameSource &&
    (a.key === b.key || (boEqual(a, b) && completeScore(a) && completeScore(b)));
  const stateChange = delta <= LEGACY_STATE_CHANGE_WINDOW && sameSource && boEqual(a, b) && isProgression(a, b);
  const legacyMatch = sameSource && (sameTime || stateChange || scoreEvidence);

  // OpenDota and Liquipedia do not share an ID namespace. Only a close,
  // completed, identical score and Bo pair is sufficient cross-source evidence.
  const crossSourceHistorical = !sameSource && bothPost && completeScore(a) && completeScore(b) &&
    delta <= LEGACY_SCORE_WINDOW && boEqual(a, b);
  return legacyMatch || crossSourceHistorical;
}

const predictionStatusRank = (status: string | undefined): number => {
  if (status === "pending") return 4;
  if (status === "won" || status === "lost") return 3;
  if (status === "void") return 2;
  return 1;
};

const sourceRank = (source: string): number => {
  const family = sourceFamily(source);
  if (family === "liquipedia") return 4;
  if (family === "opendota") return 3;
  if (family === "leaguepedia") return 2;
  return 1;
};

function compareCanonical(a: EvFull, b: EvFull, predictions: Map<string, EsportsPredictionIdentity>): number {
  const ap = predictions.get(a.key);
  const bp = predictions.get(b.key);
  // A concrete result must not be hidden by a stale pending/void duplicate.
  // Only after that do we prefer the original, non-retro forecast.
  const outcomeClass = (row?: EsportsPredictionIdentity): number => {
    if (!row) return 4;
    if (row.status === "won" || row.status === "lost") return 0;
    if (row.status === "pending") return 1;
    if (row.status === "void") return 2;
    return 3;
  };
  const aOutcome = outcomeClass(ap);
  const bOutcome = outcomeClass(bp);
  if (aOutcome !== bOutcome) return aOutcome - bOutcome;
  const predictionClass = (row?: EsportsPredictionIdentity): number => row ? (row.retro ? 1 : 0) : 2;
  const aClass = predictionClass(ap);
  const bClass = predictionClass(bp);
  if (aClass !== bClass) return aClass - bClass;
  const fields: [number, number][] = [
    [ap?.published ? 1 : 0, bp?.published ? 1 : 0],
    [predictionStatusRank(ap?.status), predictionStatusRank(bp?.status)],
    [stateRank(a.state), stateRank(b.state)],
    [completeScore(a) ? 1 : 0, completeScore(b) ? 1 : 0],
    [sourceRank(a.source), sourceRank(b.source)],
  ];
  for (const [av, bv] of fields) if (av !== bv) return bv - av;
  return a.key.localeCompare(b.key);
}

interface PickIdentityParts {
  market: string;
  sel: string;
  line: string;
  unit: string;
}

function parsePickIdentity(raw: string): PickIdentityParts | null {
  const parts = raw.split(":");
  if (parts.length !== 4) return null;
  const [market, sel, rawLine, rawUnit] = parts;
  if (!market || !sel) return null;
  const numericLine = Number(rawLine);
  const line = rawLine === "null" || rawLine === "" ? "null" : Number.isFinite(numericLine) ? String(numericLine) : rawLine;
  return { market, sel, line, unit: rawUnit || "null" };
}

/**
 * Compare the bet, not the provider's home/away column number. Liquipedia can
 * reverse the two teams between feeds; sel=2 then denotes a different team.
 * Handicap lines already use the backed team's sign in `settle()`, so the line
 * stays unchanged while the team subject is normalized.
 */
function forecastIdentity(row: EsportsPredictionIdentity, event: EvFull): string | undefined {
  const raw = row.pickIdentity;
  if (!raw) return undefined;
  const parsed = parsePickIdentity(raw);
  const home = norm(event.home);
  const away = norm(event.away);
  if (!parsed || !home || !away) return `${raw}@${home}|${away}`;
  const { market, sel, line, unit } = parsed;
  let subject = sel;
  const team = (side: "home" | "away"): string => `team:${side === "home" ? home : away}`;
  if ((market === "ml" || market === "hcp") && (sel === "1" || sel === "2")) {
    subject = team(sel === "1" ? "home" : "away");
  } else if (market === "dc") {
    if (sel === "1") subject = team("home");
    else if (sel === "2") subject = team("away");
    else if (sel === "1X") subject = `team-or-draw:${home}`;
    else if (sel === "X2") subject = `team-or-draw:${away}`;
    else if (sel === "X") subject = "draw";
    else subject = `${sel}@${home}|${away}`;
  } else if (market !== "total" && market !== "btts") {
    // Unknown markets are not assumed to be orientation-invariant.
    subject = `${sel}@${home}|${away}`;
  }
  return `${market}:${subject}:${line}:${unit}`;
}

function hasConflictingForecasts(group: EvFull[], predictions: Map<string, EsportsPredictionIdentity>): boolean {
  const rows = group.flatMap((event) => {
    const row = predictions.get(event.key);
    return row ? [{ row, event }] : [];
  });
  const identities = new Set(
    rows.map(({ row, event }) => forecastIdentity(row, event)).filter((value): value is string => Boolean(value)),
  );
  // Retro rows are still forecasts: never silently discard a different bet or
  // opposite settled outcome merely because it carries the retro flag.
  if (rows.length > 1 && identities.size > 1) return true;
  if (rows.some(({ row, event }) =>
    (row.status === "won" || row.status === "lost") &&
    (event.state !== "post" || cancelledStatus(event) || !completeScore(event)),
  )) return true;
  const outcomes = new Set(
    rows.map(({ row }) => row.status).filter((status) => status === "won" || status === "lost"),
  );
  return outcomes.size > 1;
}

/** Merge only event state/metadata into the selected key; never mutate a prediction. */
function mergeGroup(canonical: EvFull, group: EvFull[], hasPrediction: boolean): EvFull {
  let merged = canonical;
  for (const other of group) {
    if (other.key === merged.key) continue;
    const orientation = teamOrientation(merged, other) || 1;
    const targetRank = stateRank(merged.state);
    const otherRank = stateRank(other.state);
    const targetComplete = completeScore(merged);
    const otherComplete = completeScore(other);
    const [otherHs, otherAs] = orientedScore(other, orientation);
    const [mergedHs, mergedAs] = orientedScore(merged, orientation);
    const adoptState = otherRank > targetRank ||
      (otherRank === targetRank && otherComplete && !targetComplete) ||
      (otherRank === targetRank && otherComplete && targetComplete && otherHs! + otherAs! > mergedHs! + mergedAs!);
    const nextState = adoptState ? other.state : merged.state;
    let hs = merged.hs;
    let as = merged.as;
    if (otherComplete && (adoptState || !targetComplete)) {
      hs = otherHs;
      as = otherAs;
    }
    const nextTs = hasPrediction ? merged.ts : adoptState ? other.ts : merged.ts;
    const finishedAt = nextState === "post" || nextState === "off"
      ? merged.finishedAt ?? other.finishedAt ?? (adoptState ? other.ts : merged.ts)
      : merged.finishedAt;
    const nextStatus = (adoptState ? other.status : merged.status) || merged.status || other.status;
    merged = {
      ...merged,
      state: nextState,
      hs,
      as,
      ts: nextTs,
      finishedAt,
      bo: merged.bo ?? other.bo,
      esportsMatchId: merged.esportsMatchId ?? other.esportsMatchId,
      homeAbbr: merged.homeAbbr || other.homeAbbr,
      awayAbbr: merged.awayAbbr || other.awayAbbr,
      country: merged.country || other.country,
      leagueKey: merged.leagueKey || other.leagueKey,
      prio: merged.prio ?? other.prio,
      homeLogo: merged.homeLogo ?? other.homeLogo,
      awayLogo: merged.awayLogo ?? other.awayLogo,
      homeFlag: merged.homeFlag ?? other.homeFlag,
      awayFlag: merged.awayFlag ?? other.awayFlag,
      homeCountry: merged.homeCountry ?? other.homeCountry,
      awayCountry: merged.awayCountry ?? other.awayCountry,
      colors: merged.colors ?? other.colors,
      surface: merged.surface ?? other.surface,
      periods: merged.periods ?? other.periods,
      rest: merged.rest ?? other.rest,
      line: merged.line ?? other.line,
      ranks: merged.ranks ?? other.ranks,
      ref: merged.ref ?? other.ref,
      ltaId: merged.ltaId ?? other.ltaId,
      sportScoreId: merged.sportScoreId ?? other.sportScoreId,
      sportScoreSlug: merged.sportScoreSlug ?? other.sportScoreSlug,
      sportScoreUrl: merged.sportScoreUrl ?? other.sportScoreUrl,
      oddspapiFixtureId: merged.oddspapiFixtureId ?? other.oddspapiFixtureId,
      pred: merged.pred ?? other.pred,
      noCalc: merged.noCalc ?? other.noCalc,
      noCalcNote: merged.noCalcNote ?? other.noCalcNote,
      fallbackNote: merged.fallbackNote ?? other.fallbackNote,
      status: nextState === "post" ? nextStatus || "Завершён" : nextState === "in" ? nextStatus || "Идёт" : nextStatus,
      reg: hs != null && as != null ? [hs, as] : merged.reg ?? other.reg ?? null,
    };
  }
  return merged;
}

/** Choose a state-safe representation when a feed repeats the same key. */
function preferRepresentation(current: EvFull, candidate: EvFull): boolean {
  // A normal final and a cancellation are contradictory even when one row has
  // a partial score. Never let score completeness bypass that guard.
  if ((current.state === "post" || current.state === "off") &&
      (candidate.state === "post" || candidate.state === "off") &&
      !terminalStatusCompatible(current, candidate)) return false;
  const currentRank = stateRank(current.state);
  const candidateRank = stateRank(candidate.state);
  if (currentRank !== candidateRank) {
    if (!terminalStatusCompatible(current, candidate)) return false;
    return candidateRank > currentRank;
  }
  const currentComplete = completeScore(current);
  const candidateComplete = completeScore(candidate);
  if (currentComplete !== candidateComplete) return candidateComplete;
  if (currentComplete && candidateComplete) {
    const orientation = teamOrientation(current, candidate);
    const compatible = !orientation || scoresCompatible(current, candidate, orientation);
    if (!compatible) {
      // Live scores may progress, but a terminal score conflict is not a
      // reason to replace the existing row with an arbitrary later array item.
      return current.state === "in" && candidate.state === "in" && scoreTotal(candidate) > scoreTotal(current);
    }
    if (scoreTotal(current) !== scoreTotal(candidate)) return scoreTotal(candidate) > scoreTotal(current);
  }
  // Same state and compatible score: the newer representation may carry
  // refreshed logos/metadata.
  return true;
}

/**
 * Conservatively deduplicate esports rows without deleting any source record.
 * Groups are formed only when a candidate matches every existing member; this
 * prevents A~B and B~C from transitively collapsing three distinct fixtures.
 */
export function dedupeEsportsEvents(
  events: EvFull[],
  predictionRows: EsportsPredictionIdentity[] = [],
): EsportsDedupResult {
  // A key can occur twice when an incoming feed is combined with the cache.
  // Do not let an older representation win merely because it was appended last.
  const byKey = new Map<string, EvFull>();
  for (const event of events) {
    const current = byKey.get(event.key);
    if (!current || preferRepresentation(current, event)) byKey.set(event.key, event);
  }
  const unique = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  const groups: EvFull[][] = [];
  for (const event of unique) {
    const matching = groups.filter((group) => group.every((member) => esportsEventsMatch(event, member)));
    if (matching.length === 1) matching[0].push(event);
    else groups.push([event]);
  }

  const predictions = new Map(predictionRows.map((row) => [row.eventKey, row]));
  const aliases = new Map<string, string>();
  const ambiguous = new Set<string>();
  const canonicalByKey = new Map<string, EvFull>();
  for (const group of groups) {
    if (group.length === 1) {
      canonicalByKey.set(group[0].key, group[0]);
      continue;
    }
    if (hasConflictingForecasts(group, predictions)) {
      for (const event of group) {
        ambiguous.add(event.key);
        canonicalByKey.set(event.key, event);
      }
      continue;
    }
    const canonical = [...group].sort((a, b) => compareCanonical(a, b, predictions))[0];
    const merged = mergeGroup(canonical, group, group.some((event) => predictions.has(event.key)));
    canonicalByKey.set(canonical.key, merged);
    for (const event of group) if (event.key !== canonical.key) aliases.set(event.key, canonical.key);
  }
  return {
    canonical: unique.filter((event) => canonicalByKey.has(event.key)).map((event) => canonicalByKey.get(event.key)!),
    aliases,
    ambiguous: [...ambiguous].sort(),
  };
}
