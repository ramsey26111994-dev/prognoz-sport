import type { EvFull } from "./types";
import { getJson, norm, LIQUIPEDIA_UA, initials } from "./http";



export const LP_WIKIS: { wiki: string; game: string; label: string; short: string }[] = [
  { wiki: "dota2", game: "dota2", label: "Dota 2", short: "DOTA2" },
  { wiki: "counterstrike", game: "cs2", label: "CS2", short: "CS2" },
  { wiki: "leagueoflegends", game: "lol", label: "LoL", short: "LOL" },
  { wiki: "valorant", game: "valorant", label: "Valorant", short: "VAL" },
  { wiki: "pubg", game: "pubg", label: "PUBG", short: "PUBG" },
  { wiki: "rainbow6", game: "r6", label: "Rainbow Six", short: "R6" },
  { wiki: "rocketleague", game: "rl", label: "Rocket League", short: "RL" },
];

const stripTags = (s: string) =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&#124;/g, "|")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** Парсер актуальной разметки Liquipedia:Matches (match-ticker-card). */
export function parseLiquipedia(html: string, wiki: (typeof LP_WIKIS)[number]): EvFull[] {
  const decoded = html.replace(/&#95;/g, "_");
  const re = /<div class="match-ticker-card[^"]*"[^>]*data-match-timestamp="(\d+)"/g;
  const starts: { idx: number; ts: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(decoded))) starts.push({ idx: m.index, ts: parseInt(m[1], 10) * 1000 });
  // завершённые матчи живут в отдельной секции; счёт в upcoming-секции — это лайв
  let completedIdx = decoded.indexOf('data-match-ticker-type="recent"');
  if (completedIdx < 0) completedIdx = decoded.indexOf('data-match-ticker-type="completed"');
  if (completedIdx < 0) {
    const firstType = decoded.indexOf("data-match-ticker-type=");
    if (firstType >= 0) completedIdx = decoded.indexOf("data-match-ticker-type=", firstType + 1);
  }
  const now = Date.now();
  const out: EvFull[] = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = decoded.slice(starts[i].idx, i + 1 < starts.length ? starts[i + 1].idx : starts[i].idx + 6000);
    const ts = starts[i].ts;
    if (ts < now - 7 * 86400000 || ts > now + 14 * 86400000) continue;
    const teams = chunk
      .split(/<div class="match-ticker-card__opponent(?: [^"]*)?">/)
      .slice(1, 3)
      .map((part) => {
        const name = part.match(/<div class="team-name">([\s\S]*?)<\/div>/)?.[1];
        const pics = [...part.matchAll(/<span class="team-template-image-icon([^"]*)">[\s\S]*?<img[^>]*src="([^"]+)"/g)];
        const pic = (pics.find((x) => x[1].includes("darkmode")) ?? pics[0])?.[2];
        return { name: name ? stripTags(name) : "", logo: pic && !/default|filler/i.test(pic) ? `/api/img?p=${encodeURIComponent(pic)}` : null };
      });
    const names = teams.map((t) => t.name);
    if (names.length < 2) continue;
    const [home, away] = names;
    if (!home || !away || home.toLowerCase() === "tbd" || away.toLowerCase() === "tbd") continue;
    const headerInfo = chunk.match(/match-ticker-card__header-info">([^<]*)</)?.[1] ?? "";
    const bestOf = parseInt(headerInfo.match(/Bo(\d)/i)?.[1] ?? "0", 10) || null;
    const scores = [...chunk.matchAll(/class="[^"]*opponent-score[^"]*"[^>]*>\s*(\d+)\s*</g)].map((x) =>
      parseInt(x[1], 10),
    );
    const inCompleted = completedIdx >= 0 && starts[i].idx > completedIdx;
    let state: EvFull["state"];
    let hs: number | null = null;
    let as: number | null = null;
    if (scores.length >= 2) {
      hs = scores[0];
      as = scores[1];
    }
    if (inCompleted) {
      if (hs == null || as == null) continue;
      state = "post";
    }
    else if (ts > now) state = "pre";
    else if (now - ts < 5 * 3600000) state = "in";
    else continue; // старое событие без финального счёта — результат не выдумываем
    let league = wiki.label;
    const tour = chunk.match(/match-ticker-card-tournament-name[^>]*>([\s\S]*?)<\/span>/)?.[1];
    if (tour) {
      const t = stripTags(tour);
      if (t) league = t.slice(0, 64);
    }
    out.push(
      esEvent({
        key: `lp-${wiki.game}-${ts / 60000}-${norm(home).slice(0, 14)}-${norm(away).slice(0, 14)}`,
        game: wiki.game, sport: wiki.label, league, home, away,
        homeLogo: teams[0].logo, awayLogo: teams[1].logo, ts, state, hs, as, bo: bestOf, source: "Liquipedia",
      }),
    );
  }
  return out;
}

export async function fetchLiquipedia(wiki: (typeof LP_WIKIS)[number]): Promise<EvFull[]> {
  const data = await getJson<any>(
    `https://liquipedia.net/${wiki.wiki}/api.php?action=parse&page=Liquipedia:Matches&prop=text&format=json`,
    { headers: { "User-Agent": LIQUIPEDIA_UA }, timeout: 20000, retries: 0 },
  );
  const html = data?.parse?.text?.["*"];
  if (typeof html !== "string") return [];
  return parseLiquipedia(html, wiki);
}

