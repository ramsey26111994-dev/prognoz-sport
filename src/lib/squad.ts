import type { Cat, EvFull, Game, Injury, Leader, Lineup, Player, SourceCheck } from "./types";
import { fetchGameSheet, photoUrl, type GameSheet, type PlayerLine, type SheetSide } from "./flashscore";
import { countryFlagUrl, getJson } from "./http";
import { persisted, statusOf, warm } from "./cache";
import { uniqueLeaders } from "./leaders";
import { espnHeadshot } from "./leagues";

/**
 * Составы, лидеры и потери по протоколам последних сыгранных матчей.
 * Это вывод модели, а не официальный список: каждое место, где он показан, подписано соответственно.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/";
export const RECENT = 6;

export const isNcaa = (ev: EvFull) => ev.cat === "basketball" && /NCAA/i.test(`${ev.league} ${ev.ref?.url ?? ""}`);

/** Матч команды с её стороной протокола. Порядок: от свежих к старым. */
export interface TeamGame {
  ts: number;
  id: string;
  side: SheetSide;
}

export interface Squad {
  games: TeamGame[];
  checks: SourceCheck[];
}

const sheetKey = (id: string) => `sheet2:${id}`;
const listed = (s: GameSheet) => s.home.players.length + s.away.players.length > 0;

function sheet(g: Game, cat: Cat): Promise<GameSheet> {
  // Протокол сыгранного матча не меняется. Пустой перепроверяем: его могли ещё не выложить
  const ttl = (s: GameSheet) => (listed(s) ? 21 * DAY : Date.now() - g.ts < 12 * HOUR ? HOUR : 5 * DAY);
  return persisted(sheetKey(g.id), ttl, () => fetchGameSheet(g.id, cat), 20 * 60_000);
}

// ---------- NCAA: у Flashscore протоколов нет, берём ESPN и узнаём матч по времени и счёту ----------

interface NcaaGame {
  id: string;
  ts: number;
  h: string;
  a: string;
  hs: number;
  as: number;
}

