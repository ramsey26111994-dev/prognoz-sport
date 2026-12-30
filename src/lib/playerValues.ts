import assetJson from "@/data/transfermarkt-values.json";
import { KIT_ENTRIES, kitNameVariants, normalizeKitName } from "./kits";

/**
 * Transfermarkt market values for footballers, resolved server-side and
 * attached to lineup players as a formatted label («€8m»).
 *
 * The data file is a filtered snapshot of the CC0 dataset
 * dcaribou/transfermarkt-datasets (players + latest valuations), regenerated
 * monthly by the `transfermarkt-values` GitHub workflow — see
 * scripts/build-transfermarkt-values.ts. Only clubs from the top-5 leagues
 * registry (src/lib/kits.ts) are kept, so the file stays small.
 *
 * Lineup sources give surnames mostly in Russian transliteration («Лено»,
 * «Гарсия»), sometimes truncated or with an initial («Родриго М.»). Matching
 * therefore runs inside the club's squad snapshot: transliterate the surname,
 * then exact / prefix / small-edit-distance match against Transfermarkt last
 * names, accepting only a unique best candidate. No confident match → no
 * price is shown (never a guessed one).
 */

export interface TmValuePlayer {
  /** Full display name in Transfermarkt spelling, e.g. "Bernd Leno". */
  n: string;
  /** Last name(s) in Transfermarkt spelling. */
  last: string;
  /** Latest market value in EUR. */
  v: number;
}

export interface TmValuesAsset {
  generatedAt: string | null;
  source: string;
  clubs: Record<string, TmValuePlayer[]>;
}

export const TM_VALUES: TmValuesAsset = assetJson as TmValuesAsset;
export const TM_VALUES_UPDATED = TM_VALUES.generatedAt;

const RU_TO_EN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i",
  й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y",
  ь: "", э: "e", ю: "yu", я: "ya",
};

/** «Лено» → "leno", «Гарсия» → "garsia" (EN Garcia is caught fuzzily), «Ндойе» → "ndoye". Cyrillic input only is converted. */
export function transliterateRuToEn(text: string): string {
  const chars = [...text.toLowerCase()];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    // Spanish-style «ия» ending is "ia", not "iya" (Гарсия → Garcia).
    if (chars[i] === "и" && chars[i + 1] === "я") {
      out += "ia";
      i++;
      continue;
    }
    out += RU_TO_EN[chars[i]] ?? chars[i];
  }
  return out;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Club keys (as stored in the asset) a team name from any source may resolve to. */