/** OpenDota: последние pro-матчи, агрегированные в серии (реальные результаты). */
export async function fetchDotaSeries(): Promise<EvFull[]> {
  // пять страниц ≈ 500 карт: этого хватает на форму большинства команд
  const data: any[] = [];
  for (let i = 0; i < 5; i++) {
    const last = data[data.length - 1]?.match_id;
    const page = await getJson<any[]>(`https://api.opendota.com/api/proMatches${last ? `?less_than_match_id=${last}` : ""}`, { timeout: 10000 }).catch(() => []);
    if (!page.length) break;
    data.push(...page);
  }
  const series = new Map<string, any[]>();
  for (const g of data ?? []) {
    const key = g.series_id > 0 ? `s${g.series_id}` : `m${g.match_id}`;
    const arr = series.get(key) ?? [];
    arr.push(g);
    series.set(key, arr);
  }
  const events: EvFull[] = [];
  for (const [key, games] of series) {
    games.sort((a, b) => a.start_time - b.start_time);
    const first = games[0];
    const teamA = first.radiant_name;
    const teamB = first.dire_name;
    if (!teamA || !teamB) continue;
    const idA = first.radiant_team_id;
    let winsA = 0;
    let winsB = 0;
    for (const g of games) {
      const radiantIsA = g.radiant_team_id === idA;
      const radiantWon = !!g.radiant_win;
      if (radiantIsA ? radiantWon : !radiantWon) winsA++;
      else winsB++;
    }
    const st = first.series_type ?? 0;
    const bestOf = st === 2 ? 5 : st === 1 ? 3 : 1;
    const needed = Math.ceil(bestOf / 2);
    if (!(winsA >= needed || winsB >= needed)) continue;
    events.push(
      esEvent({
        key: `od-${key}`, game: "dota2", sport: "Dota 2", league: (first.league_name ?? "Dota 2").trim(), home: teamA, away: teamB,
        homeLogo: null, awayLogo: null, ts: first.start_time * 1000, state: "post", hs: winsA, as: winsB, bo: bestOf, source: "OpenDota",
      }),
    );
  }
  return events;
}

export interface DotaTeam {
  rating: number;
  logo: string | null;
}
let dotaTeamsCache: { at: number; map: Map<string, DotaTeam> } | null = null;

export async function dotaTeams(): Promise<Map<string, DotaTeam>> {
  if (dotaTeamsCache && Date.now() - dotaTeamsCache.at < 3 * 3600000) return dotaTeamsCache.map;
  const data = await getJson<any[]>("https://api.opendota.com/api/teams", { timeout: 12000 });
  const map = new Map<string, DotaTeam>();
  for (const t of [...(data ?? [])].reverse()) {
    if (t.name) map.set(norm(t.name), { rating: t.rating ?? 1000, logo: t.logo_url || null });
  }
  dotaTeamsCache = { at: Date.now(), map };
  return map;
}

/** Leaguepedia: резерв расписания LoL, если Liquipedia недоступна. */
export async function fetchLeaguepedia(): Promise<EvFull[]> {
  const day = (o: number) => new Date(Date.now() + o * 86400000).toISOString().slice(0, 10);
  const where = `DateTime_UTC>"${day(-3)}" AND DateTime_UTC<"${day(3)}"`;
  const d = await getJson<any>(
    `https://lol.fandom.com/api.php?action=cargoquery&format=json&tables=MatchSchedule&fields=Team1,Team2,DateTime_UTC,BestOf,Team1Score,Team2Score,Winner,OverviewPage&where=${encodeURIComponent(where)}&order_by=DateTime_UTC&limit=200`,
    { headers: { "User-Agent": LIQUIPEDIA_UA } },
  );
  const out: EvFull[] = [];
  for (const { title: t } of d?.cargoquery ?? []) {
    const ts = Date.parse(`${t["DateTime UTC"]}Z`.replace(" ", "T"));
    if (!t.Team1 || !t.Team2 || /TBD/.test(t.Team1 + t.Team2) || !isFinite(ts)) continue;
    const done = !!t.Winner;
    if (!done && ts < Date.now() - 5 * 3600000) continue;
    out.push(
      esEvent({
        key: `lp-lol-${ts / 60000}-${norm(t.Team1).slice(0, 14)}-${norm(t.Team2).slice(0, 14)}`, game: "lol", sport: "LoL",
        league: String(t.OverviewPage ?? "LoL").split("/")[0], home: t.Team1, away: t.Team2, homeLogo: null, awayLogo: null, ts,
        state: done ? "post" : ts <= Date.now() ? "in" : "pre", hs: done ? +t.Team1Score || 0 : null, as: done ? +t.Team2Score || 0 : null,
        bo: +t.BestOf || null, source: "Leaguepedia (резерв после Liquipedia)",
      }),
    );
  }
  return out;
}

function esEvent(e: Pick<EvFull, "key" | "game" | "sport" | "league" | "home" | "away" | "homeLogo" | "awayLogo" | "ts" | "state" | "hs" | "as" | "bo" | "source">): EvFull {
  return {
    ...e, kind: "esport", cat: "esports", country: e.sport, leagueKey: `es:${e.game}:${e.league}`, prio: 50,
    homeAbbr: initials(e.home), awayAbbr: initials(e.away), status: e.state === "in" ? "Идёт" : e.state === "post" ? "Завершён" : "",
    reg: e.hs != null && e.as != null ? [e.hs, e.as] : null,
  };
}
