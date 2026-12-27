import type { Enrich, Odds, SourceTag } from "./types";

/** True only when at least one usable bookmaker row is present. */
export function hasOddsLines(value: Odds | null | undefined): boolean {
  return Boolean(
    value &&
      [value.books, value.ot, value.dc, value.btts, value.totals, value.hcps].some(
        (list) => Array.isArray(list) && list.length > 0,
      ),
  );
}

/**
 * Объединяет линии разных агрегаторов, не смешивая рынки одной конторы.
 * При повторном bookmaker/market оставляем вариант с более высоким приоритетом.
 */
export function mergeOdds(...parts: (Odds | null | undefined)[]): Odds | null {
  const present = parts.filter((part): part is Odds => Boolean(part));
  if (!present.length) return null;

  const out: Odds = { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] };
  const bookKey = (book: string) => {
    const value = book.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (value.includes("bet365")) return "bet365";
    if (value.includes("pinnacle")) return "pinnacle";
    if (value.includes("betfair")) return "betfair";
    if (value.includes("draftkings")) return "draftkings";
    if (value.includes("fanduel")) return "fanduel";
    if (value.includes("williamhill")) return "williamhill";
    if (value.includes("fonbet")) return "fonbet";
    if (value.includes("1xbet")) return "1xbet";
    return value;
  };
  const add = <T extends { book: string; prio: number }>(list: T[], item: T, key: (x: T) => string) => {
    const k = key(item);
    const at = list.findIndex((x) => key(x) === k);
    if (at < 0) list.push(item);
    else if (item.prio < list[at].prio) list[at] = item;
  };
  const bookIdentity = (x: { book: string }) => bookKey(x.book);

  for (const part of present) {
    for (const item of part.books ?? []) add(out.books, item, (x) => `${bookIdentity(x)}:${x.d == null ? 2 : 3}`);
    for (const item of part.ot ?? []) add(out.ot, item, bookIdentity);
    for (const item of part.dc ?? []) add(out.dc, item, bookIdentity);
    for (const item of part.btts ?? []) add(out.btts, item, bookIdentity);
    for (const item of part.totals ?? []) add(out.totals, item, (x) => `${bookIdentity(x)}:${x.unit ?? ""}:${x.line}`);
    for (const item of part.hcps ?? []) add(out.hcps, item, (x) => `${bookIdentity(x)}:${x.unit ?? ""}:${x.line}`);
  }

  out.books.sort((a, b) => a.prio - b.prio);
  out.ot.sort((a, b) => a.prio - b.prio);
  out.dc.sort((a, b) => a.prio - b.prio);
  out.btts.sort((a, b) => a.prio - b.prio);
  out.totals.sort((a, b) => a.prio - b.prio || a.line - b.line);
  out.hcps.sort((a, b) => a.prio - b.prio || Math.abs(a.line) - Math.abs(b.line));
  if (!hasOddsLines(out)) return null;

  const names = [...new Set(present.map((part) => part.source?.name).filter((name): name is string => Boolean(name)))];
  const statuses = new Set<SourceTag["status"]>();
  for (const part of present) if (part.source) statuses.add(part.source.status);
  if (names.length === 1 && (present.length === 1 || statuses.size === 1)) {
    out.source = present.find((part) => part.source?.name === names[0])?.source;
  } else if (names.length) {
    out.source = {
      name: names.join(" + "),
      status: statuses.size === 1 ? [...statuses][0]! : "ok",
      note: "Объединены предматчевые линии агрегаторов; коэффициенты принадлежат указанным букмекерам",
    };
  }
  return out;
}

/**
 * Display line for an enrichment. New records already contain the combined
 * `odds`; older/partial records may only have the separate SportScore field.
 * Avoid merging an already combined source twice (which would duplicate its
 * attribution name). Older/partial records may keep OddsPapi separately too.
 */
export function eventDisplayOdds(
  en?: Pick<Enrich, "odds" | "sportScoreOdds" | "oddspapiOdds" | "oddsChecks"> | null,
): Odds | null {
  const alreadyCombined = Boolean(
    (en?.odds?.source?.name?.includes("SportScore") ||
      (!en?.sportScoreOdds &&
        en?.oddsChecks?.some((check) => check.name.startsWith("SportScore · котировки") && check.status === "ok"))) &&
      (!en?.oddspapiOdds || en?.odds?.source?.name?.includes("OddsPapi")),
  );
  return alreadyCombined ? (en?.odds ?? null) : mergeOdds(en?.odds, en?.sportScoreOdds, en?.oddspapiOdds);
}
