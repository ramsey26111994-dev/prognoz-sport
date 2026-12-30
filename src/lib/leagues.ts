import type { Cat, EvFull, Injury, Leader, Lineup, Odds, Player, SourceTag, TableRow, TeamColors } from "./types";
import { countryFlagUrl, getJson, getText, norm, teamPalette } from "./http";
import { fillLeaderPhotos, uniqueLeaders, type LeaderPhotoCandidate } from "./leaders";
import { kitForTeam } from "./kits";

/**
 * Многоуровневая система профильных источников по видам спорта.
 * ВАЖНО: ESPN используется СТРОГО только для лиг, которые он реально покрывает
 * (АПЛ, Ла Лига, Серия А, Бундеслига, Лига 1, ЛЧ/ЛЕ, НБА, WNBA, NCAA, НХЛ, рейтинги ATP/WTA).
 * Для КХЛ, ВХЛ, МХЛ, Liiga, SHL, волейбола и киберспорта ESPN НЕ используется.
 */
const KHL = "https://khl.api.webcaster.pro/api/khl_mobile/";
const NHL = "https://api-web.nhle.com/v1/";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const ODDS_API = "https://api.the-odds-api.com/v4/sports/";

const memo = new Map<string, { at: number; v: Promise<any> }>();
function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  const v = fn();
  memo.set(key, { at: Date.now(), v });
  v.catch(() => memo.delete(key));
  return v;
}

export const isKhl = (ev: EvFull) => /hockey\/russia\/khl\//.test(ev.ref?.url ?? "") || /^КХЛ/i.test(ev.league);
export const isVhlMhl = (ev: EvFull) => /hockey\/russia\/(vhl|mhl)\//.test(ev.ref?.url ?? "") || /^(ВХЛ|МХЛ)/i.test(ev.league);
export const isEuroHockey = (ev: EvFull) => /hockey\/(finland|sweden|czech|germany|switzerland|austria|united-kingdom)\//.test(ev.ref?.url ?? "");
export const isNhl = (ev: EvFull) => /hockey\/usa\/nhl\//.test(ev.ref?.url ?? "") || /^НХЛ|^NHL/i.test(ev.league);
export const isNba = (ev: EvFull) => /basketball\/usa\/nba\//.test(ev.ref?.url ?? "") || /^НБА|^NBA/i.test(ev.league);
export const isWnbaNcaa = (ev: EvFull) => /basketball\/usa\/(wnba|ncaa)\//.test(ev.ref?.url ?? "");