function clubKeyCandidates(teamName: string, asset: TmValuesAsset): string[] {
  const keys = new Set<string>();
  const variants = kitNameVariants(teamName);
  for (const v of variants) {
    keys.add(v);
    // Вне реестра варианты остаются кириллическими («ипсвич таун»): добавляем
    // латинскую транслитерацию, иначе нереестровый клуб не найдётся в снимке.
    if (/[\u0400-\u04FF]/.test(v)) {
      const latin = transliterateRuToEn(v);
      keys.add(latin);
      keys.add(latin.replace(/au/g, "ow")); // «таун» -> town
    }
  }
  // Полное название может быть длиннее реестрового алиаса («Ньюкасл Юнайтед»
  // vs «Ньюкасл»): пробуем также варианты без крайнего токена.
  for (const v of [...keys]) {
    const toks = v.split(" ").filter(Boolean);
    if (toks.length >= 2) {
      keys.add(toks.slice(0, -1).join(" "));
      keys.add(toks.slice(1).join(" "));
    }
  }
  const wanted = new Set(keys);
  for (const entry of KIT_ENTRIES) {
    if (entry[0] !== "football") continue;
    const aliases = entry.slice(4).map((a) => normalizeKitName(a));
    if (aliases.some((a) => wanted.has(a))) for (const a of aliases) keys.add(a);
  }
  const direct = [...keys].filter((k) => asset.clubs[k]);
  if (direct.length) return direct;
  // Fuzzy club fallback: token overlap between a candidate key and a stored club key.
  const tokenize = (s: string) => new Set(s.split(" ").filter(Boolean));
  let best: string | null = null;
  let bestScore = 0;
  for (const clubKey of Object.keys(asset.clubs)) {
    const ct = tokenize(clubKey);
    for (const candidate of keys) {
      const vt = tokenize(candidate);
      const inter = [...ct].filter((t) => vt.has(t)).length;
      if (!inter) continue;
      const score = inter / Math.max(ct.size, vt.size);
      if (clubKey.includes(candidate) || candidate.includes(clubKey)) {
        if (score > bestScore) { bestScore = score; best = clubKey; }
      }
    }
  }
  if (best) return [best];
  // Edit-distance fallback for clubs outside the kits registry: RU «Ипсвич»
  // transliterates to "ipsvich", stored TM key is "ipswitch town".
  const perKey = new Map<string, number>();
  for (const clubKey of Object.keys(asset.clubs)) {
    const compactKey = clubKey.replace(/ /g, "");
    let min = Infinity;
    for (const candidate of keys) min = Math.min(min, levenshtein(candidate.replace(/ /g, ""), compactKey));
    perKey.set(clubKey, min);
  }
  const sorted = [...perKey.entries()].sort((a, b) => a[1] - b[1]);
  const [first, second] = sorted;
  if (!first) return [];
  const limit = first[0].length >= 10 ? 3 : 2;
  if (first[1] <= limit && (!second || second[1] > first[1])) return [first[0]];
  // Фонетический скелет без гласных: «Рейнджерс» (reyndzhers) далеко от
  // "rangers" по буквам, но оба дают "rngrs"; «Данди» (dandi) — "dnd" = dundee.
  const skeleton = (text: string) =>
    text.replace(/dzh/g, "g").replace(/zh/g, "g").replace(/kh/g, "h").replace(/[^a-z]/g, "").replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1");
  // Самое длинное название важнее усечённых вариантов: «Данди Юнайтед» не
  // должен схлопываться в просто «Данди», если оба ключа есть в снимке.
  const candidatesByLen = [...keys].sort((a, b) => b.length - a.length);
  for (const candidate of candidatesByLen) {
    const sk = skeleton(candidate);
    if (!sk) continue;
    const hits = Object.keys(asset.clubs).filter((k) => skeleton(k) === sk);
    if (hits.length === 1) return hits;
    if (hits.length > 1) break;
  }
  return [];
}

const squadCache = new WeakMap<TmValuesAsset, Map<string, TmValuePlayer[]>>();

function squadForTeam(teamName: string, asset: TmValuesAsset): TmValuePlayer[] {
  let byTeam = squadCache.get(asset);
  if (!byTeam) squadCache.set(asset, (byTeam = new Map()));
  const cached = byTeam.get(teamName);
  if (cached) return cached;
  let squad: TmValuePlayer[] = [];
  for (const key of clubKeyCandidates(teamName, asset)) {
    const found = asset.clubs[key];
    if (found?.length) { squad = found; break; }
  }
  byTeam.set(teamName, squad);
  return squad;
}

/** Surname candidates from a lineup name: every long token, transliterated when Cyrillic. */
function surnameCandidates(playerName: string): string[] {
  const out = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.replace(/[^\p{L}-]/gu, "").trim();
    if (clean.length < 3) return;
    const en = /[\u0400-\u04FF]/.test(clean) ? transliterateRuToEn(clean) : clean;
    const norm = normalizeKitName(en).replace(/ /g, "-");
    if (norm.length >= 3) out.add(norm);
    // German names are often written Sch- in Latin while Russian «Ш» reads "sh" («Шер» -> Schar).
    if (norm.includes("sh")) out.add(norm.replace(/sh/g, "sch"));
    // German W is written «В» in Russian («Вирц» -> Wirtz): try the w-initial variant too.
    if (norm.startsWith("v")) out.add(`w${norm.slice(1)}`);
    // Spanish C is written «К» («Кайседо» kaysedo -> Caicedo) and «й» is often i, not y.
    if (norm.startsWith("k")) out.add(`c${norm.slice(1)}`);
    if (norm.includes("y")) out.add(norm.replace(/y/g, "i"));
    // EN "dg/g" for RU «дж» («Роджерс» rodzhers -> Rogers).
    if (norm.includes("dzh")) out.add(norm.replace(/dzh/g, "g"));
    // Initial «У» can be EN W («Уэлбек» uelbek -> Welbeck, «Уолтон» -> Walton).
    if (norm.startsWith("u")) out.add(`w${norm.slice(1)}`);
    for (const part of norm.split("-")) if (part.length >= 3) out.add(part);
  };
  for (const token of playerName.split(/\s+/)) push(token);
  return [...out];
}

