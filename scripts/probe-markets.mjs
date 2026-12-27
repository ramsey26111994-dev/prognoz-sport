// Разбор доступных рынков: что букмекеры дают по угловым, карточкам, фолам и ОЗ,
// и какие строки статистики отдаёт источник по уже сыгранным матчам.
// Запуск: node scripts/probe-markets.mjs   (пишет отчёт в diag/markets.txt, если задан WRITE=1)
import { writeFileSync, mkdirSync } from "node:fs";

const FEED = "https://46.flashscore.ninja/46/x/feed/";
const DS = "https://global.ds.lsapp.eu/";
const H = { "x-fsign": "SW9D1eZo", Referer: "https://www.flashscorekz.com/" };
// Большие лиги верхних дивизионов: в ленте они записаны как «СТРАНА: Турнир».
const BIG = /^(АНГЛИЯ|ИТАЛИЯ|ИСПАНИЯ|НИДЕРЛАНДЫ|ФРАНЦИЯ|ГЕРМАНИЯ):/i;
const BIGANY = /Англия|Италия|Испания|Нидерланд|Франция|Германия|Премьер-лига|Серия А|Ла Лига|Лига 1|Эредивизи|Бундеслига|чемпионат мира|Лига чемпионов|Лига Европы/i;
const out = [];
const say = (s) => {
  out.push(s);
  console.log(s);
};

const blocks = (text) =>
  text.split("~").map((b) => {
    const f = {};
    for (const x of b.split("¬")) {
      const i = x.indexOf("÷");
      if (i > 0) f[x.slice(0, i)] = x.slice(i + 1);
    }
    return f;
  });

async function text(url, timeout = 45_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: H });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

async function json(url, timeout = 20_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: H });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Матчи из ленты дня: AA — id события, AE/AF — команды, AB — состояние, ZA — турнир. */
async function dayMatches(day) {
  const bs = blocks(await text(`${FEED}f_1_${day}_3_ru_1`));
  const res = [];
  let z = "";
  for (const f of bs) {
    if (f.ZA) {
      z = f.ZA;
      continue;
    }
    if (!f.AA || !f.AE || !f.AF || !f.AD) continue;
    res.push({ id: f.AA, home: f.AE, away: f.AF, league: z, state: f.AB ?? "", start: +f.AD });
  }
  return res;
}

const iso = (ts) => new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";

// ---------- 1. Котировки: какие виды ставок вообще приходят ----------
async function probeOdds(ev) {
  say(`\n=== КОТИРОВКИ: ${ev.league} | ${ev.home} — ${ev.away} (${ev.id}) старт ${iso(ev.start)} состояние AB=${ev.state}`);
  for (const geo of ["KZ", "RU", "GB"]) {
    let d;
    try {
      d = await json(`${DS}odds/pq_graphql?_hash=oce&eventId=${ev.id}&projectId=46&geoIpCode=${geo}&geoIpSubdivisionCode=${geo}`);
    } catch (e) {
      say(`  [${geo}] запрос не прошёл: ${e.message}`);
      continue;
    }
    const root = d?.data?.findOddsByEventId;
    if (!root?.odds?.length) {
      say(`  [${geo}] котировок нет`);
      continue;
    }
    const names = new Map((root.settings?.bookmakers ?? []).map((b) => [b.bookmaker.id, b.bookmaker.name]));
    const kinds = new Map();
    for (const o of root.odds) {
      const key = `${o.bettingType} / ${o.bettingScope}`;
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
    }
    say(`  [${geo}] всего линий ${root.odds.length}, виды ставок:`);
    for (const [k, n] of [...kinds].sort()) say(`    ${k} — ${n}`);
    // Подробно — всё, что связано с угловыми, карточками, фолами
    for (const o of root.odds) {
      if (!/CORNER|CARD|FOUL|BOOKING|YELLOW|RED|OFFSIDE/i.test(String(o.bettingType))) continue;
      const book = names.get(o.bookmakerId) ?? "?";
      say(`    ПОДРОБНО ${o.bettingType}/${o.bettingScope} бук ${book}:`);
      for (const x of (o.odds ?? []).slice(0, 8)) say(`      ${JSON.stringify(x).slice(0, 300)}`);
    }
  }
}

// ---------- 2. Статистика сыгранного матча: точные названия строк ----------
const seenLabels = new Set();
async function probeStats(ev) {
  say(`\n=== СТАТИСТИКА МАТЧА: ${ev.league} | ${ev.home} — ${ev.away} (${ev.id})`);
  try {
    const bs = blocks(await text(`${FEED}df_st_1_${ev.id}`));
    let n = 0;
    const seen = new Set();
    for (const f of bs) {
      if (!f.SG) continue;
      seen.add(f.SG);
      seenLabels.add(f.SG);
      if (n < 12) say(`  строка: «${f.SG}» хозяева=${f.SH ?? "—"} гости=${f.SI ?? "—"}`);
      n++;
    }
    if (!n) say("  источник не дал ни одной строки статистики");
    else say(`  всего строк ${n}, названия: ${[...seen].join(" | ")}`);
  } catch (e) {
    say(`  не удалось получить: ${e.message}`);
  }
}

