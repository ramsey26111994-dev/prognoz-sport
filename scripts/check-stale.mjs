#!/usr/bin/env node
// Почему матчи висят в «Задержке» и не рассчитываются.
// Берём снимок сайта, находим зависшие события и по каждому спрашиваем карточку матча —
// приложение само сходит к источнику и покажет, есть ли результат. Ничего не меняет.
//
//   node scripts/check-stale.mjs
const BASE = process.env.SITE_URL ?? "https://prognoz-sport.vercel.app";
// Temporary read-only audit mode used by the existing manual workflow.
if (process.env.FIND?.startsWith("__express")) {
  await import("./audit-express.mjs");
  process.exit(0);
}
const MIN = 60_000;
const HOUR = 3_600_000;

// Прямой запрос к источнику (Flashscore): что он знает про матч прямо сейчас.
//   FEED=Вебер|Приходько node scripts/check-stale.mjs
const FEED = "https://46.flashscore.ninja/46/x/feed/";
const FS = [{ id: 2, name: "теннис" }, { id: 1, name: "футбол" }, { id: 3, name: "баскетбол" }, { id: 4, name: "хоккей" }, { id: 12, name: "волейбол" }];
const blocks = (text) =>
  text.split("~").map((b) => {
    const f = {};
    for (const x of b.split("¬")) {
      const i = x.indexOf("÷");
      if (i > 0) f[x.slice(0, i)] = x.slice(i + 1);
    }
    return f;
  });
const askFeed = async (sport, day) => {
  const url = `${FEED}f_${sport.id}_${day}_3_ru_1`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(45_000), headers: { "x-fsign": "SW9D1eZo", Referer: "https://www.flashscorekz.com/" } });
    return blocks(await r.text());
  } catch (e) {
    return [{ error: String(e?.message ?? e) }];
  }
};
const feedFind = process.env.FEED ? new RegExp(process.env.FEED, "i") : null;
if (feedFind) {
  console.log(`ПРЯМОЙ ЗАПРОС К ИСТОЧНИКУ «${process.env.FEED}»`);
  for (const sport of FS) {
    for (const day of [0, -1]) {
      const bs = await askFeed(sport, day);
      if (bs[0]?.error) {
        console.log(`${sport.name}, день ${day}: источник недоступен (${bs[0].error})`);
        continue;
      }
      let z = {};
      for (const f of bs) {
        if (f.ZA) {
          z = f;
          continue;
        }
        if (!f.AA || !f.AE || !f.AF) continue;
        if (!feedFind.test(`${f.AE} ${f.AF}`)) continue;
        console.log(
          `ИСТОЧНИК ${sport.name} день ${day}: ${f.AA} | ${z.ZA ?? ""} | ${f.AE} — ${f.AF} | старт ${f.AD ? new Date(+f.AD * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—"} | код состояния AB=${f.AB ?? "—"} AC=${f.AC ?? "—"} | счёт AG=${f.AG ?? "—"} AH=${f.AH ?? "—"} | сеты ${f.AK ?? "—"}/${f.AL ?? "—"} | статус ${f.AX ?? f.AY ?? "—"}`,
        );
      }
    }
  }
  if (!process.env.SKIP_SNAPSHOT) process.exit(0);
}

const get = async (path, timeout = 90_000) => {
  try {
    const r = await fetch(BASE + path, { signal: AbortSignal.timeout(timeout), headers: { "cache-control": "no-store" } });
    const t = await r.text();
    try {
      return { code: r.status, body: JSON.parse(t) };
    } catch {
      return { code: r.status, text: t.slice(0, 300) };
    }
  } catch (e) {
    return { code: 0, text: `сеть: ${e?.message ?? e}` };
  }
};

const hm = (t) => (t ? new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");
const snap = await get("/api/snapshot?fresh", 120_000);
if (!snap.body?.events) {
  console.log(`снимок не получен: HTTP ${snap.code} ${snap.text ?? ""}`);
  process.exit(1);
}
const now = snap.body.now ?? Date.now();
const events = snap.body.events;
const stale = events.filter((e) => e.state !== "post" && now - (e.ts ?? 0) > 45 * MIN);
// Прогноз в ожидании, а матч уже должен был закончиться — то, что пользователь видит как «не рассчиталось»
const unsettled = events.filter((e) => (e.pred ?? null)?.status === "pending" && now - (e.ts ?? 0) > 2 * HOUR);
console.log(`Снимок ${hm(now)}: событий ${events.length}, зависших ${stale.length}, нерассчитанных прогнозов ${unsettled.length}, «Задержка» по счётчику ${JSON.stringify(snap.body.counts?.sport?.delayed ?? {})}`);
const predText = (p) => (p ? `${p.status} ${JSON.stringify(p.pick ?? p.label ?? null).slice(0, 90)}` : "нет");
const line = (e) =>
  `СОБЫТИЕ ${e.key} | ${e.cat} | ${e.league} | ${e.home} — ${e.away} | старт ${hm(e.ts)} (${Math.round(((now - e.ts) / HOUR) * 10) / 10} ч назад) | state=${e.state} счёт ${e.hs ?? "—"}:${e.as ?? "—"} | статус «${e.status ?? ""}» | завершён ${hm(e.finishedAt)} | прогноз ${predText(e.pred ?? null)}`;
const find = process.env.FIND ? new RegExp(process.env.FIND, "i") : null;
if (find) {
  const named = events.filter((e) => find.test(`${e.home} ${e.away} ${e.league}`));
  console.log(`ПОИСК «${process.env.FIND}»: найдено ${named.length}`);
  for (const e of named) console.log(`НАЙДЕН ${line(e)}`);
}
for (const e of unsettled) console.log(`НЕ РАССЧИТАН ${line(e)}`);
for (const e of stale) console.log(`ЗАВИС ${line(e)}`);
for (const e of [...new Map([...unsettled, ...stale].map((e) => [e.key, e])).values()].slice(0, 12)) {
  const m = await get(`/api/match?id=${encodeURIComponent(e.key)}`, 90_000);
  const ev = m.body?.ev ?? null;
  const d = m.body?.detail ?? null;
  const pred = m.body?.ev?.pred ?? m.body?.pred ?? null;
  if (!ev) {
    console.log(`КАРТОЧКА ${e.key}: HTTP ${m.code} ${m.text ? m.text.slice(0, 200) : JSON.stringify(m.body ?? {}).slice(0, 200)}`);
    continue;
  }
  console.log(
    `КАРТОЧКА ${e.key}: HTTP ${m.code} | state=${ev.state} счёт ${ev.hs ?? "—"}:${ev.as ?? "—"} периоды ${JSON.stringify(ev.periods ?? null)} статус «${ev.status ?? ""}» завершён ${hm(ev.finishedAt)} | прогноз ${pred ? pred.status : "нет"} | ключ карточки ${d ? "есть" : "нет"}`,
  );
}