const etDate = (ts: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(ts).replace(/-/g, "");

async function ncaaDay(path: string, date: string): Promise<NcaaGame[]> {
  const past = date < etDate(Date.now() - 12 * HOUR);
  return persisted(
    `espn-day:${path}:${date}`,
    past ? 21 * DAY : 20 * 60_000,
    async () => {
      const d = await getJson<any>(`${ESPN}${path}/scoreboard?groups=50&limit=400&dates=${date}`, { timeout: 15_000 });
      return (d.events ?? []).map((e: any): NcaaGame => {
        const cs = e.competitions?.[0]?.competitors ?? [];
        const [h, a] = ["home", "away"].map((x) => cs.find((c: any) => c.homeAway === x));
        return { id: e.id, ts: Date.parse(e.date), h: h?.team?.id ?? "", a: a?.team?.id ?? "", hs: +(h?.score ?? 0), as: +(a?.score ?? 0) };
      });
    },
  );
}

async function ncaaSheet(path: string, g: Game): Promise<SheetSide | null> {
  const list = await ncaaDay(path, etDate(g.ts));
  const [lo, hi] = [Math.min(g.gf, g.ga), Math.max(g.gf, g.ga)];
  const same = list.filter((x) => Math.abs(x.ts - g.ts) < 100 * 60_000 && Math.min(x.hs, x.as) === lo && Math.max(x.hs, x.as) === hi);
  if (same.length !== 1) return null;
  const m = same[0];
  const teamId = m.hs === g.gf ? m.h : m.a;
  const box = await persisted(`espn-box:${m.id}`, 21 * DAY, async () => {
    const d = await getJson<any>(`${ESPN}${path}/summary?event=${m.id}`, { timeout: 15_000 });
    const out: Record<string, PlayerLine[]> = {};
    for (const t of d.boxscore?.players ?? []) {
      const st = t.statistics?.[0];
      const at = (vals: string[], k: string) => vals?.[(st.labels ?? st.names ?? []).indexOf(k)] ?? "0";
      out[t.team.id] = (st?.athletes ?? []).map((x: any): PlayerLine => {
        const min = x.didNotPlay ? 0 : parseFloat(at(x.stats, "MIN")) || 0;
        const base = {
          id: x.athlete.id,
          n: x.athlete.displayName,
          ph: espnHeadshot(x.athlete) ?? undefined,
          num: x.athlete.jersey,
          role: x.athlete.position?.abbreviation,
          ...(x.starter ? { s: 1 as const } : {}),
        };
        if (!min) return base;
        const num = (k: string) => parseFloat(at(x.stats, k)) || 0;
        const tries = (k: string) => parseFloat(at(x.stats, k).split("-")[1]) || 0;
        return { ...base, p: 1, min, pts: num("PTS"), reb: num("REB"), ast: num("AST"), tov: num("TO"), blk: num("BLK"), stl: num("STL"), fga: tries("FG"), fta: tries("FT") };
      });
    }
    return out;
  });
  const players = box[teamId] ?? [];
  if (!players.length) return null;
  const five = players.filter((p) => p.s).map((p) => p.id);
  return { formation: null, units: five.length >= 5 ? [{ name: "Стартовая пятёрка", rows: [five.slice(0, 3), five.slice(3)] }] : [], players };
}

/** Протоколы последних матчей обеих команд. */
export async function loadSquads(ev: EvFull, home: Game[], away: Game[], n = RECENT): Promise<{ home: Squad; away: Squad }> {
  const ncaa = isNcaa(ev);
  const path = /\(Ж\)|Женщин|women/i.test(`${ev.home} ${ev.league} ${ev.ref?.url ?? ""}`) ? "womens-college-basketball" : "mens-college-basketball";
  const name = ncaa ? "ESPN · протоколы NCAA" : "Flashscore · протоколы матчей";
  const recent = [home, away].map((gs) => gs.filter((g) => Date.now() - g.ts < 150 * DAY).slice(0, n));
  if (!ncaa) await warm(recent.flat().map((g) => sheetKey(g.id)));

  const build = async (games: Game[]): Promise<Squad> => {
    let err: SourceCheck["status"] | null = null;
    const got = await Promise.all(
      games.map(async (g): Promise<TeamGame | null> => {
        try {
          const side = ncaa ? await ncaaSheet(path, g) : (await sheet(g, ev.cat))[g.home ? "home" : "away"];
          return side?.players.length ? { ts: g.ts, id: g.id, side } : null;
        } catch (e) {
          err ??= statusOf(e);
          return null;
        }
      }),
    );
    // Матч NCAA узнаём по времени и счёту, и изредка совпадает чужой. Чужую заявку выдаёт то, что в ней почти нет игроков из остальных матчей
    const all = got.filter((x): x is TeamGame => !!x);
    const ok = all.filter((g) => {
      if (all.length < 3 || !fullSheet(g)) return true;
      const others = new Set(all.filter((x) => x !== g).flatMap((x) => x.side.players.map((p) => p.id)));
      return g.side.players.filter((p) => others.has(p.id)).length / g.side.players.length >= 0.35;
    });
    return { games: ok, checks: [{ name, status: ok.length ? "ok" : (err ?? "empty"), note: ok.length ? `${ok.length} из ${games.length} матчей` : undefined }] };
  };
  const [h, a] = await Promise.all(recent.map(build));
  return { home: h, away: a };
}

/** Сводит проверки двух команд в одну строку: успех хотя бы у одной считается успехом. */
export function joinChecks(...lists: SourceCheck[][]): SourceCheck[] {
  const m = new Map<string, SourceCheck>();
  for (const c of lists.flat()) {
    const old = m.get(c.name);
    if (!old || (old.status !== "ok" && c.status === "ok")) m.set(c.name, c);
  }
  return [...m.values()];
}

// ---------- Сводка по игрокам ----------

export interface Agg {
  id: string;
  line: PlayerLine;
  /** Матчи, где игрок выходил, и где был в старте */
  played: number;
  started: number;
  mpg: number;
  /** Сколько последних матчей подряд пропущено, и сколько всего */
  streak: number;
  missed: number;
  /** Команда вызывала его в заявку последнего матча */
  inLast: boolean;
  avg: (k: "pts" | "reb" | "ast" | "g" | "a" | "rt" | "blk" | "stl") => number;
  sum: (k: "g" | "a") => number;
  usg: number | null;
}

/** Заявка матча известна: видно, кого в ней не было. По одним голам этого не понять. */
const fullSheet = (g: TeamGame) => g.side.players.filter((p) => p.p || p.s).length >= 7;

export function aggregate(sq: Squad): { players: Agg[]; games: TeamGame[] } {
  const full = sq.games.filter(fullSheet);
  const games = full.length ? full : sq.games;
  const m = new Map<string, { line: PlayerLine; at: { i: number; p: PlayerLine }[] }>();
  games.forEach((g, i) => {
    for (const p of g.side.players) {
      const x = m.get(p.id) ?? { line: { ...p }, at: [] };
      for (const k of ["ph", "nat", "num", "role", "slug"] as const) x.line[k] ??= p[k];
      x.at.push({ i, p });
      m.set(p.id, x);
    }
  });
  const teamUse = games.map((g) => {
    const s = (k: "fga" | "fta" | "tov" | "min") => g.side.players.reduce((t, p) => t + (p[k] ?? 0), 0);
    return { poss: s("fga") + 0.44 * s("fta") + s("tov"), min: s("min") };
  });
  const players = [...m].map(([id, { line, at }]): Agg => {
    const on = at.filter((x) => x.p.p);
    const mean = (k: keyof PlayerLine) => {
      const v = on.map((x) => x.p[k]).filter((y): y is number => typeof y === "number");
      return v.length ? v.reduce((t, y) => t + y, 0) / v.length : 0;
    };
    let [own, avail] = [0, 0];
    for (const { i, p } of on) {
      own += (p.fga ?? 0) + 0.44 * (p.fta ?? 0) + (p.tov ?? 0);
      if (teamUse[i].min) avail += (teamUse[i].poss * (p.min ?? 0) * 5) / teamUse[i].min;
    }
    const first = on.length ? Math.min(...on.map((x) => x.i)) : games.length;
    return {
      id,
      line,
      played: on.length,
      started: at.filter((x) => x.p.s).length,
      mpg: mean("min"),
      streak: first,
      missed: games.length - on.length,
      inLast: at.some((x) => x.i === 0),
      avg: mean,
      sum: (k) => on.reduce((t, x) => t + (x.p[k] ?? 0), 0),
      usg: avail > 0 ? Math.round((own / avail) * 1000) / 10 : null,
    };
  });
  return { players, games };
}

const isGoalie = (p: PlayerLine) => Boolean(p.gk) || /^\(?вр?\)?$/i.test(p.role ?? "");
const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;

/** Есть ли полные заявки хотя бы трёх матчей: без них о пропусках судить нельзя. */
export const canJudge = (sq: Squad) => sq.games.length >= 3 && sq.games.every(fullSheet);

/** Основные игроки, которых не было в последних матчах: вероятные потери, если официального списка нет. */
export function predictLosses(sq: Squad, cat: Cat): Injury[] {
  const { players, games } = aggregate(sq);
  if (games.length < 3 || !games.every(fullSheet)) return [];
  return players
    .filter((p) => {
      // Вратари играют по очереди: пропуск матча у них ничего не значит
      if (!p.streak || isGoalie(p.line)) return false;
      const before = games.length - p.streak;
      if (before < 2) return false;
      const share = p.played / before;
      if (cat === "basketball") return share >= 0.66 && p.mpg >= 12;
      if (cat === "football") return !p.inLast && p.started / before >= 0.6;
      return share >= 0.75;
    })
    .sort((a, b) => b.mpg - a.mpg || b.started - a.started || b.played - a.played)
    .slice(0, 7)
    .map((p) => ({
      name: p.line.n,
      id: p.id,
      slug: p.line.slug,
      flag: countryFlagUrl(p.line.nat),
      nat: p.line.nat ?? null,
      photo: photoUrl(p.line.ph),
      pos: p.line.role ?? null,
      reason: `Не играл ${p.streak} ${plural(p.streak, "последний матч", "последних матча", "последних матчей")}, до этого выходил в ${p.played} из ${games.length - p.streak}`,
      unsure: true,
      predicted: true,
    }));
}

const toPlayer = (p: Agg, games: number): Player => ({
  id: p.id,
  name: p.line.n,
  number: p.line.num ?? null,
  flag: countryFlagUrl(p.line.nat),
  nat: p.line.nat ?? null,
  photo: photoUrl(p.line.ph),
  role: p.line.role ?? null,
  rating: p.avg("rt") ? Math.round(p.avg("rt") * 10) / 10 : null,
  freq: p.started ? `в старте ${p.started} из ${games}` : `играл в ${p.played} из ${games}`,
});

/** Прогнозируемый состав: любимая схема, на каждую позицию самый частый в старте из доступных. */
export function predictLineup(sq: Squad, cat: Cat, out: Injury[]): Lineup | null {
  const withUnits = sq.games.filter((g) => g.side.units.flatMap((u) => u.rows.flat()).length >= 5);
  if (!withUnits.length) return null;
  const { players, games } = aggregate({ ...sq, games: withUnits });
  const gone = (p: Agg) => out.some((o) => (!o.unsure || o.predicted) && (o.id === p.id || (!!o.slug && o.slug === p.line.slug)));
  const free = players.filter((p) => !gone(p));
  const rank = (a: Agg, b: Agg) => b.started - a.started || b.played - a.played || b.mpg - a.mpg;
  const source = { name: "Прогноз модели", status: "fallback" as const, note: games.length === 1 ? "По одному последнему матчу" : `По ${games.length} последним матчам` };

  if (cat === "basketball") {
    const five = [...free].sort((a, b) => b.started - a.started || b.mpg - a.mpg).slice(0, 5);
    if (five.length < 5) return null;
    return {
      formation: null,
      units: [{ name: "Стартовая пятёрка", rows: [five.slice(0, 3), five.slice(3)].map((r) => r.map((p) => toPlayer(p, games.length))) }],
      bench: free.filter((p) => !five.includes(p)).sort((a, b) => b.mpg - a.mpg).slice(0, 7).map((p) => toPlayer(p, games.length)),
      confirmed: false,
      predicted: true,
      source,
    };
  }

  // Самая частая схема; при равенстве та, что была в более свежем матче
  const freq = new Map<string, number>();
  for (const g of withUnits) freq.set(g.side.formation ?? "", (freq.get(g.side.formation ?? "") ?? 0) + 1);
  const base = withUnits.reduce((a, b) => ((freq.get(b.side.formation ?? "") ?? 0) > (freq.get(a.side.formation ?? "") ?? 0) ? b : a));

  // Насколько часто игрок занимал эту линию: считаем долю глубины, чтобы сопоставлять 4-3-3 и 4-2-3-1
  const depth = (g: TeamGame, id: string) => {
    for (const u of g.side.units) {
      const i = u.rows.findIndex((r) => r.includes(id));
      if (i >= 0) return i === 0 ? 0 : i / (u.rows.length - 1);
    }
    return null;
  };
  const used = new Set<string>();
  const units = base.side.units.map((u) => ({
    name: u.name,
    rows: u.rows.map((row, ri) => {
      const want = ri === 0 ? 0 : ri / Math.max(1, u.rows.length - 1);
      const score = (p: Agg) => {
        let s = 0;
        for (const g of withUnits) {
          const d = depth(g, p.id);
          if (d != null && Math.abs(d - want) < 0.21 && (d === 0) === (want === 0)) s += 1;
        }
        return s + (row.includes(p.id) ? 0.5 : 0);
      };
      const picked = free
        .filter((p) => !used.has(p.id))
        .map((p) => ({ p, s: score(p) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || rank(a.p, b.p))
        .slice(0, row.length)
        .map((x) => x.p);
      picked.forEach((p) => used.add(p.id));
      // Порядок слева направо как в исходном матче, новички встают на освободившиеся места
      const kept = row.map((id) => picked.find((p) => p.id === id) ?? null);
      const rest = picked.filter((p) => !row.includes(p.id));
      return kept.map((p) => p ?? rest.shift()).filter((p): p is Agg => !!p);
    }),
  }));
  // Если на линию не хватило подходящих, добираем самых частых из оставшихся
  units.forEach((u, ui) =>
    u.rows.forEach((r, ri) => {
      while (r.length < base.side.units[ui].rows[ri].length) {
        const add = free.filter((p) => !used.has(p.id) && (ri > 0) === !isGoalie(p.line)).sort(rank)[0];
        if (!add) break;
        used.add(add.id);
        r.push(add);
      }
    }),
  );
  return {
    formation: base.side.formation,
    units: units.map((u) => ({ name: u.name, rows: u.rows.filter((r) => r.length).map((r) => r.map((p) => toPlayer(p, games.length))) })),
    bench: free.filter((p) => !used.has(p.id)).sort((a, b) => b.played - a.played || b.mpg - a.mpg).slice(0, 9).map((p) => toPlayer(p, games.length)),
    confirmed: false,
    predicted: true,
    source,
  };
}

const f1 = (x: number) => x.toFixed(1).replace(".", ",");

/** Лучшие игроки по протоколам последних матчей. */
export function recentLeaders(sq: Squad, cat: Cat): { list: Leader[]; games: number } {
  const { players, games } = aggregate(sq);
  const make = (p: Agg, value: number, text: string, extra: (string | false | undefined)[]): Leader => ({
    name: p.line.n,
    photo: photoUrl(p.line.ph),
    flag: countryFlagUrl(p.line.nat),
    sub: extra.filter(Boolean).join(" · "),
    value: Math.round(value * 10) / 10,
    text,
    number: p.line.num ?? null,
    role: p.line.role ?? null,
  });
  // Без полной заявки в протокол попадают только забивавшие, и число их выходов на поле неизвестно
  const full = games.every(fullSheet);
  const seen = (p: Agg) => (full ? `игр ${p.played}` : `очки в ${p.played} из ${games.length} матчей`);
  const enough = players.filter((p) => p.played >= (full ? Math.min(2, Math.ceil(games.length / 2)) : 1));
  const top = (score: (p: Agg) => number) => [...enough].filter((p) => score(p) > 0).sort((a, b) => score(b) - score(a)).slice(0, 3);
  const role = (p: Agg) => p.line.role;
  let list: Leader[] = [];
  if (cat === "basketball" || cat === "volleyball")
    list = top((p) => p.avg("pts") + 0.01 * p.mpg).map((p) =>
      make(p, p.avg("pts"), `${f1(p.avg("pts"))} очк.`, [role(p), p.avg("reb") > 0 && `подб. ${f1(p.avg("reb"))}`, p.avg("ast") > 0 && `пер. ${f1(p.avg("ast"))}`, p.mpg > 0 && `${Math.round(p.mpg)} мин`]),
    );
  else {
    const pts = (p: Agg) => p.sum("g") + p.sum("a");
    const byPts = top((p) => (pts(p) ? pts(p) + 0.1 * p.sum("g") + 0.001 * p.avg("rt") : 0));
    list = byPts.map((p) => make(p, pts(p), `${p.sum("g")} + ${p.sum("a")}`, [role(p), seen(p), p.avg("rt") > 0 && `оценка ${f1(p.avg("rt"))}`]));
    // Мало забивали: дополняем по оценке, иначе по числу выходов в старте
    for (const p of [...enough].sort((a, b) => b.avg("rt") - a.avg("rt") || b.started - a.started || b.mpg - a.mpg)) {
      if (list.length >= 3) break;
      if (byPts.includes(p) || (!p.avg("rt") && !p.started && !p.mpg)) continue;
      const rt = p.avg("rt");
      list.push(make(p, rt || p.started, rt ? `${f1(rt)}` : `${p.started} в старте`, [role(p), rt ? "средняя оценка" : `игр ${p.played} из ${games.length}`]));
    }
  }
  return { list: uniqueLeaders(list), games: games.length };
}
