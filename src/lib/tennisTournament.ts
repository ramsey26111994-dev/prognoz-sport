import { norm } from "./http";

interface TennisTournamentIdentity {
  base: string;
  edition: string | null;
  discipline: "singles" | "doubles" | null;
  category: "women" | "men" | null;
}

const ignoredWords = new Set(["women", "men"]);
const genericTennisLabels = new Set(["tennis", "теннис"]);

/** A sport name is not enough to identify a tournament for alignment. */
export function isGenericTennisTournamentLabel(value: string): boolean {
  return genericTennisLabels.has(norm(value));
}

/**
 * SportScore and the tennis fallbacks do not always print the same label:
 * `M15 Bali 5` and `M15 Bali Singles`, or `W15 Antalya 13` and
 * `W15 Antalya Singles`. Compare the stable tournament identity, not the
 * display label. Edition numbers are only contradictory when both sides print
 * different ones; discipline/category conflicts always fail closed.
 */
function identity(value: string): TennisTournamentIdentity {
  // Parentheses often contain country/surface/indoor information. Everything
  // after the first comma is likewise display metadata in the provider labels.
  const basePart = value.replace(/\([^)]*\)/g, " ").split(",", 1)[0];
  const tokens = basePart
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-zа-яё0-9]+/i)
    .filter(Boolean)
    .map((token) => norm(token));
  const kept: string[] = [];
  let edition: string | null = null;
  let discipline: TennisTournamentIdentity["discipline"] = null;
  let category: TennisTournamentIdentity["category"] = null;
  for (const token of tokens) {
    if (/^\d{1,3}$/.test(token)) {
      edition ??= token;
      continue;
    }
    if (token === "singles" || token === "doubles") {
      discipline = token;
      continue;
    }
    if (ignoredWords.has(token)) {
      category = token as TennisTournamentIdentity["category"];
      continue;
    }
    kept.push(token);
  }
  return { base: kept.join(" "), edition, discipline, category };
}

/** Pure tennis-only label compatibility; callers still verify participants/time. */
export function tennisTournamentLabelsCompatible(aValue: string, bValue: string): boolean {
  if (isGenericTennisTournamentLabel(aValue) || isGenericTennisTournamentLabel(bValue)) return false;
  const a = identity(aValue);
  const b = identity(bValue);
  if (!a.base || !b.base || a.base !== b.base) return false;
  if (a.edition && b.edition && a.edition !== b.edition) return false;
  if (a.discipline && b.discipline && a.discipline !== b.discipline) return false;
  if (a.category && b.category && a.category !== b.category) return false;
  return true;
}