/** Сопоставление URL лиги с слагом ESPN (только покрываемые ESPN турниры!). */
export function espnSlugFor(ev: EvFull): string | null {
  const u = ev.ref?.url ?? "";
  if (isNhl(ev)) return "hockey/nhl";
  if (isNba(ev)) return "basketball/nba";
  if (/basketball\/usa\/wnba\//.test(u)) return "basketball/wnba";
  if (/basketball\/usa\/ncaa/.test(u) && !/women/.test(u)) return "basketball/mens-college-basketball";
  if (/football\/england\/premier-league\//.test(u)) return "soccer/eng.1";
  if (/football\/spain\/laliga\//.test(u)) return "soccer/esp.1";
  if (/football\/italy\/serie-a\//.test(u)) return "soccer/ita.1";
  if (/football\/germany\/bundesliga\//.test(u)) return "soccer/ger.1";
  if (/football\/france\/ligue-1\//.test(u)) return "soccer/fra.1";
  if (/football\/portugal\/liga-portugal\//.test(u)) return "soccer/por.1";
  if (/football\/netherlands\/eredivisie\//.test(u)) return "soccer/ned.1";
  if (/football\/europe\/champions-league\//.test(u)) return "soccer/uefa.champions";
  if (/football\/europe\/europa-league\//.test(u)) return "soccer/uefa.europa";
  return null;
}

// ---------- КХЛ (вебкастер) ----------

const KHL_CITY: Record<string, string> = {
  "dinamo-minsk": "Минск",
  "dynamo-moscow": "Динамо М",
  "dyn-moscow": "Динамо М",
  "spartak-moscow": "Спартак",
  "cska-moscow": "ЦСКА",
};

async function khlTeamId(name: string, slug: string): Promise<number | null> {
  const teams = (await cached("khl-teams", 6 * 3600e3, () => getJson<any[]>(`${KHL}teams_v2.json`))).map((t) => t.team);
  const hint = KHL_CITY[slug];
  const n = norm(name);
  const t =
    teams.find((x) => hint && (x.name === hint || x.location === hint)) ??
    teams.find((x) => norm(x.name) === n) ??
    teams.find((x) => n.includes(norm(x.name)) || norm(x.name).includes(n)) ??
    teams.find((x) => n.includes(norm(x.location)));
  return t?.id ?? null;
}

async function khlTeamData(name: string, slug: string): Promise<any | null> {
  const id = await khlTeamId(name, slug);
  if (!id) return null;
  const d = await cached(`khl-team-${id}`, 3 * 3600e3, () => getJson<any>(`${KHL}team_v2.json?id=${id}`));
  return d?.team ?? d ?? null;
}

async function khlLeaders(name: string, slug: string): Promise<Leader[]> {
  const team = await khlTeamData(name, slug);
  if (!team?.players?.length) return [];
  const role: Record<string, string> = { forward: "НАП", defensemen: "ЗАЩ", goaltender: "ВРТ" };
  return (team.players as any[])
    .filter((p) => p.role_key !== "goaltender")
    .sort((a, b) => b.g + b.a - (a.g + a.a) || b.g - a.g)
    .slice(0, 3)
    .map((p) => ({
      name: p.name,
      photo: p.image ?? null,
      flag: p.flag_image_url ?? countryFlagUrl(p.country),
      sub: `${role[p.role_key] ?? "ИГР"} · №${p.shirt_number} · ${p.country}`,
      value: p.g + p.a,
      text: `${p.g + p.a} (${p.g}+${p.a})`,
    }));
}

/** Группировка игроков КХЛ по звеньям и результативности, если звенья на матч ещё не объявлены. */
export async function khlFallbackLineup(name: string, slug: string): Promise<Lineup | null> {
  const team = await khlTeamData(name, slug);
  if (!team?.players?.length) return null;
  const toPlayer = (p: any, role: string): Player => ({
    id: `khl-${p.id}`,
    name: String(p.name ?? "").split(" ")[0] || p.name,
    number: p.shirt_number != null ? String(p.shirt_number) : null,
    flag: p.flag_image_url ?? countryFlagUrl(p.country),
    nat: p.country ?? null,
    photo: p.image ?? null,
    role,
    rating: (p.g ?? 0) + (p.a ?? 0),
  });
  const goalies = (team.players as any[]).filter((p) => p.role_key === "goaltender").map((p) => toPlayer(p, "(В)"));
  const defs = (team.players as any[])
    .filter((p) => p.role_key === "defensemen")
    .sort((a, b) => b.g + b.a - (a.g + a.a))
    .map((p) => toPlayer(p, "ЗАЩ"));
  const fwds = (team.players as any[])
    .filter((p) => p.role_key === "forward")
    .sort((a, b) => b.g + b.a - (a.g + a.a))
    .map((p) => toPlayer(p, "НАП"));
  const g0 = goalies[0];
  if (!g0 || defs.length < 2 || fwds.length < 3) return null;
  const units: { name: string; rows: Player[][] }[] = [];
  for (let i = 0; i < 4; i++) {
    const dRow = defs.slice(i * 2, i * 2 + 2);
    const fRow = fwds.slice(i * 3, i * 3 + 3);
    if (dRow.length === 2 && fRow.length === 3) {
      units.push({ name: `Группа ${i + 1}`, rows: [[goalies[Math.min(i, goalies.length - 1)]], dRow, fRow] });
    }
  }
  if (!units.length) return null;
  return {
    formation: "5 на льду + вратарь",
    units,
    bench: goalies.slice(1, 3),
    confirmed: false,
    source: {
      name: "KHL.ru (webcaster)",
      status: "ok",
      note: "Состав текущего матча ещё не подтверждён. Игроки сгруппированы по позициям и результативности сезона",
    },
  };
}

// ---------- НХЛ (NHL.com API + DailyFaceoff) ----------

async function nhlAbbrev(slug: string, name: string): Promise<string | null> {
  const st = await cached("nhl-st", 6 * 3600e3, () => getJson<any>(`${NHL}standings/now`));
  const ns = norm(slug);
  const nn = norm(name);
  const t =
    st.standings.find((x: any) => norm(x.teamName.default) === ns) ??
    st.standings.find((x: any) => ns.includes(norm(x.teamCommonName?.default ?? "—")) || nn.includes(norm(x.teamCommonName?.default ?? "—")));
  return t?.teamAbbrev?.default ?? null;
}

async function nhlLeaders(name: string, slug: string): Promise<Leader[]> {
  const ab = await nhlAbbrev(slug, name);
  if (!ab) return [];
  const [d, roster] = await Promise.all([
    cached(`nhl-${ab}`, 3 * 3600e3, () => getJson<any>(`${NHL}club-stats/${ab}/now`)),
    cached(`nhl-r-${ab}`, 24 * 3600e3, () => getJson<any>(`${NHL}roster/${ab}/current`)),
  ]);
  const ros = new Map<number, any>([...(roster.forwards ?? []), ...(roster.defensemen ?? [])].map((p: any) => [p.id, p]));
  return (d.skaters ?? [])
    .sort((a: any, b: any) => b.points - a.points || b.goals - a.goals)
    .slice(0, 3)
    .map((p: any) => {
      const r = ros.get(p.playerId);
      const nat = r?.birthCountry ?? null;
      return {
        name: `${p.firstName.default} ${p.lastName.default}`,
        photo: p.headshot ?? null,
        flag: countryFlagUrl(nat),
        sub: `${p.positionCode === "D" ? "ЗАЩ" : "НАП"}${r?.sweaterNumber ? ` · №${r.sweaterNumber}` : ""}${nat ? ` · ${nat}` : ""}`,
        value: p.points,
        text: `${p.points} (${p.goals}+${p.assists})`,
      };
    });
}

/** DailyFaceoff: актуальные звенья, стартовый вратарь и травмы НХЛ. */
export async function dailyFaceoffTeam(slug: string): Promise<{ lineup: Lineup | null; injuries: Injury[] } | null> {
  if (!slug) return null;
  const html = await cached(`dfo-${slug}`, 2 * 3600e3, () =>
    getText(`https://www.dailyfaceoff.com/teams/${slug}/line-combinations`, { timeout: 10000, retries: 0 }),
  ).catch(() => null);
  const raw = html?.match(/__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!raw) return null;
  const cb = JSON.parse(raw)?.props?.pageProps?.combinations;
  const pls: any[] = cb?.players ?? [];
  if (!pls.length) return null;

  const toP = (p: any): Player => ({
    id: String(p.playerId ?? p.name),
    name: String(p.name ?? "").split(" ").slice(-1)[0] || p.name,
    number: p.jerseyNumber != null ? String(p.jerseyNumber) : null,
    flag: null,
    nat: null,
    photo: p.fantasydataFaceUrl ?? null,
    role: String(p.positionIdentifier ?? "").toUpperCase(),
    rating: null,
  });

  const byGroup = (g: string) => pls.filter((p) => p.groupIdentifier === g).map(toP);
  const goalies = byGroup("g");
  const units: { name: string; rows: Player[][] }[] = [];
  for (let i = 1; i <= 4; i++) {
    const f = byGroup(`f${i}`);
    const d = byGroup(`d${Math.min(i, 3)}`);
    if (f.length && d.length && goalies.length) {
      units.push({ name: `Звено ${i}`, rows: [[goalies[Math.min(i - 1, goalies.length - 1)]], d, f] });
    }
  }
  const injuries: Injury[] = pls
    .filter((p) => p.groupIdentifier === "ir" || p.injuryStatus)
    .map((p) => ({
      name: p.name,
      flag: null,
      nat: null,
      photo: p.fantasydataFaceUrl ?? null,
      pos: String(p.positionIdentifier ?? "").toUpperCase(),
      reason: p.injuryStatus === "ir" ? "Список травмированных (IR)" : p.injuryStatus === "dtd" ? "Под вопросом (Day-to-Day)" : "Травма",
      unsure: p.injuryStatus === "dtd",
    }));

  return {
    lineup: units.length
      ? {
          formation: "5 на льду + вратарь",
          units,
          bench: goalies.slice(1),
          confirmed: false,
          source: { name: "DailyFaceoff", status: "ok", note: "Актуальные сочетания звеньев и стартовый вратарь НХЛ" },
        }
      : null,
    injuries,
  };
}

// ---------- ESPN (ТОЛЬКО для покрываемых лиг) ----------

interface EspnSnap {
  colors: Map<string, TeamColors>;
  odds: Map<string, { h: number; d: number | null; a: number; spread?: number; spreadH?: number; spreadA?: number; total?: number; over?: number; under?: number }>;
  leaders: Map<string, Leader[]>;
}

function americanToDec(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace("+", ""));
  if (!isFinite(n) || n === 0) return null;
  return n > 0 ? Math.round((1 + n / 100) * 100) / 100 : Math.round((1 + 100 / Math.abs(n)) * 100) / 100;
}

/** ESPN отдаёт headshot и строкой, и объектом { href }; Photo принимает только URL. */
export function espnHeadshot(athlete: any): string | null {
  const values = [
    typeof athlete?.headshot === "string" ? athlete.headshot : athlete?.headshot?.href,
    athlete?.headshot?.url,
    typeof athlete?.image === "string" ? athlete.image : athlete?.image?.href,
    typeof athlete?.photo === "string" ? athlete.photo : athlete?.photo?.href,
  ];
  const value = values.find((item): item is string => typeof item === "string" && item.trim().length > 0)?.trim();
  if (!value) return null;
  return value.startsWith("//") ? `https:${value}` : value;
}

/**
 * Берём несколько разных игроков из всех категорий ESPN. Раньше брался только
 * первый athlete каждой категории, из-за чего один футболист мог стоять и на
 * первом, и на втором месте.
 */
/** Roster иногда содержит photo там, где scoreboard его не прислал. */
async function espnRosterPhotoCandidates(slug: string, teamId: string): Promise<LeaderPhotoCandidate[]> {
  const d = await cached(`espn-roster-${slug}-${teamId}`, 6 * 3600e3, () =>
    getJson<any>(`${ESPN}${slug}/teams/${encodeURIComponent(teamId)}/roster`, { timeout: 10000, retries: 0 }),
  ).catch(() => null);
  return (Array.isArray(d?.athletes) ? d.athletes : []).flatMap((athlete: any) => {
    const name = String(athlete?.displayName ?? athlete?.fullName ?? "").trim();
    const photo = espnHeadshot(athlete);
    return name && photo
      ? [
          {
            name,
            photo,
            number: athlete?.jersey != null ? String(athlete.jersey) : null,
            role: athlete?.position?.abbreviation ?? null,
            current: true,
          },
        ]
      : [];
  });
}

export function espnTeamLeaders(competitor: any): Leader[] {
  const all: Leader[] = [];
  for (const cat of Array.isArray(competitor?.leaders) ? competitor.leaders : []) {
    for (const top of Array.isArray(cat?.leaders) ? cat.leaders : []) {
      const athlete = top?.athlete;
      const name = String(athlete?.displayName ?? "").trim();
      if (!name) continue;
      const value = Number.parseFloat(String(top?.displayValue ?? top?.value ?? ""));
      const category = cat?.shortDisplayName || cat?.displayName || cat?.name || "";
      all.push({
        name,
        photo: espnHeadshot(athlete),
        flag: null,
        sub: [athlete?.position?.abbreviation, athlete?.jersey ? `№${athlete.jersey}` : null, category]
          .filter(Boolean)
          .join(" · "),
        value: Number.isFinite(value) ? value : 1,
        text: String(top?.displayValue ?? top?.value ?? ""),
        number: athlete?.jersey != null ? String(athlete.jersey) : null,
        role: athlete?.position?.abbreviation ?? null,
      });
    }
  }
  return uniqueLeaders(all, 3);
}

/** Объединяет лидеров одного клуба из разных событий scoreboard без повторов. */
function mergeLeaderLists(oldList: Leader[], nextList: Leader[]): Leader[] {
  const merged = oldList.map((leader) => ({ ...leader }));
  for (const leader of nextList) {
    const old = merged.find((x) => x.name.toLowerCase() === leader.name.toLowerCase());
    if (!old) merged.push(leader);
    else {
      if (!old.photo && leader.photo) old.photo = leader.photo;
      if (!old.flag && leader.flag) old.flag = leader.flag;
    }
  }
  return uniqueLeaders(merged, 3);
}

export async function espnLeagueMeta(slug: string): Promise<EspnSnap> {
  return cached(`espn-sb-${slug}`, 30 * 60e3, async () => {
    const colors = new Map<string, TeamColors>();
    const odds = new Map<string, any>();
    const leaders = new Map<string, Leader[]>();
    const photoTeams = new Map<string, string>();
    const d = await getJson<any>(`${ESPN}${slug}/scoreboard`, { timeout: 10000, retries: 0 }).catch(() => null);
    for (const ev of d?.events ?? []) {
      const comp = ev?.competitions?.[0];
      if (!comp) continue;
      const cs: any[] = comp.competitors ?? [];
      for (const c of cs) {
        const t = c.team;
        const k = norm(t?.displayName ?? t?.shortDisplayName ?? "");
        if (k && t?.color) {
          colors.set(k, {
            primary: `#${String(t.color).replace("#", "")}`,
            secondary: `#${String(t.alternateColor || "ffffff").replace("#", "")}`,
          });
        }
        const ls = espnTeamLeaders(c);
        if (k && ls.length) {
          const merged = mergeLeaderLists(leaders.get(k) ?? [], ls);
          leaders.set(k, merged);
          if (t?.id && merged.some((leader) => !leader.photo?.trim())) photoTeams.set(k, String(t.id));
        }
      }
      const o = comp.odds?.[0];
      const homeC = cs.find((c) => c.homeAway === "home");
      const awayC = cs.find((c) => c.homeAway === "away");
      if (o && homeC && awayC) {
        const hk = norm(homeC.team?.displayName ?? "");
        const ak = norm(awayC.team?.displayName ?? "");
        const h = americanToDec(o.moneyline?.home?.close?.odds ?? o.homeTeamOdds?.moneyLine);
        const a = americanToDec(o.moneyline?.away?.close?.odds ?? o.awayTeamOdds?.moneyLine);
        const dr = americanToDec(o.moneyline?.draw?.close?.odds ?? o.drawOdds?.moneyLine);
        const total = parseFloat(String(o.overUnder ?? ""));
        const over = americanToDec(o.total?.over?.close?.odds ?? -110);
        const under = americanToDec(o.total?.under?.close?.odds ?? -110);
        if (hk && ak && h && a) {
          odds.set(`${hk}|${ak}`, { h, d: dr, a, total: isFinite(total) ? total : undefined, over: over ?? undefined, under: under ?? undefined });
        }
      }
    }
    // Scoreboard не всегда дублирует headshot из roster. Добираем только
    // настоящие URL из ответа roster; не выдумываем адрес по athlete.id.
    await Promise.all(
      [...photoTeams].map(async ([key, teamId]) => {
        const current = leaders.get(key);
        if (!current?.some((leader) => !leader.photo?.trim())) return;
        const candidates = await espnRosterPhotoCandidates(slug, teamId);
        if (candidates.length) leaders.set(key, fillLeaderPhotos(current, candidates));
      }),
    );
    return { colors, odds, leaders };
  });
}

/** Состояния и счета из ESPN scoreboard — второй источник проверки, матч ли
 *  закончился (или уже идёт). Только для покрываемых ESPN лиг. */
export async function espnStates(slug: string): Promise<Map<string, { state: "pre" | "in" | "post" | "off"; hs: number | null; as: number | null; date: number }>> {
  return cached(`espn-state-${slug}`, 60_000, async () => {
    const out = new Map<string, { state: "pre" | "in" | "post" | "off"; hs: number | null; as: number | null; date: number }>();
    const d = await getJson<any>(`${ESPN}${slug}/scoreboard`, { timeout: 10000, retries: 0 }).catch(() => null);
    for (const ev of d?.events ?? []) {
      const comp = ev?.competitions?.[0];
      const cs: any[] = comp?.competitors ?? [];
      const homeC = cs.find((c) => c.homeAway === "home");
      const awayC = cs.find((c) => c.homeAway === "away");
      if (!homeC || !awayC) continue;
      const hk = norm(homeC.team?.displayName ?? "");
      const ak = norm(awayC.team?.displayName ?? "");
      if (!hk || !ak) continue;
      const type = String(comp?.status?.type?.name ?? "");
      const state = type.includes("FINAL") ? "post" : type.includes("IN_PROGRESS") || type.includes("HALFTIME") ? "in" : type.includes("POSTPONED") || type.includes("CANCELED") ? "off" : "pre";
      const num = (v: unknown) => (v == null || v === "" || !isFinite(+String(v)) ? null : +String(v));
      out.set(`${hk}|${ak}`, { state, hs: num(homeC.score), as: num(awayC.score), date: Date.parse(ev.date ?? "") || 0 });
    }
    return out;
  });
}

export async function resolveTeamColors(ev: EvFull): Promise<{ home: TeamColors; away: TeamColors }> {
  const def = { home: teamPalette(ev.home, false), away: teamPalette(ev.away, true) };
  // Реальные клубные формы (цвета + узор) для топ-5 лиг, НХЛ, КХЛ и НБА —
  // приоритетно, по обоим написаниям названия (EN из ESPN/API, RU из Flashscore).
  const kitHome = kitForTeam(ev.home, ev.cat) ?? kitForTeam(ev.ref?.hs, ev.cat);
  const kitAway = kitForTeam(ev.away, ev.cat) ?? kitForTeam(ev.ref?.as, ev.cat);
  if (kitHome && kitAway) return { home: kitHome, away: kitAway };
  const slug = espnSlugFor(ev);
  const meta = slug ? await espnLeagueMeta(slug).catch(() => null) : null;
  const find = (s: string, name: string) => {
    if (!meta) return null;
    const ns = norm(s);
    const nn = norm(name);
    for (const [k, v] of meta.colors) if (k === ns || k === nn || (ns.length >= 4 && k.includes(ns))) return v;
    return null;
  };
  return {
    home: kitHome ?? find(ev.ref?.hs ?? "", ev.home) ?? def.home,
    away: kitAway ?? find(ev.ref?.as ?? "", ev.away) ?? def.away,
  };
}

/** Резерв DraftKings · ESPN (только для покрываемых ESPN лиг), если основной агрегатор не дал линию. */
export async function espnOddsFallback(ev: EvFull): Promise<Odds | null> {
  const slug = espnSlugFor(ev);
  if (!slug) return null;
  const meta = await espnLeagueMeta(slug).catch(() => null);
  if (!meta) return null;
  const hs = norm(ev.ref?.hs ?? ev.home);
  const as = norm(ev.ref?.as ?? ev.away);
  let hit: any = null;
  for (const [k, v] of meta.odds) {
    const [kh, ka] = k.split("|");
    if ((kh.includes(hs) || hs.includes(kh)) && (ka.includes(as) || as.includes(ka))) {
      hit = v;
      break;
    }
  }
  if (!hit) return null;
  const out: Odds = {
    books: ev.cat === "hockey" ? [] : [{ book: "DraftKings · ESPN", prio: 3, h: hit.h, d: hit.d ?? null, a: hit.a }],
    ot: ev.cat === "hockey" ? [{ book: "DraftKings · ESPN", prio: 3, h: hit.h, a: hit.a }] : [],
    dc: [],
    btts: [],
    totals: hit.total && hit.over && hit.under ? [{ book: "DraftKings · ESPN", prio: 3, line: hit.total, over: hit.over, under: hit.under }] : [],
    hcps: [],
    source: { name: "DraftKings · ESPN", status: "fallback", note: "Резервная линия ESPN API" },
  };
  return out;
}

/** Опциональная интеграция The Odds API (Pinnacle · Betfair · bet365), если задан ODDS_API_KEY. */
export async function theOddsApiLookup(ev: EvFull): Promise<Odds | null> {
  const key = process.env.ODDS_API_KEY;
  if (!key) return null;
  const sportKey = isNhl(ev)
    ? "icehockey_nhl"
    : isKhl(ev)
      ? "icehockey_russia_khl"
      : isNba(ev)
        ? "basketball_nba"
        : /england\/premier-league/.test(ev.ref?.url ?? "")
          ? "soccer_epl"
          : null;
  if (!sportKey) return null;
  const list = await cached(`oddsapi-${sportKey}`, 20 * 60e3, () =>
    getJson<any[]>(
      `${ODDS_API}${sportKey}/odds?apiKey=${key}&regions=eu,uk,us&markets=h2h,totals,spreads&bookmakers=pinnacle,betfair_ex_eu,bet365,draftkings,williamhill,onexbet,fonbet`,
      { timeout: 10000, retries: 0 },
    ),
  ).catch(() => null);
  if (!Array.isArray(list)) return null;
  const hs = norm(ev.ref?.hs || ev.home);
  const as = norm(ev.ref?.as || ev.away);
  const item = list.find((x) => norm(x.home_team).includes(hs) || hs.includes(norm(x.home_team)) || norm(x.away_team).includes(as));
  if (!item?.bookmakers?.length) return null;
  const out: Odds = { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] };
  for (const b of item.bookmakers) {
    const book = String(b.title ?? b.key);
    const prio = /pinnacle/i.test(book) ? 1 : /betfair/i.test(book) ? 2 : 3;
    for (const m of b.markets ?? []) {
      if (m.key === "h2h") {
        const h = m.outcomes?.find((o: any) => o.name === item.home_team)?.price;
        const a = m.outcomes?.find((o: any) => o.name === item.away_team)?.price;
        const d = m.outcomes?.find((o: any) => /draw/i.test(o.name))?.price ?? null;
        if (h > 1 && a > 1) {
          if (ev.cat === "hockey" && !d) out.ot.push({ book, prio, h, a });
          else out.books.push({ book, prio, h, d, a });
        }
      } else if (m.key === "totals") {
        const ov = m.outcomes?.find((o: any) => /over/i.test(o.name));
        const un = m.outcomes?.find((o: any) => /under/i.test(o.name));
        if (ov?.price > 1 && un?.price > 1 && isFinite(ov.point))
          out.totals.push({ book, prio, line: Number(ov.point), over: Number(ov.price), under: Number(un.price) });
      }
    }
  }
  if (!out.books.length && !out.ot.length) return null;
  out.books.sort((a, b) => a.prio - b.prio);
  out.source = { name: `${out.books[0]?.book ?? out.ot[0]?.book} · The Odds API`, status: "ok" };
  return out;
}

export async function officialLeaders(ev: EvFull): Promise<{ home: Leader[]; away: Leader[]; source: SourceTag; label: string } | null> {
  if (isKhl(ev)) {
    const [home, away] = await Promise.all([khlLeaders(ev.home, ev.ref!.hs), khlLeaders(ev.away, ev.ref!.as)]);
    if (home.length || away.length)
      return { home, away, label: "Бомбардиры · Очки (Г+П)", source: { name: "KHL.ru (webcaster)", status: "ok" } };
  }
  if (isNhl(ev)) {
    const [home, away] = await Promise.all([nhlLeaders(ev.home, ev.ref!.hs), nhlLeaders(ev.away, ev.ref!.as)]);
    if (home.length || away.length)
      return { home, away, label: "Бомбардиры · Очки (Г+П)", source: { name: "NHL.com API", status: "ok" } };
  }
  const slug = espnSlugFor(ev);
  if (slug) {
    const meta = await espnLeagueMeta(slug).catch(() => null);
    if (meta?.leaders.size) {
      const pick = (s: string, n: string) => {
        const ks = norm(s);
        const kn = norm(n);
        for (const [k, v] of meta.leaders) if (k === ks || k === kn || (ks.length >= 4 && k.includes(ks))) return v;
        return [];
      };
      const home = pick(ev.ref?.hs ?? "", ev.home);
      const away = pick(ev.ref?.as ?? "", ev.away);
      if (home.length || away.length) {
        return {
          home,
          away,
          label: ev.cat === "basketball" ? "Лидеры сезона (PPG / RPG / APG)" : "Лидеры сезона",
          source: { name: `ESPN (${slug})`, status: "ok" },
        };
      }
    }
  }
  return null;
}

const ESPN_STATUS: Record<string, string> = {
  Out: "Не сыграет",
  "Day-To-Day": "Под вопросом",
  "Injured Reserve": "Список травмированных (IR)",
  Doubtful: "Вряд ли сыграет",
  Questionable: "Под вопросом",
  Suspension: "Дисквалификация",
};

/** Резерв по травмам НХЛ и НБА (DailyFaceoff → ESPN NHL/NBA). */
export async function espnInjuries(ev: EvFull): Promise<{ data: { home: Injury[]; away: Injury[] }; source: SourceTag } | null> {
  if (isNhl(ev)) {
    const [dh, da] = await Promise.all([dailyFaceoffTeam(ev.ref?.hs ?? ""), dailyFaceoffTeam(ev.ref?.as ?? "")]);
    if ((dh?.injuries.length ?? 0) + (da?.injuries.length ?? 0) > 0) {
      return {
        data: { home: dh?.injuries ?? [], away: da?.injuries ?? [] },
        source: { name: "DailyFaceoff", status: "fallback", note: "Резерв после NHL.com / Flashscore" },
      };
    }
  }
  const path = isNhl(ev) ? "hockey/nhl" : isNba(ev) ? "basketball/nba" : null;
  if (!path) return null;
  const d = await cached(`espn-inj-${path}`, 3600e3, () => getJson<any>(`${ESPN}${path}/injuries`, { timeout: 15000 }));
  const of = (slug: string): Injury[] =>
    (d.injuries?.find((t: any) => norm(t.displayName).includes(norm(slug)) || norm(slug).includes(norm(t.displayName)))?.injuries ?? [])
      .slice(0, 12)
      .map((i: any) => ({
        name: i.athlete?.displayName ?? "",
        flag: null,
        nat: null,
        photo: espnHeadshot(i.athlete),
        pos: i.athlete?.position?.abbreviation ?? null,
        reason: ESPN_STATUS[i.status] ?? i.status,
        unsure: i.status === "Day-To-Day" || i.status === "Questionable",
      }));
  const r = { home: of(ev.ref!.hs), away: of(ev.ref!.as) };
  return r.home.length + r.away.length
    ? { data: r, source: { name: `ESPN (${path.toUpperCase()})`, status: "fallback", note: "Резерв после основного источника" } }
    : null;
}

// ---------- Рейтинги ATP / WTA для тенниса ----------

interface RankEntry {
  rank: number;
  points: number;
  lastName: string;
  full: string;
}

/** Запасной источник турнирной таблицы: ESPN Standings API (НБА, НХЛ, NCAA, WNBA,
 *  АПЛ, Ла Лига, Серия А, Бундеслига, Лига 1, ЛЧ/ЛЕ). Карточки команд привязываем
 *  к Flashscore-id по имени, чтобы StandingsSection их находила. */
export async function fetchStandingsEspn(ev: EvFull): Promise<TableRow[] | null> {
  const slug = espnSlugFor(ev);
  if (!slug) return null;
  const d = await cached(`espn-st-${slug}`, 3600e3, () =>
    getJson<any>(`${ESPN}${slug}/standings`, { timeout: 12000, retries: 0 }),
  ).catch(() => null);
  if (!d?.groups) return null;
  const entries: any[] = [];
  for (const g of d.groups) for (const e of g.standings?.entries ?? []) entries.push(e);
  if (!entries.length) return null;
  const stat = (e: any, ...names: string[]) => {
    const s = (e.stats ?? []).find((x: any) => names.includes(x.name));
    return s ? Number(s.value) || 0 : 0;
  };
  const rows: TableRow[] = entries.map((e: any) => ({
    pos: Number(e.rankDisplay) || 0,
    team: e.team?.displayName ?? "",
    id: String(e.team?.id ?? ""),
    logo: e.team?.logo ?? null,
    played: stat(e, "gamesPlayed"),
    w: stat(e, "wins"),
    d: stat(e, "ties", "draws"),
    l: stat(e, "losses"),
    goals: `${stat(e, "pointDifferential") >= 0 ? "+" : ""}${stat(e, "pointDifferential")}`,
    pts: stat(e, "points"),
  }));
  if (ev.ref) {
    const match = (want: string) => {
      const n = norm(want);
      return rows.find((r) => norm(r.team) === n) ?? rows.find((r) => norm(r.team).includes(n) || n.includes(norm(r.team)));
    };
    const h = match(ev.home);
    if (h) h.id = ev.ref.h;
    const a = match(ev.away);
    if (a) a.id = ev.ref.a;
  }
  return rows;
}

export async function fetchTennisRanks(ev: EvFull): Promise<{
  hRank: number | null;
  hPts: number | null;
  aRank: number | null;
  aPts: number | null;
  tour: string;
  source: string;
}> {
  const isWomen = /wta|women|женщин/i.test(`${ev.league} ${ev.ref?.url ?? ""}`);
  const tour = isWomen ? "WTA" : "ATP";
  const list = await cached(`tennis-rank-${tour}`, 6 * 3600e3, async (): Promise<RankEntry[]> => {
    const d = await getJson<any>(`${ESPN}tennis/${tour.toLowerCase()}/rankings`, { timeout: 12000, retries: 0 });
    return (d?.rankings?.[0]?.ranks ?? []).map((r: any) => ({
      rank: Number(r.current) || 0,
      points: Number(r.points) || 0,
      lastName: norm(r.athlete?.lastName ?? ""),
      full: norm(r.athlete?.displayName ?? ""),
    }));
  }).catch(() => [] as RankEntry[]);

  const matchPlayer = (slug: string, dispName: string): RankEntry | null => {
    const ns = norm(slug);
    // В Flashscore имя часто вида "Зверев А." или "Caravelli M." — выделяем фамилию
    const surname = norm(dispName.split(/\s+/)[0] ?? "");
    return (
      list.find((r) => ns && (r.full === ns || ns.includes(r.lastName) && r.lastName.length >= 4)) ??
      list.find((r) => surname.length >= 4 && r.lastName === surname) ??
      null
    );
  };

  const h = matchPlayer(ev.ref?.hs ?? "", ev.home);
  const a = matchPlayer(ev.ref?.as ?? "", ev.away);
  return {
    hRank: h?.rank ?? null,
    hPts: h?.points ?? null,
    aRank: a?.rank ?? null,
    aPts: a?.points ?? null,
    tour,
    source: h || a ? `${tour} Rankings Official` : `${tour} / ITF Tour`,
  };
}