function matchScore(candidate: string, lastName: string): number | null {
  const last = normalizeKitName(lastName).replace(/ /g, "-");
  const lastParts = last.split("-");
  const targets = [last, ...lastParts];
  let best: number | null = null;
  for (const t of targets) {
    if (!t) continue;
    let score: number;
    if (candidate === t) score = 0;
    else if (candidate.length >= 4 && t.length >= 4 && (t.startsWith(candidate) || candidate.startsWith(t))) score = 0.5;
    else {
      const d = levenshtein(candidate, t);
      const ok = d <= 1 || (d <= 2 && Math.max(candidate.length, t.length) >= 6);
      if (!ok) continue;
      score = d;
    }
    if (best == null || score < best) best = score;
  }
  return best;
}

/** Latest Transfermarkt value (EUR) for a lineup player, or null when not confidently matched. */
export function findPlayerValue(
  teamName: string | null | undefined,
  playerName: string | null | undefined,
  asset: TmValuesAsset = TM_VALUES,
): number | null {
  if (!teamName?.trim() || !playerName?.trim()) return null;
  const squad = squadForTeam(teamName, asset);
  if (!squad.length) return null;
  const candidates = surnameCandidates(playerName);
  if (!candidates.length) return null;
  let bestPlayer: TmValuePlayer | null = null;
  let bestScore = Infinity;
  let secondScore = Infinity;
  for (const player of squad) {
    if (!player.v || player.v <= 0) continue;
    let score: number | null = null;
    for (const c of candidates) {
      const s = matchScore(c, player.last);
      if (s != null && (score == null || s < score)) score = s;
    }
    if (score == null) continue;
    if (score < bestScore) { secondScore = bestScore; bestScore = score; bestPlayer = player; }
    else if (score < secondScore) secondScore = score;
  }
  if (!bestPlayer) return null;
  // Exact/prefix wins outright; a fuzzy win must be unambiguous inside the squad.
  if (bestScore <= 0.5 || secondScore > bestScore) return bestPlayer.v;
  return null;
}

/** «€8m», «€12.5m», «€750k» — or null for missing/zero values. */
export function formatEurValue(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    const text = Number.isInteger(Math.round(m * 10) / 10) && m % 1 === 0 ? String(Math.round(m)) : (Math.round(m * 10) / 10).toFixed(1).replace(".", ",");
    return `€${text}m`;
  }
  if (value >= 1_000) return `€${Math.round(value / 1_000)}k`;
  return `€${Math.round(value)}`;
}

/** Суммарная стоимость состава: «€311,3m», миллиарды — «€1,3 млрд». */
export function formatSquadTotal(sum: number | null | undefined): string | null {
  if (sum == null || !Number.isFinite(sum) || sum <= 0) return null;
  if (sum >= 1_000_000_000) {
    const text = (Math.round((sum / 1_000_000_000) * 10) / 10).toFixed(1).replace(".", ",").replace(",0", "");
    return `€${text} млрд`;
  }
  return formatEurValue(sum);
}

const squadTotalCache = new WeakMap<TmValuesAsset, Map<string, string | null>>();

/** Готовая строка суммарной цены игроков клуба из снимка («€850m»); null — клуба нет в снимке. */
export function teamSquadValueLabel(
  teamName: string | null | undefined,
  asset: TmValuesAsset = TM_VALUES,
): string | null {
  if (!teamName?.trim()) return null;
  let byTeam = squadTotalCache.get(asset);
  if (!byTeam) squadTotalCache.set(asset, (byTeam = new Map()));
  if (byTeam.has(teamName)) return byTeam.get(teamName) ?? null;
  const squad = squadForTeam(teamName, asset);
  const sum = squad.reduce((acc, p) => acc + (p.v > 0 ? p.v : 0), 0);
  const label = squad.length && sum > 0 ? formatSquadTotal(sum) : null;
  byTeam.set(teamName, label);
  return label;
}