// ---------- 3а. Протокол матча: карточки, удаления ----------
async function probeIncidents(ev) {
  say(`\n=== ПРОТОКОЛ МАТЧА: ${ev.home} — ${ev.away} (${ev.id})`);
  try {
    const t = await text(`${FEED}df_sui_1_${ev.id}`);
    let n = 0;
    for (const b of t.split("~")) {
      if (!b.startsWith("III÷")) continue;
      const g = (k) => b.match(new RegExp(`¬${k}÷([^¬]*)`))?.[1] ?? "";
      say(`  ${g("IB")}′ ${g("IK")} — ${g("IF")} (сторона ${g("IA")})`);
      if (++n > 20) break;
    }
    if (!n) say("  протокол пуст");
  } catch (e) {
    say(`  не удалось получить: ${e.message}`);
  }
}

// ---------- 3. Личные встречи: что по ним доступно ----------
async function probeH2H(ev) {
  say(`\n=== ЛИЧНЫЕ ВСТРЕЧИ: ${ev.home} — ${ev.away} (${ev.id})`);
  try {
    const bs = blocks(await text(`${FEED}df_hh_1_${ev.id}`));
    let n = 0;
    let ka = 0;
    let kb = 0;
    for (const f of bs) {
      if (f.KA) {
        if (++ka > 1) break;
        kb = 0;
      }
      if (f.KB) kb++;
      if (!f.KC || !f.KP) continue;
      say(`  блок ${kb}: ${f.KJ ?? "?"} — ${f.KK ?? "?"} | ${f.KU ?? "?"}:${f.KT ?? "?"} | турнир ${f.KF ?? "—"} | начало ${iso(+f.KC)}`);
      if (++n > 12) break;
    }
    if (!n) say("  источник не дал истории встреч");
  } catch (e) {
    say(`  не удалось получить: ${e.message}`);
  }
}

// ---------- 4. Карточка матча на самом сайте: какие строки статистики видит приложение ----------
async function probeSite() {
  const site = process.env.SITE_URL ?? "https://prognoz-sport.vercel.app";
  say(`\n=== ЧТО ВИДИТ ПРИЛОЖЕНИЕ (${site})`);
  try {
    const snap = await (await fetch(`${site}/api/snapshot?fresh`, { signal: AbortSignal.timeout(90_000) })).json();
    const evs = (snap.events ?? []).filter((e) => e.cat === "football");
    say(`  футбольных событий в снимке: ${evs.length}`);
    const played = evs.filter((e) => e.state === "post").slice(0, 2);
    for (const e of played) {
      const m = await (await fetch(`${site}/api/match?id=${encodeURIComponent(e.key)}`, { signal: AbortSignal.timeout(60_000) })).json();
      const st = m?.detail?.stats ?? m?.stats ?? [];
      say(`  ${e.home} — ${e.away} (${e.key}): строк статистики ${st.length}`);
      for (const s of st) say(`    «${s.label}» ${s.h} / ${s.a} (${s.hv} / ${s.av})`);
    }
  } catch (e) {
    say(`  не удалось получить: ${e.message}`);
  }
}

const main = async () => {
  say(`Проверка рынков ${new Date().toISOString()}`);
  let all = [];
  for (const day of [0, 1, 2, -1, -2]) {
    try {
      const ms = await dayMatches(day);
      all = all.concat(ms.map((m) => ({ ...m, day })));
      say(`лента дня ${day}: матчей ${ms.length}`);
    } catch (e) {
      say(`лента дня ${day}: не получена (${e.message})`);
    }
  }
  const football = all.filter((m) => m.state !== "");
  const top = football.filter((m) => BIG.test(m.league));
  const big = football.filter((m) => BIGANY.test(m.league));
  say(`всего футбольных матчей ${football.length}: топ-5 лиг ${top.length}, прочих больших ${big.length}`);
  say("матчи топ-5 лиг:");
  for (const m of top.slice(0, 20)) say(`  ${m.league} | ${m.home} — ${m.away} | AB=${m.state} | старт ${iso(m.start)} | id ${m.id}`);
  if (!top.length) {
    say("примеры больших лиг:");
    for (const m of big.slice(0, 12)) say(`  ${m.league} | ${m.home} — ${m.away} | AB=${m.state} | старт ${iso(m.start)} | id ${m.id}`);
  }

  const pool = top.length ? top : big.length ? big : football;
  const upcomingList = pool.filter((m) => m.state === "1").slice(0, 3);
  const playedList = pool.filter((m) => m.state === "3").slice(-3);
  for (const ev of upcomingList) await probeOdds(ev);
  if (!upcomingList.length) say("\nне нашёл будущего матча для проверки котировок");
  for (const ev of playedList) await probeStats(ev);
  if (playedList.length) await probeIncidents(playedList[0]);
  say(`\n=== ВСЕ НАЗВАНИЯ СТРОК СТАТИСТИКИ, ЧТО ВСТРЕТИЛИСЬ: ${[...seenLabels].join(" | ") || "нет"}`);
  if (playedList.length) await probeH2H(playedList[0]);
  else say("\nне нашёл сыгранного матча для проверки статистики");
  await probeSite();

  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/markets.txt", out.join("\n") + "\n");
  }
};

await main();
