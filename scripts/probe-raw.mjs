// Разбор структуры ответа с котировками: вдруг угловые/карточки лежат внутри OVER_UNDER
// и отличаются отдельным полем, которое приложение сейчас не смотрит.
// Только чтение. Запуск: node scripts/probe-raw.mjs   (WRITE=1 → diag/raw.txt)
import { writeFileSync, mkdirSync } from "node:fs";

const FEED = "https://46.flashscore.ninja/46/x/feed/";
const DS = "https://global.ds.lsapp.eu/";
const H = { "x-fsign": "SW9D1eZo", Referer: "https://www.flashscorekz.com/" };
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
async function json(url, timeout = 25_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: H });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const main = async () => {
  say(`Разбор структуры котировок ${new Date().toISOString()}`);
  // Берём ближайший матч английской Премьер-лиги
  let ev = null;
  for (const day of [1, 2, 0]) {
    const bs = blocks(await text(`${FEED}f_1_${day}_3_ru_1`));
    let z = "";
    for (const f of bs) {
      if (f.ZA) {
        z = f.ZA;
        continue;
      }
      if (!f.AA || !f.AE || !f.AF || !f.AD) continue;
      if (!/^АНГЛИЯ: Премьер-лига/i.test(z) || f.AB !== "1") continue;
      ev = { id: f.AA, home: f.AE, away: f.AF, league: z };
      break;
    }
    if (ev) break;
  }
  if (!ev) {
    say("матч Премьер-лиги не найден");
    return;
  }
  say(`матч: ${ev.league} | ${ev.home} — ${ev.away} | id ${ev.id}`);

  for (const geo of ["GB", "RU"]) {
    const d = await json(`${DS}odds/pq_graphql?_hash=oce&eventId=${ev.id}&projectId=46&geoIpCode=${geo}&geoIpSubdivisionCode=${geo}`);
    const root = d?.data?.findOddsByEventId;
    say(`\n[${geo}] ключи ответа: ${Object.keys(root ?? {}).join(", ")}`);
    say(`[${geo}] ключи settings: ${Object.keys(root?.settings ?? {}).join(", ")}`);
    const st = root?.settings ?? {};
    for (const k of Object.keys(st)) {
      if (k === "bookmakers") say(`  settings.bookmakers: ${st.bookmakers.length} шт, например ${JSON.stringify(st.bookmakers[0]).slice(0, 200)}`);
      else say(`  settings.${k}: ${JSON.stringify(st[k]).slice(0, 400)}`);
    }
    // Все ключи объекта линии — вдруг там есть название рынка
    const keySets = new Set();
    const sampleByType = new Map();
    for (const o of root?.odds ?? []) {
      keySets.add(Object.keys(o).sort().join(","));
      const t = `${o.bettingType}/${o.bettingScope}`;
      if (!sampleByType.has(t)) sampleByType.set(t, o);
    }
    say(`[${geo}] наборы ключей у линии:`);
    for (const k of keySets) say(`  ${k}`);
    say(`[${geo}] пример каждой линии (первые 500 знаков):`);
    for (const [t, o] of sampleByType) say(`  ${t} → ${JSON.stringify(o).slice(0, 500)}`);
    // Ищем в сыром ответе упоминания угловых/карточек/фолов
    const raw = JSON.stringify(d);
    for (const w of ["corner", "Corner", "CORNER", "углов", "Углов", "УГЛОВ", "card", "Card", "CARD", "карточ", "Карточ", "foul", "Foul", "FOUL", "фол", "Фол", "booking", "Booking"]) {
      const n = raw.split(w).length - 1;
      if (n) say(`  в сыром ответе «${w}» встречается ${n} раз`);
    }
  }

  // То же для котировок проекта 2 (международные линии) — вдруг там рынков больше
  say("\n=== ПРОЕКТ 2 (международные линии)");
  for (const geo of ["GB"]) {
    try {
      const d = await json(`${DS}odds/pq_graphql?_hash=oce&eventId=${ev.id}&projectId=2&geoIpCode=${geo}&geoIpSubdivisionCode=${geo}`);
      const root = d?.data?.findOddsByEventId;
      const types = new Set((root?.odds ?? []).map((o) => `${o.bettingType}/${o.bettingScope}`));
      say(`[${geo}] линий ${root?.odds?.length ?? 0}, виды: ${[...types].sort().join(" | ")}`);
    } catch (e) {
      say(`[${geo}] ${e.message}`);
    }
  }

  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/raw.txt", out.join("\n") + "\n");
  }
};

await main();
