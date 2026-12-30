import type { Cat, EvFull, Game, Injury, Lineup, LineUnit, Odds, Player, SourceTag, TableRow } from "./types";
import { countryFlagUrl, getJson, getRes, getText, initials, norm } from "./http";
import { gameResult } from "./game";

// Проект 46 — русскоязычная локаль; проект 2 — международные линии (Betfair, bet365, Tipsport).
const FEED = "https://46.flashscore.ninja/46/x/feed/";
const DS = "https://global.ds.lsapp.eu/";
const IMG = "https://static.flashscore.com/res/image/data/";
export const WEB = "https://www.flashscorekz.com/";
const H = { "x-fsign": "SW9D1eZo", Referer: "https://www.flashscorekz.com/" };

const cdnUrl = (part: string): string => {
  // Некоторые источники отдают уже готовый абсолютный URL. Не нужно
  // превращать его в «static.flashscore.com/.../https://...» — из-за этого
  // браузер получает битую ссылку и показывает инициалы.
  if (/^https?:\/\//i.test(part)) return part;
  if (part.startsWith("//")) return `https:${part}`;
  if (/^static\.flashscore\.com\//i.test(part)) return `https://${part}`;
  // Иногда API отдаёт путь уже с каталогом CDN. Не прибавляем IMG второй
  // раз: получилась бы несуществующая ссылка и монограмма вместо фото.
  const clean = part.replace(/^\/+/, "");
  const marker = "res/image/data/";
  const at = clean.toLowerCase().indexOf(marker);
  return IMG + (at >= 0 ? clean.slice(at + marker.length) : clean);
};

const img = (p?: string | null) => {
  if (!p) return null;
  const part = String(p)
    .split(";")
    .map((s) => s.trim())
    .find((s) => /^(?:https?:)?\/\//i.test(s) || /\.(png|jpe?g|svg|webp)(?:[?#].*)?$/i.test(s));
  return part ? cdnUrl(part) : null;
};
type F = Record<string, string>;

function blocks(text: string): F[] {
  return text.split("~").map((b) => {
    const f: F = {};
    for (const x of b.split("¬")) {
      const i = x.indexOf("÷");
      if (i > 0) f[x.slice(0, i)] = x.slice(i + 1);
    }
    return f;
  });
}

export const FS_SPORTS: { id: number; cat: Cat; name: string }[] = [
  { id: 1, cat: "football", name: "Футбол" },
  { id: 4, cat: "hockey", name: "Хоккей" },
  { id: 3, cat: "basketball", name: "Баскетбол" },
  { id: 2, cat: "tennis", name: "Теннис" },
  { id: 12, cat: "volleyball", name: "Волейбол" },
];

const PRIO: [RegExp, number][] = [
  [/hockey\/(russia\/khl|usa\/nhl)\/|basketball\/usa\/nba\/|football\/(england\/premier-league|europe\/champions-league)\//, 100],
  [/football\/(spain\/laliga|italy\/serie-a|germany\/bundesliga|france\/ligue-1|russia\/premier-league|europe)\//, 92],
  [/basketball\/europe\/(euroleague|eurocup)\/|hockey\/(finland\/liiga|czech-republic\/extraliga|sweden\/shl)\//, 88],
  [/hockey\/(russia\/(vhl|mhl)|switzerland\/national-league|germany\/del|austria\/ice)/, 80],
  [/tennis\/(atp|wta)-singles\//, 78],
  [/basketball\/(russia|europe\/champions|spain\/acb|usa\/ncaa)|volleyball\/(russia|italy|poland|turkey|europe|world)|hockey\/united-kingdom/, 72],
  [/football\/(england|spain|italy|germany|france|portugal|netherlands|turkey|greece|belgium|scotland|brazil|argentina)\//, 66],
  [/^\/hockey\//, 60],
  [/^\/volleyball\/|challenger|itf-(men|women)-singles/, 52],
  [/^\/basketball\//, 46],
  [/^\/football\//, 42],
];

const prioOf = (url: string) => {
  const base = PRIO.find(([re]) => re.test(url))?.[1] ?? 28;
  return /u1\d|u2\d|doubles|amateur|friendly/.test(url) ? base - 20 : base;
};

const LIVE: Record<string, string> = {
  "12": "1-й тайм", "13": "2-й тайм", "38": "Перерыв", "6": "Овертайм", "7": "Пенальти",
  "14": "1-й период", "15": "2-й период", "16": "3-й период", "46": "Перерыв",
  "22": "1-я четверть", "23": "2-я четверть", "24": "3-я четверть", "25": "4-я четверть",
  "17": "1-й сет", "18": "2-й сет", "19": "3-й сет", "20": "4-й сет", "21": "5-й сет",
};
/** Матч закончен, но не доигран: ставки по нему возвращаются */
const NOT_PLAYED: Record<string, string> = { "8": "Отказ", "9": "Неявка", "54": "Тех. поражение" };
const OFF = new Set(["4", "5", "9", "36", "37", "54"]);
const PERIODS = [["BA", "BB"], ["BC", "BD"], ["BE", "BF"], ["BG", "BH"], ["BI", "BJ"]] as const;
const num = (v?: string) => (v == null || v === "" || !isFinite(+v) ? null : +v);
const title = (s: string) => s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const COUNTRY: Record<string, string> = { США: "США", ОАЭ: "ОАЭ", ЮАР: "ЮАР" };

function detectSurface(za: string): string | null {
  const l = za.toLowerCase();
  if (l.includes("грунт") || l.includes("clay")) return "Грунт";
  if (l.includes("трав") || l.includes("grass")) return "Трава";
  if (l.includes("ковер") || l.includes("ковёр") || l.includes("carpet")) return "Ковёр";
  if (l.includes("хард") || l.includes("hard") || l.includes("indoor")) return "Хард";
  return null;
}

function regulation(cat: Cat, ac: string, hs: number | null, as: number | null, per: [number, number][]): [number, number] | null {
  if (hs == null || as == null) return null;
  const extra = ac === "10" || ac === "11";
  const n = cat === "football" ? 2 : cat === "hockey" ? 3 : 0;
  if (!extra || !n) return [hs, as];
  if (per.length >= n) return per.slice(0, n).reduce((s, p) => [s[0] + p[0], s[1] + p[1]], [0, 0] as [number, number]);
  const m = Math.min(hs, as);
  return [m, m];
}

export async function fetchDay(sport: (typeof FS_SPORTS)[number], day: number): Promise<EvFull[]> {
  const text = await getText(`${FEED}f_${sport.id}_${day}_3_ru_1`, { headers: H });
  const out: EvFull[] = [];
  let z: F = {};
  for (const f of blocks(text)) {
    if (f.ZA) {
      z = f;
      continue;
    }
    if (!f.AA || !f.AE || !f.AF || !f.AD) continue;
    const i = z.ZA.indexOf(": ");
    const cRaw = i > 0 ? z.ZA.slice(0, i) : "";
    const league = (i > 0 ? z.ZA.slice(i + 2) : z.ZA).replace(/^(ФОНБЕТ|OLIMPBET -|Olimpbet)\s*/i, "");
    const hs = num(f.AG);
    const as = num(f.AH);
    const ac = f.AC ?? "1";
    const periods = PERIODS.map(([a, b]) => [num(f[a]), num(f[b])]).filter((p) => p[0] != null && p[1] != null) as [number, number][];
    if (sport.cat === "football" && f.BA == null && f.BC != null && periods.length === 1 && hs != null && as != null)
      periods.unshift([hs - periods[0][0], as - periods[0][1]]);
    const state: EvFull["state"] = OFF.has(ac) ? "off" : f.AB === "3" ? (hs == null || as == null ? "off" : "post") : f.AB === "2" ? "in" : "pre";
    let status = "";
    if (state === "post") status = ac === "10" ? "ОТ" : ac === "11" ? (sport.cat === "hockey" ? "Буллиты" : "Пенальти") : (NOT_PLAYED[ac] ?? "Завершён");
    if (state === "in") {
      status = LIVE[ac] ?? "Идёт";
      const start = num(f.AO);
      if (sport.cat === "football" && start && (ac === "12" || ac === "13")) {
        const m = Math.floor((Date.now() / 1000 - start) / 60) + 1;
        const base = ac === "13" ? 45 : 0;
        status = m > 45 ? `${base + 45}+′` : `${base + Math.max(1, m)}′`;
      }
    }
    const url = z.ZL ?? "";
    const surface = sport.cat === "tennis" ? (detectSurface(z.ZA) ?? "Хард") : null;
    const hCountryRaw = f.FU || f.CC || undefined;
    const aCountryRaw = f.FV || undefined;
    const hFlag = sport.cat === "tennis" ? countryFlagUrl(hCountryRaw) : null;
    const aFlag = sport.cat === "tennis" ? countryFlagUrl(aCountryRaw) : null;
    const hLogo = img(f.OA) ?? hFlag;
    const aLogo = img(f.OB) ?? aFlag;
    out.push({
      key: `fs-${f.AA}`,
      kind: "sport",
      cat: sport.cat,
      sport: sport.name,
      league,
      country: sport.cat === "tennis" ? (surface ?? "ATP/WTA/ITF") : (COUNTRY[cRaw] ?? title(cRaw)),
      leagueKey: `${sport.cat}:${z.ZE ?? z.ZA}`,
      prio: prioOf(url),
      home: f.AE,
      away: f.AF,
      homeAbbr: f.WM || initials(f.AE),
      awayAbbr: f.WN || initials(f.AF),
      homeLogo: hLogo,
      awayLogo: aLogo,
      homeFlag: hFlag,
      awayFlag: aFlag,
      homeCountry: hCountryRaw ?? null,
      awayCountry: aCountryRaw ?? null,
      surface,
      ts: +f.AD * 1000,
      state,
      status,
      hs,
      as,
      periods: periods.length ? periods : undefined,
      bo: sport.cat === "volleyball" ? 5 : sport.cat === "tennis" ? (/grand-slam|roland-garros|wimbledon|us-open|australian-open/i.test(url) && !/women/i.test(url) ? 5 : 3) : null,
      source: "Flashscore",
      reg: state === "post" ? regulation(sport.cat, ac, hs, as, periods) : null,
      ref: {
        id: f.AA,
        h: f.PX ?? "",
        a: f.PY ?? "",
        stage: z.ZC ?? "",
        tour: z.ZE ?? "",
        url,
        hs: f.WU ?? "",
        as: f.WV ?? "",
        hCountry: hCountryRaw,
        aCountry: aCountryRaw,
      },
      ...({ ja: f.JA, jb: f.JB } as object),
    });
  }
  return out;
}

const sameTeamName = (a?: string, b?: string): boolean => {
  const x = norm(a ?? "");
  const y = norm(b ?? "");
  // Не используем неявное «одна строка содержит другую»: названия вроде
  // «Real Madrid» и «Real Madrid Castilla» — разные команды.
  return Boolean(x && y) && x === y;
};

const explicitSide = (value?: string): boolean | null => {
  const side = String(value ?? "").trim().toLowerCase();
  if (["home", "h", "1", "host"].includes(side)) return true;
  if (["away", "a", "2", "guest"].includes(side)) return false;
  return null;
};

/**
 * Определяет, была ли команда из секции домашней в историческом матче.
 * KJ/KK — хозяева/гости; если KS отсутствует, сверяем их с командой секции.
 * Неугаданную сторону не выдаём как факт: иначе зелёный/красный кружок может
 * быть перевёрнут вместе со счётом.
 */
function historicalSide(f: F, kb: number, ev: EvFull): boolean | null {
  // UQ/UO — id хозяев и гостей исторического матча. В секции «Last
  // matches» текущая команда — хозяин (kb=1) или гость (kb=2) upcoming
  // события; в H2H всегда проверяем хозяина upcoming события. ID надёжнее
  // локализованного KS и perspective альтернативной секции.
  const currentId = kb === 2 ? ev.ref?.a : ev.ref?.h;
  const otherId = kb === 2 ? ev.ref?.h : ev.ref?.a;
  if (currentId && f.UQ === currentId && f.UO === otherId) return true;
  if (currentId && f.UO === currentId && f.UQ === otherId) return false;

  const flagged = explicitSide(f.KS);
  if (flagged != null) return flagged;

  // Если source не отдал id, сравниваем только команду секции с KJ/KK.
  // Не угадываем сторону, когда обе команды совпали по нечёткому имени.
  const currentNames = kb === 2 ? [ev.away, ev.ref?.as ?? ""] : [ev.home, ev.ref?.hs ?? ""];
  const homeName = (f.KJ ?? "").replace(/^\*/, "");
  const awayName = (f.KK ?? "").replace(/^\*/, "");
  const homeHit = currentNames.some((name) => sameTeamName(homeName, name));
  const awayHit = currentNames.some((name) => sameTeamName(awayName, name));
  return homeHit === awayHit ? null : homeHit;
}

/** Чистый разбор feed: отдельно проверяется на synthetic-записях без сети. */
export function parseH2H(text: string, ev: EvFull): { home: Game[]; away: Game[]; h2h: Game[] } {
  const res = { home: [] as Game[], away: [] as Game[], h2h: [] as Game[] };
  let ka = 0;
  let kb = 0;
  for (const f of blocks(text)) {
    if (f.KA) {
      if (++ka > 1) break;
      kb = 0;
    }
    if (f.KB) kb++;
    if (!f.KC || !f.KP) continue;
    const ts = +f.KC * 1000;
    const a = num(f.KU);
    const b = num(f.KT);
    if (!Number.isFinite(ts) || a == null || b == null || ts >= ev.ts - 3_600_000) continue;
    const list = kb === 1 ? res.home : kb === 2 ? res.away : res.h2h;
    if (list.length >= (kb === 3 ? 20 : 10)) continue;
    const isHome = historicalSide(f, kb, ev);
    if (isHome == null) continue;
    const gf = isHome ? a : b;
    const ga = isHome ? b : a;
    const surfRaw = f.KE || f.KD || "";
    const surface = surfRaw ? (detectSurface(surfRaw) ?? surfRaw) : null;
    list.push({
      id: f.KP,
      ts,
      opp: ((isHome ? f.KK : f.KJ) ?? "").replace("*", ""),
      oppLogo: img(isHome ? f.ED : f.EC) ?? (ev.cat === "tennis" ? countryFlagUrl(isHome ? f.FV : f.FU) : null),
      home: isHome,
      gf,
      ga,
      r: gameResult({ gf, ga }),
      league: f.KF ?? "",
      surface,
      // AC=8: матч остановлен отказом; снялся тот, кто проиграл
      ...(ev.cat === "tennis" && f.AC === "8" && gf <= ga ? { ret: true } : {}),
    });
  }
  return res;
}

/** Последние матчи обеих сторон (до 10) и очные встречи (до 20). Матчи после старта отбрасываются. */
export async function fetchH2H(ev: EvFull): Promise<{ home: Game[]; away: Game[]; h2h: Game[] }> {
  const text = await getText(`${FEED}df_hh_1_${ev.ref!.id}`, { headers: H });
  return parseH2H(text, ev);
}

export const BOOK_PRIO: Record<string, number> = {
  Pinnacle: 1,
  Betfair: 2,
  bet365: 3,
  DraftKings: 3,
  FanDuel: 3,
  Fonbet: 4,
  "1xBet": 4,
  "William Hill": 4,
  Winline: 5,
  Betboom: 5,
  Tipsport: 5,
  Betano: 5,
  Unibet: 5,
};

function cleanBookName(raw: string): string {
  const s = raw.replace(/\.(ru|kz|cz|com|co\.uk|uk|us|de|it|es)$/i, "").trim();
  if (/^unibet/i.test(s)) return "Unibet";
  if (/^bet365/i.test(s)) return "bet365";
  if (/^1xbet/i.test(s)) return "1xBet";
  if (/^fonbet/i.test(s)) return "Fonbet";
  if (/^draft\s*kings/i.test(s)) return "DraftKings";
  if (/^fanduel/i.test(s)) return "FanDuel";
  if (/^william\s*hill/i.test(s)) return "William Hill";
  if (/^pinnacle/i.test(s)) return "Pinnacle";
  if (/^betfair/i.test(s)) return "Betfair";
  return s;
}

const lineUnit = (x: any): LineUnit | null => (x?.handicap?.type === "SETS" ? "sets" : x?.handicap?.type === "GAMES" ? "games" : null);

/**
 * Котировки из нескольких юрисдикций:
 * - KZ (1xBet, Fonbet) + RU (Winline, Betboom) + GB (Betfair, bet365, William Hill) + CZ (Tipsport).
 * Сохраняем как линию открытия (`open*`), так и актуальную/закрывающую линию для расчёта CLV.
 */
export async function fetchOdds(ev: EvFull, useOpeningAsMain: boolean): Promise<Odds | null> {
  const { ja, jb } = ev as unknown as { ja: string; jb: string };
  const out: Odds = { books: [], ot: [], dc: [], btts: [], totals: [], hcps: [] };
  const geos: [number, string][] =
    ev.prio >= 66
      ? [[46, "KZ"], [46, "RU"], [2, "GB"]]
      : [[46, "KZ"], [46, "RU"], [2, "CZ"]];

  const seenBooks = new Set<string>();
  let failed: unknown = null;
  const results = await Promise.all(
    geos.map(([proj, geo]) =>
      getJson<any>(
        `${DS}odds/pq_graphql?_hash=oce&eventId=${ev.ref!.id}&projectId=${proj}&geoIpCode=${geo}&geoIpSubdivisionCode=${geo}`,
        { headers: H, retries: 0, timeout: 9000 },
      ).catch((e) => {
        failed = e;
        return null;
      }),
    ),
  );
  if (failed && results.every((x) => !x)) throw failed;

  const full = ev.cat === "basketball" ? "FULL_TIME_OVER_TIME" : "FULL_TIME";

  for (const d of results) {
    const root = d?.data?.findOddsByEventId;
    if (!root?.odds?.length) continue;
    const names = new Map<number, string>(
      (root.settings?.bookmakers ?? []).map((b: any) => [b.bookmaker.id, cleanBookName(String(b.bookmaker.name))]),
    );
    const allowed = new Set(["Pinnacle", "Betfair", "bet365", "DraftKings", "FanDuel", "Fonbet", "1xBet", "William Hill", "Winline", "Betboom", "Tipsport", "Betano", "Unibet"]);

    for (const o of root.odds) {
      const book = names.get(o.bookmakerId) ?? "Букмекер";
      if (names.size > 2 && !allowed.has(book)) continue;
      const prio = BOOK_PRIO[book] ?? 6;
      const cur = (x: any) => {
        const v = parseFloat(useOpeningAsMain ? (x?.opening ?? x?.value ?? "") : (x?.value ?? ""));
        return v > 1 ? v : 0;
      };
      const opn = (x: any) => {
        const v = parseFloat(x?.opening ?? "");
        return v > 1 ? v : null;
      };
      const by = (id: string | null) => o.odds.find((x: any) => x.eventParticipantId === id);

      if (o.bettingType === "HOME_DRAW_AWAY" && o.bettingScope === "FULL_TIME" && ev.cat !== "basketball") {
        const [bh, bx, ba] = [by(ja), by(null), by(jb)];
        const [h, x, a] = [cur(bh), cur(bx), cur(ba)];
        if (h && x && a && !seenBooks.has(`1x2:${book}`)) {
          seenBooks.add(`1x2:${book}`);
          out.books.push({ book, prio, h, d: x, a, openH: opn(bh), openD: opn(bx), openA: opn(ba) });
        }
      } else if (o.bettingType === "HOME_AWAY") {
        const [bh, ba] = [by(ja), by(jb)];
        const [h, a] = [cur(bh), cur(ba)];
        if (!h || !a) continue;
        if (ev.cat === "hockey") {
          if (o.bettingScope === "FULL_TIME_OVER_TIME" && !seenBooks.has(`ot:${book}`)) {
            seenBooks.add(`ot:${book}`);
            out.ot.push({ book, prio, h, a, openH: opn(bh), openA: opn(ba) });
          }
        } else if (o.bettingScope === full && !seenBooks.has(`1x2:${book}`)) {
          seenBooks.add(`1x2:${book}`);
          out.books.push({ book, prio, h, d: null, a, openH: opn(bh), openA: opn(ba) });
        }
      } else if (o.bettingType === "DOUBLE_CHANCE" && o.bettingScope === "FULL_TIME") {
        const [hx, xa] = [cur(by(ja)), cur(by(jb))];
        if (hx && xa && !seenBooks.has(`dc:${book}`)) {
          seenBooks.add(`dc:${book}`);
          out.dc.push({ book, prio, hx, xa });
        }
      } else if (o.bettingType === "BOTH_TEAMS_TO_SCORE" && o.bettingScope === "FULL_TIME" && ev.cat === "football") {
        const yItem = o.odds.find((x: any) => x.bothTeamsToScore === true || x.selection === "YES");
        const nItem = o.odds.find((x: any) => x.bothTeamsToScore === false || x.selection === "NO");
        const [yes, no] = [cur(yItem), cur(nItem)];
        if (yes && no && !seenBooks.has(`btts:${book}`)) {
          seenBooks.add(`btts:${book}`);
          out.btts.push({ book, prio, yes, no, openYes: opn(yItem), openNo: opn(nItem) });
        }
      } else if (o.bettingType === "OVER_UNDER" && o.bettingScope === full) {
        const m = new Map<string, { line: number; unit: LineUnit | null; over: number; under: number; openOver: number | null; openUnder: number | null }>();
        for (const x of o.odds) {
          const line = parseFloat(x.handicap?.value ?? "");
          if (!isFinite(line) || Math.abs(line % 1) !== 0.5 || x.handicap?.type === "POINTS") continue;
          if (ev.cat === "tennis" && line > 45) continue;
          const unit = lineUnit(x);
          const e = m.get(`${unit}:${line}`) ?? { line, unit, over: 0, under: 0, openOver: null, openUnder: null };
          if (x.selection === "OVER") {
            e.over = cur(x);
            e.openOver = opn(x);
          } else if (x.selection === "UNDER") {
            e.under = cur(x);
            e.openUnder = opn(x);
          }
          m.set(`${unit}:${line}`, e);
        }
        for (const [id, e] of m) {
          const k = `tot:${book}:${id}`;
          if (e.over && e.under && !seenBooks.has(k)) {
            seenBooks.add(k);
            out.totals.push({ book, prio, ...e });
          }
        }
      } else if (o.bettingType === "ASIAN_HANDICAP" && o.bettingScope === full) {
        const hs = o.odds.filter((x: any) => x.eventParticipantId === ja);
        const as = o.odds.filter((x: any) => x.eventParticipantId === jb);
        for (const x of hs) {
          const line = parseFloat(x.handicap?.value ?? "");
          if (!isFinite(line)) continue;
          // В баскетболе фора считается по очкам, включая целые и POINTS-линии.
          // Для остальных видов сохраняем прежнее ограничение: половинные линии
          // и запрет POINTS, который нельзя рассчитать по счёту партий.
          if (ev.cat !== "basketball" && (Math.abs(line % 1) !== 0.5 || x.handicap?.type === "POINTS")) continue;
          if (ev.cat === "tennis" && Math.abs(line) > 7.5) continue;
          const unit = lineUnit(x);
          const h = cur(x);
          // Пара к форе хозяев: та же линия с обратным знаком и в тех же единицах
          const aItem = as.find((y: any) => parseFloat(y.handicap?.value ?? "") === -line && lineUnit(y) === unit);
          const a = aItem ? cur(aItem) : 0;
          const margin = h && a ? 1 / h + 1 / a : 0;
          const k = `hcp:${book}:${unit}:${line}`;
          if (margin > 1 && margin < 1.16 && !seenBooks.has(k)) {
            seenBooks.add(k);
            out.hcps.push({ book, prio, line, unit, h, a, openH: opn(x), openA: opn(aItem) });
          }
        }
      }
    }
  }

  out.books.sort((a, b) => a.prio - b.prio);
  out.ot.sort((a, b) => a.prio - b.prio);
  out.dc.sort((a, b) => a.prio - b.prio);
  out.btts.sort((a, b) => a.prio - b.prio);
  out.totals.sort((a, b) => a.prio - b.prio || a.line - b.line);
  out.hcps.sort((a, b) => a.prio - b.prio || Math.abs(a.line) - Math.abs(b.line));

  if (!out.books.length && !out.ot.length && !out.dc.length && !out.totals.length && !out.btts.length && !out.hcps.length) return null;
  const uniqBooks = [...new Set([...out.books.map((b) => b.book), ...out.ot.map((b) => b.book), ...out.hcps.map((b) => b.book)])].slice(0, 3);
  out.source = {
    name: uniqBooks.join(" · ") || "Flashscore Odds",
    status: "ok",
    note: `Агрегатор линий (${uniqBooks.join(", ")})`,
  };
  return out;
}

/** Цена из payload Flashscore, если источник её отдаёт числом или строкой («€25.6m»). */
const parseLiveValue = (p: any): number | null => {
  const num = (x: any): number | null => {
    if (typeof x === "number" && x > 0) return x >= 10_000 ? x : x * 1_000_000;
    if (typeof x === "string") {
      const m = x.replace(/\s/g, "").match(/([0-9]+(?:[.,][0-9]+)?)(m|k)?/i);
      if (!m) return null;
      const n = parseFloat(m[1].replace(",", "."));
      return m[2]?.toLowerCase() === "k" ? n * 1_000 : n * 1_000_000;
    }
    if (x && typeof x === "object") return num(x.value ?? x.amount ?? x.eur);
    return null;
  };
  return num(p?.marketValue ?? p?.market_value ?? p?.transferValue ?? p?.transfer_value ?? p?.price);
};

const playerOf = (p: any): Player => {
  const liveValue = parseLiveValue(p);
  return {
    id: p.id ?? p.participantId,
    name: p.fieldName ?? p.listName ?? p.name ?? "",
    number: p.number ?? null,
    flag: img(p.teamLogo?.[0]?.path) ?? countryFlagUrl(p.teamName),
    nat: p.teamName ?? null,
    photo: img(p.images?.find((x: any) => [15, 83, 84].includes(x.variantType))?.path ?? p.images?.[0]?.path),
    role: p.playerRoles?.map((r: any) => r.suffix).join(" ") || null,
    rating: parseFloat(p.averageRating ?? p.rating?.value ?? "") || null,
    ...(liveValue ? { valueEur: liveValue } : {}),
  };
};

export async function fetchInjuries(ev: EvFull): Promise<{ home: Injury[]; away: Injury[] }> {
  const d = await getJson<any>(`${DS}pq_graphql?_hash=dmpe2&eventId=${ev.ref!.id}&projectId=46`, { headers: H });
  const res = { home: [] as Injury[], away: [] as Injury[] };
  for (const p of d?.data?.findEventById?.eventParticipants ?? []) {
    const list = p.type?.side === "HOME" ? res.home : res.away;
    for (const [arr, unsure] of [[p.lineup?.missingPlayers, false], [p.lineup?.unsureMissingPlayers, true]] as const)
      for (const m of arr ?? []) {
        const q = playerOf(m.player);
        list.push({
          name: m.player.listName ?? q.name,
          flag: q.flag,
          nat: q.nat,
          photo: q.photo,
          pos: q.role,
          reason: m.reason || "Травма / пропуск матча",
          unsure,
          status: unsure ? "Questionable" : "Out",
          id: m.player.participantId ?? m.player.id,
          slug: m.player.participant?.url ?? undefined,
        });
      }
  }
  return res;
}

export function lineupOf(l: any, source: SourceTag, confirmed: boolean): Lineup | null {
  if (!l?.players?.length) return null;
  const map = new Map<string, Player>(l.players.map((p: any) => [p.id ?? p.participantId, playerOf(p)]));
  const pick = (ids?: string[]) => (ids ?? []).map((id) => map.get(id)).filter((p): p is Player => !!p);
  const starters = (l.groups ?? []).filter((g: any) => g.groupType === "STARTERS");
  let units = (l.formation?.lines ?? [])
    .map((ln: any, i: number) => ({
      name: starters[i]?.name ?? ln.name,
      rows: ln.rows.map((r: any) => pick(r.playerIds)).filter((r: Player[]) => r.length),
    }))
    .filter((u: { rows: Player[][] }) => u.rows.flat().length >= 4);

  // Волейбол или заявка без расстановки по линиям: собираем стартовую шестёрку/пятёрку из группы STARTERS
  if (!units.length && starters.length) {
    const stPlayers = pick(starters[0].playerIds);
    if (stPlayers.length >= 5) {
      const half = Math.ceil(stPlayers.length / 2);
      units = [{ name: starters[0].name || "Стартовый состав", rows: [stPlayers.slice(0, half), stPlayers.slice(half)] }];
    }
  }
  if (!units.length) return null;
  const used = new Set(units.flatMap((u: { rows: Player[][] }) => u.rows.flat().map((p) => p.id)));
  return {
    formation: units.length === 1 ? (l.formation?.name ?? null) : null,
    units,
    bench: [...map.values()].filter((p) => !used.has(p.id)).slice(0, 12),
    confirmed,
    source,
  };
}

export async function lineupQuery(hash: "dlie2" | "dplie", id: string) {
  const d = await getJson<any>(`${DS}pq_graphql?_hash=${hash}&eventId=${id}&projectId=46`, { headers: H });
  return (d?.data?.findEventById?.eventParticipants ?? []) as any[];
}

/** Официальная заявка матча и, для футбола, прогноз состава самого Flashscore. */
export async function fetchLineups(ev: EvFull): Promise<{ home: Lineup | null; away: Lineup | null }> {
  const res = { home: null as Lineup | null, away: null as Lineup | null };
  const fill = (ps: any[], tag: SourceTag, confirmed: boolean) => {
    for (const p of ps) {
      const side = p.type?.side === "HOME" ? "home" : "away";
      res[side] ??= lineupOf(p.lineup ?? p.predictedLineup, tag, confirmed);
    }
  };
  fill(await lineupQuery("dlie2", ev.ref!.id), { name: "Flashscore", status: "ok", note: "Официальный состав этого матча" }, true);
  if ((!res.home || !res.away) && ev.cat === "football" && ev.state === "pre")
    fill(
      await lineupQuery("dplie", ev.ref!.id).catch(() => []),
      { name: "Flashscore · прогноз состава", status: "fallback", note: "Ориентировочный состав до объявления заявки" },
      false,
    );
  return res;
}

// ---------- Протокол сыгранного матча: кто вышел в старте, сколько играл и что набрал ----------

/** Строка игрока. Ключи короткие: таких записей в кэше десятки тысяч. */
export interface PlayerLine {
  id: string;
  n: string;
  slug?: string;
  nat?: string;
  ph?: string;
  num?: string;
  role?: string;
  /** старт / играл */
  s?: 1;
  p?: 1;
  gk?: 1;
  min?: number;
  pts?: number;
  reb?: number;
  ast?: number;
  fga?: number;
  fta?: number;
  tov?: number;
  blk?: number;
  stl?: number;
  g?: number;
  a?: number;
  rt?: number;
}
export interface SheetSide {
  formation: string | null;
  /** Расстановка: звенья → линии → id игроков */
  units: { name: string; rows: string[][] }[];
  players: PlayerLine[];
}
export interface GameSheet {
  home: SheetSide;
  away: SheetSide;
}

const minutes = (v?: string) => {
  const m = v?.match(/^(\d+):(\d+)$/);
  return m ? Math.round((+m[1] + +m[2] / 60) * 10) / 10 : 0;
};
const idOf = (path?: string) => path?.split("/").filter(Boolean).pop() ?? "";
const slugOf = (path?: string) => path?.split("/").filter(Boolean)[1] ?? "";

export async function fetchGameSheet(id: string, cat: Cat): Promise<GameSheet> {
  const side = (): SheetSide => ({ formation: null, units: [], players: [] });
  const out: GameSheet = { home: side(), away: side() };
  const where = new Map<string, "home" | "away">();
  const byId = new Map<string, PlayerLine>();
  const put = (s: "home" | "away", p: PlayerLine) => {
    const old = byId.get(p.id);
    if (old) return old;
    where.set(p.id, s);
    byId.set(p.id, p);
    out[s].players.push(p);
    return p;
  };

  const lineupJob = lineupQuery("dlie2", id);
  const statsJob = cat === "basketball" || cat === "hockey" ? getText(`${FEED}df_psn_1_${id}`, { headers: H }) : Promise.resolve("");
  const [parts, stats] = await Promise.allSettled([lineupJob, statsJob]);
  // Если не ответил ни один источник, это сбой, а не «пустой протокол»: такой ответ нельзя запоминать надолго
  if (parts.status === "rejected" && (stats.status === "rejected" || !stats.value)) throw parts.reason;

  for (const part of parts.status === "fulfilled" ? parts.value : []) {
    const s = part.type?.side === "HOME" ? "home" : "away";
    const lu = part.lineup;
    if (!lu?.players?.length) continue;
    const starters = new Set<string>((lu.groups ?? []).filter((x: any) => x.groupType === "STARTERS").flatMap((x: any) => x.playerIds ?? []));
    for (const raw of lu.players) {
      const q = playerOf(raw);
      const pid = raw.participantId ?? raw.id;
      put(s, {
        id: pid,
        n: raw.listName ?? q.name,
        slug: raw.participant?.url ?? undefined,
        nat: q.nat ?? undefined,
        ph: q.photo?.replace(IMG, "") ?? undefined,
        num: q.number ?? undefined,
        role: q.role ?? undefined,
        rt: q.rating ?? undefined,
        ...(starters.has(raw.id) || starters.has(pid) ? { s: 1 as const, p: 1 as const } : {}),
      });
    }
    const built = lineupOf(lu, { name: "Flashscore", status: "ok" }, true);
    out[s].formation = built?.formation ?? null;
    out[s].units = built?.units.map((u) => ({ name: u.name, rows: u.rows.map((r) => r.map((p) => p.id)) })) ?? [];
  }

  if (stats.status === "fulfilled" && stats.value) {
    let section = -1;
    let cols: string[] = [];
    let goalie = false;
    for (const f of blocks(stats.value)) {
      if (f.PA != null) section++;
      if (f.TT != null) {
        cols = [];
        goalie = f.TT === "goalkeeper";
      }
      if (f.PF && !f.PJ && f.PF !== "Игрок" && f.PF !== "Вратарь") cols.push(f.PF);
      // Первая секция «Итого» повторяет обе команды вместе; дальше идут хозяева и гости
      if (!f.PJ || !f.PC || section < 1) continue;
      const pid = idOf(f.PK);
      if (!pid) continue;
      const vals = f.PC.split("|");
      const v = (k: string) => {
        const x = vals[cols.indexOf(k)];
        return x == null || x === "-" ? 0 : parseFloat(x) || 0;
      };
      const p = put(where.get(pid) ?? (section === 1 ? "home" : "away"), { id: pid, n: f.PJ, slug: slugOf(f.PK), nat: f.PL });
      p.slug ??= slugOf(f.PK);
      if (cat === "basketball") {
        const min = minutes(vals[cols.indexOf("Мин")]);
        if (!min) continue;
        Object.assign(p, { p: 1, min, pts: v("О"), reb: v("Под"), ast: v("Пер"), fga: v("БИ"), fta: v("ШТ"), tov: v("Пот"), blk: v("Блк"), stl: v("Прх") });
      } else {
        const ice = minutes(vals[cols.indexOf("Вр")]);
        if (cols.includes("Вр") && !ice) continue;
        p.p = 1;
        if (ice) p.min = ice;
        if (goalie) p.gk = 1;
        else {
          p.g = v("Г");
          p.a = v("Пер");
        }
      }
    }
  }

  // Голы и передачи: в футболе всегда, в хоккее только если нет пофамильной статистики
  if (cat === "football" || (cat === "hockey" && ![...byId.values()].some((p) => p.p && p.g != null))) {
    const text = await getText(`${FEED}df_sui_1_${id}`, { headers: H }).catch(() => "");
    for (const b of text.split("~")) {
      if (!b.startsWith("III÷")) continue;
      const s = /¬IA÷2/.test(b) ? "away" : "home";
      for (const part of b.split("¬IE÷").slice(1)) {
        const k = (name: string) => part.match(new RegExp(`¬${name}÷([^¬]*)`))?.[1] ?? "";
        const type = k("IK").toLowerCase();
        const pid = k("IM") || idOf(k("IU"));
        if (!pid || !k("IF")) continue;
        const goal = /^(гол|пенальти)$/.test(type);
        const assist = /голев(ой пас|ая передача)/.test(type);
        const sub = /выходит/.test(type);
        if (!goal && !assist && !sub) continue;
        const p = put(s, { id: pid, n: k("IF"), slug: slugOf(k("IU")) });
        p.p = 1;
        if (goal) p.g = (p.g ?? 0) + 1;
        if (assist) p.a = (p.a ?? 0) + 1;
      }
    }
  }
  return out;
}

/** Полный адрес фото игрока по короткому имени файла из протокола. */
export const photoUrl = (p?: string | null) => {
  if (!p) return null;
  const value = String(p).trim();
  if (!value) return null;
  // В кэше встречаются и пути без расширения; для них img() намеренно
  // возвращает null, поэтому используем тот же нормализатор напрямую.
  return img(value) ?? cdnUrl(value);
};

/** Места в рейтинге ATP/WTA со страницы матча. Там они есть для любого турнира, включая ITF. */
export async function fetchPageRanks(ev: EvFull): Promise<NonNullable<EvFull["ranks"]>> {
  const res = await getRes(`${WEB}match/${ev.ref!.id}/`, { timeout: 15_000 });
  const html = await res.text();
  const at = html.indexOf('"participantsData":');
  if (at < 0) throw new Error("страница матча без данных об игроках");
  const mid = html.indexOf('"away":[', at);
  let tour = "";
  const pick = (part: string) =>
    [...part.matchAll(/"rank":(\[[^\]]*\]|null|false)/g)].map((m) => {
      const r = m[1].match(/\["([^"]+)","(\d+)"/);
      if (r) tour ||= r[1];
      return r ? +r[2] : null;
    });
  const close = html.indexOf('"is_national"', mid);
  const [home, away] = [html.slice(at, mid), html.slice(mid, close > 0 ? close : mid + 6000)];
  const photo = (part: string) => part.match(/"image_path":"([^"]+\.(?:png|jpe?g|webp))"/)?.[1].replace(/\\\//g, "/") ?? null;
  return { h: pick(home), a: pick(away), tour, at: Date.now(), img: [photo(home), photo(away)] };
}

export async function fetchTable(ev: EvFull): Promise<TableRow[]> {
  const text = await getText(`${FEED}to_${ev.ref!.tour}_${ev.ref!.stage}_1`, { headers: H });
  const logos = new Map<string, string>();
  let id = "";
  for (const x of text.slice(0, text.indexOf("~TZ") > 0 ? text.indexOf("~TZ") : undefined).split(/[¬~]/)) {
    if (x.startsWith("IPI÷")) id = x.slice(4);
    else if (x.startsWith("IPU÷")) logos.set(id, IMG + x.slice(4));
  }
  const groups: TableRow[][] = [];
  for (const f of blocks(text)) {
    if (f.TB || f.TT || f.TZ) groups.push([]);
    if (!f.TR || !f.TN) continue;
    if (!groups.length) groups.push([]);
    groups[groups.length - 1].push({
      pos: +f.TR,
      team: f.TN,
      id: f.TI ?? "",
      logo: logos.get(f.TI ?? "") ?? null,
      played: +f.TM || 0,
      w: +f.TW || 0,
      d: +f.TDR || 0,
      l: +f.TL || 0,
      goals: f.TG ?? "",
      pts: +f.TP || 0,
    });
  }
  const has = (g: TableRow[], t: string) => g.some((r) => r.id === t);
  const { h, a } = ev.ref!;
  const both = groups.find((g) => has(g, h) && has(g, a));
  if (both) return both;
  // Разные конференции/группы: карточка соперника пропадала. Собираем обе группы.
  const hg = groups.find((g) => has(g, h));
  const ag = groups.find((g) => has(g, a));
  if (hg && ag) {
    const seen = new Set<string>();
    return [...hg, ...ag].filter((r) => r.id && !seen.has(r.id) && seen.add(r.id));
  }
  return hg ?? ag ?? [];
}

export async function fetchStats(ev: EvFull) {
  const text = await getText(`${FEED}df_st_1_${ev.ref!.id}`, { headers: H });
  const out: { label: string; h: string; a: string; hv: number; av: number }[] = [];
  let sections = 0;
  for (const f of blocks(text)) {
    if (f.SE && ++sections > 1) break;
    if (f.SG && f.SH != null && f.SI != null && !out.some((s) => s.label === f.SG))
      out.push({ label: f.SG, h: f.SH, a: f.SI, hv: parseFloat(f.SH) || 0, av: parseFloat(f.SI) || 0 });
  }
  // Первые девять строк протокола плюс угловые, карточки и фолы — они нужны
  // модели специальных рынков, а в девятку не всегда попадают.
  const keep = out.filter((s) => /углов|corner|карточ|card|фол|foul/i.test(s.label));
  const head = out.slice(0, 9);
  return [...head, ...keep.filter((k) => !head.includes(k))];
}

export async function fetchIncidents(ev: EvFull) {
  const text = await getText(`${FEED}df_sui_1_${ev.ref!.id}`, { headers: H });
  const out: { side: 1 | 2; min: string; type: string; name: string }[] = [];
  for (const b of text.split("~")) {
    if (!b.startsWith("III÷")) continue;
    const g = (k: string) => b.match(new RegExp(`¬${k}÷([^¬]*)`))?.[1] ?? "";
    const type = g("IK");
    if (/гол|пенальти|автогол|карточка|шайб|удален/i.test(type) && g("IF"))
      out.push({ side: g("IA") === "2" ? 2 : 1, min: g("IB"), type, name: g("IF") });
  }
  return out.slice(0, 24);
}
