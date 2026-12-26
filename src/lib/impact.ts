import type { Enrich, EvFull, Impact, Injury, InjuryStatus, Leader, Lineup, Player, PlayerImpact, SourceCheck, SourceTag, TeamImpact } from "./types";
import { check, persisted } from "./cache";
import { photoUrl } from "./flashscore";
import { clamp, countryFlagUrl, getJson, getRes, getText, norm } from "./http";
import { espnHeadshot, isNba } from "./leagues";
import { aggregate, isNcaa, joinChecks, loadSquads, predictLosses, type Agg, type Squad } from "./squad";

/**
 * Травмы в баскетболе. Вместо одинаковых процентов за каждого выбывшего считаем, кто именно выбыл:
 * сколько играл, какую долю атак завершал, насколько команда с ним сильнее, и давно ли его нет.
 */
const HOUR = 3_600_000;

/** Имя без порядка слов, диакритики и приставок Jr./III: «Butler III, Jimmy» = «butler-jimmy». */
export const nameKey = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’.]/g, "")
    .replace(/[^a-z]+/g, " ")
    .split(" ")
    .filter((w) => w && !/^(jr|sr|ii|iii|iv|v)$/.test(w))
    .sort()
    .join(" ");

/** Тот же игрок, если совпали все слова, либо фамилия и начало имени (Moe / Moritz не поймаем, Nic / Nicolas поймаем). */
export function sameName(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [x, y] = [a.split(" "), b.split(" ")];
  const common = x.filter((w) => w.length > 2 && y.includes(w));
  if (!common.length) return false;
  const [rx, ry] = [x.filter((w) => !common.includes(w)), y.filter((w) => !common.includes(w))];
  if (!rx.length || !ry.length) return common.length >= 2;
  return rx.some((w) => ry.some((v) => w.length > 1 && v.length > 1 && (w.startsWith(v) || v.startsWith(w))));
}

// ---------- Официальный отчёт NBA ----------

const STATUSES = "Out|Doubtful|Questionable|Probable|Available";
export interface ReportRow {
  team: string;
  key: string;
  name: string;
  status: InjuryStatus | "Available";
  reason: string;
}

/** Разбор текста PDF: команда пишется только при смене, причина может уйти на следующую строку. */
export function parseReport(text: string, teams: string[]): { rows: ReportRow[]; pending: string[] } {
  const rows: ReportRow[] = [];
  const pending: string[] = [];
  let team = "";
  const row = new RegExp(`^(.*?)\\b(${STATUSES})\\b\\s*(.*)$`);
  for (let line of text.split("\n").map((l) => l.replace(/\s+/g, " ").trim())) {
    if (!line || /^(Injury Report|Page \d|Game Date|Current Status)/i.test(line)) continue;
    line = line.replace(/^\d\d\/\d\d\/\d{4}\s*/, "").replace(/^\d\d:\d\d \(ET\)\s*/, "").replace(/^[A-Z]{3}@[A-Z]{3}\s*/, "");
    const t = teams.find((x) => line.startsWith(x));
    if (t) {
      team = t;
      line = line.slice(t.length).trim();
    }
    if (/NOT YET SUBMITTED/i.test(line)) {
      if (team) pending.push(team);
      continue;
    }
    const m = line.match(row);
    if (m && m[1].includes(",") && team) {
      const name = m[1].replace(/\s*,\s*/, ", ").trim();
      rows.push({ team, key: nameKey(name), name: name.split(", ").reverse().join(" "), status: m[2] as ReportRow["status"], reason: m[3].trim() });
    } else if (rows.length && line && !t) rows[rows.length - 1].reason += ` ${line}`;
  }
  return { rows, pending };
}

const NBA_TEAMS = [
  "Atlanta Hawks", "Boston Celtics", "Brooklyn Nets", "Charlotte Hornets", "Chicago Bulls", "Cleveland Cavaliers", "Dallas Mavericks", "Denver Nuggets",
  "Detroit Pistons", "Golden State Warriors", "Houston Rockets", "Indiana Pacers", "LA Clippers", "Los Angeles Lakers", "Memphis Grizzlies", "Miami Heat",
  "Milwaukee Bucks", "Minnesota Timberwolves", "New Orleans Pelicans", "New York Knicks", "Oklahoma City Thunder", "Orlando Magic", "Philadelphia 76ers",
  "Phoenix Suns", "Portland Trail Blazers", "Sacramento Kings", "San Antonio Spurs", "Toronto Raptors", "Utah Jazz", "Washington Wizards",
];
const nick = (s: string) => norm(s.split(/[\s-]/).slice(-1)[0]);
/** «golden-state-warriors» → Golden State Warriors: прозвища у команд НБА не повторяются. */
const nbaTeam = (slug?: string) => NBA_TEAMS.find((t) => slug && nick(t) === nick(slug)) ?? null;

