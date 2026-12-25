// Поиск котировок на угловые, карточки и фолы: проверяем Sofascore и другие адреса источника.
// Только чтение. Запуск: node scripts/probe-odds.mjs   (WRITE=1 → diag/odds.txt)
import { writeFileSync, mkdirSync } from "node:fs";

const FEED = "https://46.flashscore.ninja/46/x/feed/";
const DS = "https://global.ds.lsapp.eu/";
const SOFA = "https://www.sofascore.com/api/v1/";
const H = { "x-fsign": "SW9D1eZo", Referer: "https://www.flashscorekz.com/" };
const SH = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36", Accept: "application/json" };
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

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-zа-я0-9]/g, "");

async function text(url, headers = H, timeout = 45_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
async function json(url, headers = SH, timeout = 25_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Будущие матчи топ-лиг из ленты источника. */
async function upcomingTop() {
  const res = [];
  for (const day of [0, 1, 2]) {
    let bs;
    try {
      bs = blocks(await text(`${FEED}f_1_${day}_3_ru_1`));
    } catch (e) {
      say(`лента дня ${day}: ${e.message}`);
      continue;
    }
    let z = "";
    for (const f of bs) {
      if (f.ZA) {
        z = f.ZA;
        continue;
      }
      if (!f.AA || !f.AE || !f.AF || !f.AD) continue;
      if (!/^(АНГЛИЯ|ИТАЛИЯ|ИСПАНИЯ|НИДЕРЛАНДЫ|ФРАНЦИЯ|ГЕРМАНИЯ):/i.test(z)) continue;
      if (f.AB !== "1") continue;
      res.push({ id: f.AA, home: f.AE, away: f.AF, league: z, ts: +f.AD * 1000 });
    }
  }
  return res;
}

/** Sofascore: события дня и поиск нашего матча по названиям команд. */
async function sofaMatches(date) {
  const d = await json(`${SOFA}sport/football/scheduled-events/${date}`);
  return d.events ?? [];
}

async function probeSofaOdds(ev, sofaEvents) {
  const nh = norm(ev.home);
  const na = norm(ev.away);
  const hit = sofaEvents.find((e) => {
    const h = norm(e.homeTeam?.name ?? e.homeTeam?.slug ?? "");
    const a = norm(e.awayTeam?.name ?? e.awayTeam?.slug ?? "");
    return (h.includes(nh) || nh.includes(h)) && (a.includes(na) || na.includes(a)) && Math.abs((e.startTimestamp ?? 0) * 1000 - ev.ts) < 3 * 3_600_000;
  });
  if (!hit) {
    say(`  Sofascore: матч ${ev.home} — ${ev.away} не найден среди ${sofaEvents.length} событий`);
    return;
  }
  say(`  Sofascore: найден id ${hit.id} — ${hit.homeTeam?.name} — ${hit.awayTeam?.name} (${hit.tournament?.name ?? "?"})`);
  for (const path of [`event/${hit.id}/odds/1/all`, `event/${hit.id}/odds/1/corners`, `event/${hit.id}/odds/1/featured`, `event/${hit.id}/odds/1`]) {
    try {
      const d = await json(`${SOFA}${path}`);
      const s = JSON.stringify(d);
      say(`    /${path}: ${s.length} знаков, ключ «corner» ${/corner/i.test(s) ? "ЕСТЬ" : "нет"}, «card» ${/card|booking/i.test(s) ? "ЕСТЬ" : "нет"}, «foul» ${/foul/i.test(s) ? "ЕСТЬ" : "нет"}`);
      const markets = d?.markets ?? d?.odds ?? null;
      if (Array.isArray(markets)) {
        for (const m of markets) {
          const name = m.marketName ?? m.name ?? m.marketId ?? "?";
          const lines = (m.choices ?? m.outcomes ?? []).map((c) => `${c.name ?? c.label ?? "?"}=${c.odds ?? c.decimalOdds ?? "?"}`).slice(0, 6);
          say(`      рынок «${name}»: ${lines.join(", ")}`);
        }
      } else {
        say(`      начало ответа: ${s.slice(0, 600)}`);
      }
    } catch (e) {
      say(`    /${path}: ${e.message}`);
    }
  }
}

/** Другие адреса источника: вдруг котировки на угловые лежат в отдельной ленте. */
async function probeFeeds(ev) {
  say(`\n=== ДРУГИЕ АДРЕСА ИСТОЧНИКА (${ev.home} — ${ev.away}, id ${ev.id})`);
  for (const name of ["df_od_1_", "df_odds_1_", "dc_1_", "d_1_", "df_1_", "df_od_0_", "df_oa_1_", "dme_1_", "df_mk_1_", "df_bt_1_"]) {
    try {
      const t = await text(`${FEED}${name}${ev.id}`, H, 15_000);
      const found = /CORNER|УГЛОВ|corner/i.test(t) ? "УГЛОВЫЕ" : /CARD|КАРТОЧ|booking/i.test(t) ? "КАРТОЧКИ" : /FOUL|ФОЛ/i.test(t) ? "ФОЛЫ" : "";
      say(`  ${name}${ev.id}: ${t.length} знаков${found ? ` — НАЙДЕНО: ${found}` : ""}${t.length < 400 ? ` | ${t.replace(/\n/g, " ").slice(0, 300)}` : ""}`);
    } catch (e) {
      say(`  ${name}${ev.id}: ${e.message}`);
    }
  }
}

/** Тот же GraphQL с другими параметрами: вдруг список рынков можно расширить. */
async function probeGraphql(ev) {
  say(`\n=== GRAPHQL С ДОПОЛНИТЕЛЬНЫМИ ПАРАМЕТРАМИ (${ev.id})`);
  const variants = [
    "",
    "&bettingType=CORNERS",
    "&bettingType=CORNERS_OVER_UNDER",
    "&scope=ALL",
    "&all=true",
    "&includeSpecial=true",
    "&marketType=ALL",
  ];
  for (const geo of ["GB", "RU"]) {
    for (const v of variants) {
      try {
        const d = await json(`${DS}odds/pq_graphql?_hash=oce&eventId=${ev.id}&projectId=46&geoIpCode=${geo}&geoIpSubdivisionCode=${geo}${v}`, H, 12_000);
        const root = d?.data?.findOddsByEventId;
        const types = new Set((root?.odds ?? []).map((o) => `${o.bettingType}`));
        const special = [...types].filter((t) => /CORNER|CARD|FOUL|BOOKING|YELLOW|RED/i.test(String(t)));
        say(`  [${geo}] «${v || "без параметров"}»: линий ${root?.odds?.length ?? 0}, видов ${types.size}${special.length ? `, СПЕЦРЫНКИ: ${special.join(", ")}` : ""}`);
      } catch (e) {
        say(`  [${geo}] «${v || "без параметров"}»: ${e.message}`);
      }
    }
  }
}

const main = async () => {
  say(`Поиск котировок на специальные рынки ${new Date().toISOString()}`);
  const ups = await upcomingTop();
  say(`будущих матчей топ-лиг: ${ups.length}`);
  for (const m of ups.slice(0, 8)) say(`  ${m.league} | ${m.home} — ${m.away} | ${new Date(m.ts).toISOString().slice(0, 16)} | id ${m.id}`);

  // Sofascore: берём даты, на которые есть наши матчи
  const dates = [...new Set(ups.map((m) => new Date(m.ts).toISOString().slice(0, 10)))];
  const sofaByDate = new Map();
  for (const d of dates.slice(0, 3)) {
    try {
      const evs = await sofaMatches(d);
      sofaByDate.set(d, evs);
      say(`Sofascore на ${d}: событий ${evs.length}`);
    } catch (e) {
      say(`Sofascore на ${d}: ${e.message}`);
    }
  }
  say("\n=== КОТИРОВКИ SOFASCORE");
  for (const ev of ups.slice(0, 4)) {
    const d = new Date(ev.ts).toISOString().slice(0, 10);
    const evs = sofaByDate.get(d) ?? [];
    if (evs.length) await probeSofaOdds(ev, evs);
    else say(`  ${ev.home} — ${ev.away}: нет событий Sofascore на ${d}`);
  }
  if (ups.length) {
    await probeFeeds(ups[0]);
    await probeGraphql(ups[0]);
  }
  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/odds.txt", out.join("\n") + "\n");
  }
};

await main();