const seasonOf = (t: number) => {
  const d = new Date(t);
  const y = d.getUTCMonth() >= 8 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return { slug: `${y}-${String(y + 1).slice(2)}`, end: y + 1 };
};

async function officialReport(): Promise<{ at: string; rows: ReportRow[]; pending: string[] }> {
  return persisted(
    "nba-report",
    10 * 60_000,
    async () => {
      const page = await getText(`https://official.nba.com/nba-injury-report-${seasonOf(Date.now()).slug}-season/`, { timeout: 15_000 });
      const links = [...page.matchAll(/https:\/\/[^"']+\/Injury-Report_[\w-]+\.pdf/g)].map((m) => m[0]);
      if (!links.length) return { at: "", rows: [], pending: [] };
      const stamp = (u: string) => {
        const m = u.match(/_(\d{4}-\d\d-\d\d)_(\d\d)_(\d\d)([AP]M)/);
        return m ? `${m[1]} ${String((+m[2] % 12) + (m[4] === "PM" ? 12 : 0)).padStart(2, "0")}:${m[3]}` : "";
      };
      const url = links.reduce((a, b) => (stamp(b) > stamp(a) ? b : a));
      const buf = await (await getRes(url, { timeout: 15_000 })).arrayBuffer();
      const { extractText, getDocumentProxy } = await import("unpdf");
      const { text } = await extractText(await getDocumentProxy(new Uint8Array(buf)), { mergePages: false });
      return { at: stamp(url), ...parseReport(text.join("\n"), NBA_TEAMS) };
    },
    10 * 60_000,
  );
}

// ---------- Сезонные показатели и запасные списки ----------

export interface Season {
  key: string;
  mpg: number;
  g: number;
  gs: number;
  usg: number;
  obpm: number;
  dbpm: number;
  bpm: number;
  vorp: number;
  pos: string;
}

const attr = (row: string, k: string) => row.match(new RegExp(`data-stat="${k}"[^>]*>(?:<[^>]+>)*([^<]*)`))?.[1]?.trim() ?? "";

async function seasonStats(): Promise<Season[]> {
  return persisted(
    "bref-advanced",
    12 * HOUR,
    async () => {
      const html = await getText(`https://www.basketball-reference.com/leagues/NBA_${seasonOf(Date.now()).end}_advanced.html`, { timeout: 20_000 });
      const seen = new Map<string, Season>();
      for (const row of html.split("<tr").slice(1)) {
        const name = attr(row, "name_display");
        const [g, mp] = [+attr(row, "games"), +attr(row, "mp")];
        if (!name || !g || !mp) continue;
        const key = nameKey(name);
        // Перешедшие игроки идут несколькими строками, первая из них общая
        if (seen.has(key)) continue;
        const n = (k: string) => parseFloat(attr(row, k)) || 0;
        seen.set(key, { key, mpg: Math.round((mp / g) * 10) / 10, g, gs: n("games_started"), usg: n("usg_pct"), obpm: n("obpm"), dbpm: n("dbpm"), bpm: n("bpm"), vorp: n("vorp"), pos: attr(row, "pos") });
      }
      return [...seen.values()];
    },
    2 * HOUR,
  );
}

async function brefInjuries(): Promise<ReportRow[]> {
  return persisted("bref-injuries", 2 * HOUR, async () => {
    const html = await getText("https://www.basketball-reference.com/friv/injuries.fcgi", { timeout: 15_000 });
    return html.split("<tr").slice(1).flatMap((row): ReportRow[] => {
      const [name, team, note] = [attr(row, "player"), attr(row, "team_name"), attr(row, "note")];
      if (!name || !team) return [];
      return [{ team, key: nameKey(name), name, status: /day to day/i.test(note) ? "Questionable" : /^out/i.test(note) ? "Out" : "Questionable", reason: note }];
    });
  });
}

async function espnNba(): Promise<ReportRow[]> {
  return persisted("espn-nba-inj", 30 * 60_000, async () => {
    const d = await getJson<any>("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries", { timeout: 15_000 });
    return (d.injuries ?? []).flatMap((t: any) =>
      (t.injuries ?? []).map((i: any): ReportRow => ({
        team: t.displayName,
        key: nameKey(i.athlete?.displayName ?? ""),
        name: i.athlete?.displayName ?? "",
        status: i.status === "Out" ? "Out" : i.status === "Doubtful" ? "Doubtful" : "Questionable",
        reason: i.details?.type ?? "",
      })),
    );
  });
}

export interface RotoTeam {
  confirmed: boolean;
  five: { name: string; pos: string }[];
}

/**
 * Ожидаемые и подтверждённые пятёрки: Rotowire отмечает подтверждение, когда клуб объявил состав.
 * До утра по Нью-Йорку на странице ещё вчерашние матчи, поэтому сверяем обоих соперников и время начала.
 */
export async function rotowire(slug: string, opp: string, ts: number): Promise<RotoTeam | null> {
  const page = (when: string) =>
    persisted(`rotowire2:${when}`, 10 * 60_000, async () => {
      const html = await getText(`https://www.rotowire.com/basketball/nba-lineups.php${when}`, { timeout: 15_000 });
      const out: Record<string, RotoTeam> = {};
      for (const box of html.split(/class="lineup is-nba/).slice(1)) {
        const names = [...box.matchAll(/class="lineup__mteam[^"]*">\s*([^<]+)/g)].map((m) => nick(m[1].trim()));
        const time = box.match(/lineup__time">\s*([\d:]+ [AP]M)/)?.[1];
        ["is-visit", "is-home"].forEach((side, i) => {
          const list = box.match(new RegExp(`lineup__list ${side}"[^>]*>([\\s\\S]*?)</ul>`))?.[1] ?? "";
          const five = [...list.matchAll(/lineup__pos"\s*>([^<]+)<[\s\S]*?title="([^"]+)"/g)].slice(0, 5).map((m) => ({ pos: m[1], name: m[2] }));
          if (names[0] && names[1] && time && five.length === 5) out[`${names[i]}|${names[1 - i]}|${time}`] = { confirmed: /is-confirmed/.test(list), five };
        });
      }
      return out;
    });
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(ts).replace(/\s/g, " ");
  const key = `${nick(slug)}|${nick(opp)}|${time}`;
  return (await page(""))[key] ?? (await page("?date=tomorrow"))[key] ?? null;
}

// ---------- Уровень игрока и его вклад ----------

const STATUS_W: Record<InjuryStatus, number> = { Out: 1, Doubtful: 0.6, Questionable: 0.33, Probable: 0 };
export const STATUS_RU: Record<InjuryStatus, string> = { Out: "не сыграет", Doubtful: "вряд ли сыграет", Questionable: "под вопросом", Probable: "скорее сыграет" };

/**
 * Форма команды посчитана по матчам, часть которых прошла уже без игрока: там его отсутствие учтено.
 * Пропустил больше половины окна: остаётся не больше 30% эффекта, пропустил всё: ноль.
 */
export const formWeight = (missed: number, games: number) => {
  const f = games ? missed / games : 0;
  return f >= 0.5 ? 0.6 * (1 - f) : 1 - 1.4 * f;
};

const r1 = (x: number) => Math.round(x * 10) / 10;

function impactOf(p: { mpg: number; usg: number | null; ppg: number | null; missed: number; big: boolean; season?: Season }, status: InjuryStatus, games: number, scale: number): PlayerImpact {
  const s = p.season;
  // В студенческих матчах 40 минут, приводим к 48
  const mpg = p.mpg * scale;
  const usg = s?.usg || p.usg;
  const bpm = s && s.g >= 5 ? s.bpm : null;
  const star = mpg >= 30 && ((usg ?? 0) >= 25 || (bpm ?? 0) >= 4 || (s?.vorp ?? 0) >= 1.5);
  const tier: 1 | 2 | 3 = star || (mpg >= 27.5 && (usg ?? 0) >= 28) ? 1 : mpg >= 18 ? 2 : 3;
  const use = clamp(((usg ?? 18) - 18) / 14, 0, 1);
  const time = clamp((mpg - (tier === 1 ? 28 : tier === 2 ? 18 : 6)) / (tier === 1 ? 9 : 12), 0, 1);
  const value = bpm == null ? use : clamp((bpm + (tier === 1 ? 0 : 3)) / 9, 0, 1);
  const q = 0.35 * use + 0.3 * time + 0.35 * value;
  const [pp, pts, tot] = tier === 1 ? [8 + 7 * q, 4 + 4 * q, 4 + 4 * q] : tier === 2 ? [2 + 3 * q, 1 + 1.5 * q, 1.5 + 1.5 * q] : [0.3 + 0.7 * q, 0.15 + 0.35 * q, 0.2 * q];
  // Доля атаки в пользе игрока: без лидера атаки падают свои очки и темп, без центрового или защитника растут очки соперника
  const attack = clamp((s && s.g >= 5 ? 0.62 + (s.obpm - s.dbpm) * 0.045 : 0.45 + use * 0.4) - (p.big ? 0.14 : 0), 0.25, 0.95);
  const weight = STATUS_W[status] * formWeight(p.missed, games);
  const total = -tot * clamp((attack - 0.38) / 0.27, -0.25, 1) * weight;
  const margin = pts * weight;
  return {
    tier,
    mpg: r1(p.mpg),
    usg: usg == null ? null : r1(usg),
    ppg: p.ppg == null ? null : r1(p.ppg),
    bpm: bpm == null ? null : r1(bpm),
    missed: p.missed,
    games,
    weight: Math.round(weight * 100) / 100,
    pp: -r1(pp * weight),
    off: -r1((margin - total) / 2),
    def: r1((margin + total) / 2),
    total: r1(total),
  };
}

const CAP = { pp: 15, margin: 8, total: 10 };

function teamImpact(list: Injury[], games: number, scale: number): TeamImpact {
  const on = list.map((i) => i.impact).filter((x): x is PlayerImpact => !!x && x.weight > 0);
  // Предел на команду: вклады игроков уменьшаем пропорционально, чтобы сумма в карточке сходилась
  const kp = Math.min(1, CAP.pp / Math.max(0.01, -on.reduce((s, x) => s + x.pp, 0)));
  const km = Math.min(1, CAP.margin / Math.max(0.01, on.reduce((s, x) => s + x.def - x.off, 0)), CAP.total / Math.max(0.01, Math.abs(on.reduce((s, x) => s + x.total, 0))));
  for (const x of on) {
    x.pp = r1(x.pp * kp);
    x.off = r1(x.off * km);
    x.def = r1(x.def * km);
    x.total = r1(x.total * km);
  }
  const sum = (f: (x: PlayerImpact) => number) => r1(on.reduce((s, x) => s + f(x), 0));
  // Ротация меняется только из-за тех, кто недавно играл: давно выбывших команда уже заменила
  const news = list.filter((i) => i.impact && (i.status === "Out" || i.predicted) && i.impact.missed < i.impact.games * 0.6);
  return {
    pp: sum((x) => x.pp),
    off: sum((x) => x.off),
    def: sum((x) => x.def),
    margin: sum((x) => x.def - x.off),
    minutes: Math.round((news.reduce((s, i) => s + (i.impact!.mpg ?? 0) * scale, 0) / 240) * 100) / 100,
    starters: news.filter((i) => i.impact!.tier === 1 || (i.impact!.mpg ?? 0) * scale >= 26).length,
  };
}

const RU_REASON: [RegExp, string][] = [
  [/achilles/i, "ахилл"], [/ankle/i, "голеностоп"], [/knee|acl|mcl|menisc|patell/i, "колено"], [/hamstring/i, "задняя поверхность бедра"], [/calf/i, "икра"],
  [/groin|adductor/i, "пах"], [/hip/i, "тазобедренный сустав"], [/quad|thigh/i, "бедро"], [/foot|plantar|heel/i, "стопа"], [/toe/i, "палец ноги"],
  [/back|lumbar|spine/i, "спина"], [/shoulder/i, "плечо"], [/elbow/i, "локоть"], [/wrist/i, "запястье"], [/thumb|finger/i, "палец"], [/hand/i, "кисть"],
  [/concussion|head/i, "сотрясение"], [/illness|sick/i, "болезнь"], [/rest|load|management/i, "отдых"], [/personal/i, "личные причины"], [/suspen/i, "дисквалификация"],
  [/oblique|abdom|rib|chest/i, "корпус"], [/leg|tibia|fibula|shin/i, "нога"], [/eye|face|nose|jaw/i, "лицо"], [/surgery|recovery/i, "восстановление после операции"],
];
const ruReason = (s: string) => RU_REASON.find(([re]) => re.test(s))?.[1] ?? (s.replace(/^Injury\/Illness -?/i, "").trim() || "травма");

const fairHome = (e: Pick<Enrich, "odds">) => {
  const b = e.odds?.books?.[0];
  return b ? 1 / b.h / (1 / b.h + 1 / b.a) : null;
};

export interface BasketNews {
  injuries: { home: Injury[]; away: Injury[] };
  impact: Impact;
  official: boolean;
  source: string;
  squads: { home: Squad; away: Squad };
}

/** Полная кадровая картина матча НБА или NCAA: кто выбыл, насколько он важен, что это меняет. */
export async function basketNews(ev: EvFull, en: Pick<Enrich, "home" | "away" | "odds">, listed: { home: Injury[]; away: Injury[] } | null, listedChecks: SourceCheck[], prev?: Impact | null): Promise<BasketNews | null> {
  const nba = isNba(ev);
  const ncaa = isNcaa(ev);
  if (!nba && !ncaa && !(listed && listed.home.length + listed.away.length)) return null;
  const scale = nba ? 1 : 1.2;
  const squads = await loadSquads(ev, en.home, en.away);
  const checks: SourceCheck[] = [];
  let season: Season[] = [];
  let report: Awaited<ReturnType<typeof officialReport>> | null = null;
  let espn: ReportRow[] | null = null;
  let bref: ReportRow[] | null = null;
  const team = { home: nbaTeam(ev.ref?.hs), away: nbaTeam(ev.ref?.as) };
  if (nba) {
    report = await check(checks, "Официальный отчёт NBA", officialReport, (r) => r.rows.length > 0);
    const covers = (t: string | null) => !!t && !!report && (report.rows.some((r) => r.team === t) || report.pending.includes(t));
    // Отчёт выходит накануне и только на ближайшие матчи: на остальные берём запасные списки
    if (!covers(team.home) || !covers(team.away) || report!.pending.some((t) => t === team.home || t === team.away)) {
      espn = await check(checks, "ESPN", espnNba, (r) => r.length > 0);
      if (!espn) bref = await check(checks, "Basketball-Reference", brefInjuries, (r) => r.length > 0);
    }
    season = (await seasonStats().catch(() => null)) ?? [];
  }
  checks.push(...listedChecks);

  let official = false;
  let source = "";
  const side = (which: "home" | "away"): { list: Injury[]; games: number } => {
    const { players, games } = aggregate(squads[which]);
    const t = team[which];
    const from = (rows: ReportRow[] | null | undefined) => rows?.filter((r) => t && nick(r.team) === nick(t)) ?? [];
    const inReport = from(report?.rows);
    let rows = inReport;
    if (inReport.length) source ||= "Официальный отчёт NBA";
    else if ((rows = from(espn)).length) source ||= "ESPN";
    else if ((rows = from(bref)).length) source ||= "Basketball-Reference";
    const mine = players.map((p) => ({ p, key: nameKey((p.line.slug ?? "").replace(/-/g, " ") || p.line.n) }));
    const find = (key: string) => mine.find((x) => x.key === key)?.p ?? mine.find((x) => sameName(x.key, key))?.p;

    const listOf: Injury[] = [];
    const add = (key: string, name: string, status: InjuryStatus, reason: string, extra: Partial<Injury>, p?: Agg) => {
      const s = season.find((x) => x.key === key) ?? season.find((x) => sameName(x.key, key));
      // Нет ни в протоколах, ни в сезонной статистике: в этом сезоне не играл, на прогноз не влияет
      const mpg = Math.max(p?.mpg ?? 0, s?.mpg ?? 0);
      if (!mpg && status !== "Out") return;
      const impact = mpg
        ? impactOf({ mpg, usg: p?.usg ?? null, ppg: p?.played ? p.avg("pts") : null, missed: p ? p.missed : games.length, big: /C/.test(s?.pos ?? p?.line.role ?? ""), season: s }, status, games.length, scale)
        : undefined;
      if (impact && !games.length) {
        // Протоколов нет: насколько давно выбыл, неизвестно, поэтому учитываем вполсилы
        for (const k of ["pp", "off", "def", "total", "weight"] as const) impact[k] = r1(impact[k] * 0.5);
      }
      listOf.push({ name, flag: null, nat: null, photo: null, pos: s?.pos ?? p?.line.role ?? null, reason, unsure: status !== "Out", status, id: p?.id, slug: p?.line.slug, impact, ...extra });
    };
    if (rows.length) {
      official = true;
      for (const r of rows) {
        if (r.status === "Available" || /two-way|on assignment|g league/i.test(r.reason)) continue;
        const p = find(r.key);
        add(r.key, p?.line.n ?? r.name, r.status, ruReason(r.reason), p ? photoOf(p) : {}, p);
      }
    } else if (listed?.[which].length) {
      official = true;
      source ||= "Flashscore";
      for (const i of listed[which]) {
        const key = nameKey((i.slug ?? "").replace(/-/g, " ") || i.name);
        add(key, i.name, i.unsure ? "Questionable" : "Out", i.reason, { flag: i.flag, nat: i.nat, photo: i.photo }, players.find((p) => p.id === i.id) ?? find(key));
      }
    } else {
      for (const i of predictLosses(squads[which], "basketball")) {
        const p = players.find((x) => x.id === i.id);
        // Это не подтверждённая травма: шанс, что игрока снова не будет, не стопроцентный
        add(nameKey((i.slug ?? "").replace(/-/g, " ") || i.name), i.name, "Doubtful", i.reason, { ...i }, p);
      }
    }
    listOf.sort((a, b) => (a.impact?.pp ?? 0) - (b.impact?.pp ?? 0) || (b.impact?.mpg ?? 0) - (a.impact?.mpg ?? 0));
    return { list: listOf.slice(0, 14), games: games.length };
  };
  const [h, a] = [side("home"), side("away")];
  const [home, away] = [teamImpact(h.list, h.games, scale), teamImpact(a.list, a.games, scale)];
  const protocols = joinChecks(squads.home.checks, squads.away.checks);

  // Новость о составе вышла, а линия ещё прежняя: недостающую часть сдвига добавляем сами
  const net = home.pp - away.pp;
  const fair = fairHome(en);
  const now = Date.now();
  let ref = prev?.ref ?? null;
  let late = 0;
  if (fair != null) {
    if (ref && now - ref.at < 4 * HOUR) {
      const want = net - ref.net;
      const moved = (fair - ref.p) * 100;
      const left = want - moved;
      if (Math.abs(want) >= 3 && Math.sign(left) === Math.sign(want) && Math.abs(left) > 1.5) late = r1(clamp(left, -12, 12));
    } else ref = null;
    if (!late) ref = { p: fair, net, at: now };
  }

  const impact: Impact = {
    at: now,
    home,
    away,
    uncertain: [home, away].some((t) => t.starters >= 3 || t.minutes > 0.3),
    late,
    ref,
    games: Math.max(h.games, a.games),
    checks: [...checks, ...protocols],
    sig: [...h.list, ...a.list].filter((i) => (i.impact?.weight ?? 0) > 0 && i.impact!.tier < 3).map((i) => `${i.name}:${i.status}`).sort().join("|"),
  };
  return { injuries: { home: h.list, away: a.list }, impact, official, source: source || protocols.find((c) => c.status === "ok")?.name || "нет данных", squads };
}

const photoOf = (p: Agg): Partial<Injury> => ({ photo: photoUrl(p.line.ph), flag: countryFlagUrl(p.line.nat), nat: p.line.nat ?? null });

/** Пятёрка с Rotowire, где игроки узнаны в протоколах: так у них есть фото и номер. */
export async function rosterFive(slug: string, opp: string, ts: number, squad: Squad): Promise<Lineup | null> {
  const t = await rotowire(slug, opp, ts);
  // Подтверждение задолго до матча означает, что на странице ещё вчерашняя встреча тех же команд
  if (!t || (t.confirmed && ts - Date.now() > 3 * HOUR)) return null;
  const { players, games } = aggregate(squad);
  const mine = players.map((p) => ({ p, key: nameKey((p.line.slug ?? "").replace(/-/g, " ") || p.line.n) }));
  const five = t.five.map(({ name, pos }): Player => {
    const key = nameKey(name);
    const p = mine.find((x) => sameName(x.key, key))?.p;
    return {
      id: p?.id ?? key,
      name: p?.line.n ?? name,
      number: p?.line.num ?? null,
      flag: countryFlagUrl(p?.line.nat),
      nat: p?.line.nat ?? null,
      photo: photoUrl(p?.line.ph),
      role: pos,
      rating: p?.avg("rt") ? Math.round(p.avg("rt") * 10) / 10 : null,
      freq: p ? `в старте ${p.started} из ${games.length}` : undefined,
    };
  });
  const ids = new Set(five.map((p) => p.id));
  return {
    formation: null,
    units: [{ name: "Стартовая пятёрка", rows: [five.slice(0, 3), five.slice(3)] }],
    bench: players
      .filter((p) => !ids.has(p.id) && p.streak === 0)
      .sort((a, b) => b.mpg - a.mpg)
      .slice(0, 7)
      .map((p) => ({ id: p.id, name: p.line.n, number: p.line.num ?? null, flag: countryFlagUrl(p.line.nat), nat: p.line.nat ?? null, photo: photoUrl(p.line.ph), role: p.line.role ?? null, rating: null, freq: `${Math.round(p.mpg)} мин за матч` })),
    confirmed: t.confirmed,
    source: { name: "Rotowire", status: t.confirmed ? "ok" : "fallback", note: t.confirmed ? "Клуб подтвердил пятёрку" : "Ожидаемая пятёрка с учётом сегодняшних травм" },
  };
}

/** Три самых результативных игрока сезона НБА по версии ESPN. */
export async function nbaSeasonLeaders(ev: EvFull): Promise<{ home: Leader[]; away: Leader[]; label: string; source: SourceTag } | null> {
  type P = { n: string; t: string; ph: string | null; pos: string; g: number; pts: number; reb: number; ast: number; min: number };
  const year = seasonOf(ev.ts).end;
  const list = await persisted(`espn-nba-season:${year}`, 6 * HOUR, async () => {
    const d = await getJson<any>(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/statistics/byathlete?limit=300&sort=offensive.avgPoints:desc&page=1&season=${year}&seasontype=2`, { timeout: 20_000 });
    const at = (cat: string, name: string) => {
      const i = (d.categories ?? []).findIndex((c: any) => c.name === cat);
      return [i, d.categories?.[i]?.names?.indexOf(name) ?? -1] as const;
    };
    const idx = { g: at("general", "gamesPlayed"), min: at("general", "avgMinutes"), reb: at("general", "avgRebounds"), pts: at("offensive", "avgPoints"), ast: at("offensive", "avgAssists") };
    return (d.athletes ?? []).map((a: any): P => {
      const v = ([i, j]: readonly [number, number]) => parseFloat(a.categories?.[i]?.totals?.[j]) || 0;
      return { n: a.athlete.displayName, t: nick(a.athlete.teamName ?? ""), ph: espnHeadshot(a.athlete), pos: a.athlete.position?.abbreviation ?? "", g: v(idx.g), pts: v(idx.pts), reb: v(idx.reb), ast: v(idx.ast), min: v(idx.min) };
    });
  });
  const n1 = (x: number) => x.toFixed(1).replace(".", ",");
  const top = (slug: string): Leader[] => {
    const mine = (list as P[]).filter((p) => p.t && p.t === nick(slug));
    const most = Math.max(0, ...mine.map((p) => p.g));
    return mine
      .filter((p) => p.g >= most * 0.3)
      .sort((a, b) => b.pts - a.pts)
      .slice(0, 3)
      .map((p) => ({ name: p.n, photo: p.ph, flag: null, sub: `${p.pos} · подб. ${n1(p.reb)} · пер. ${n1(p.ast)} · ${Math.round(p.min)} мин · игр ${p.g}`, value: p.pts, text: `${n1(p.pts)} очк.` }));
  };
  const [home, away] = [top(ev.ref!.hs), top(ev.ref!.as)];
  return home.length || away.length ? { home, away, label: "Очки за игру · сезон", source: { name: "ESPN · сезон", status: "ok" } } : null;
}
