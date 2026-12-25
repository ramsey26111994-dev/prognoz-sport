#!/usr/bin/env node
// Почему матчи висят в «Задержке» и не рассчитываются.
// Берём снимок сайта, находим зависшие события и по каждому спрашиваем карточку матча —
// приложение само сходит к источнику и покажет, есть ли результат. Ничего не меняет.
//
//   node scripts/check-stale.mjs
const BASE = process.env.SITE_URL ?? "https://prognoz-sport.vercel.app";
const MIN = 60_000;
const HOUR = 3_600_000;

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
const find = process.env.FIND ? new RegExp(process.env.FIND, "i") : null;
if (find) {
  const named = events.filter((e) => find.test(`${e.home} ${e.away} ${e.league}`));
  console.log(`ПОИСК «${process.env.FIND}»: найдено ${named.length}`);
  for (const e of named) console.log(`НАЙДЕН ${line(e)}`);
}
const line = (e) =>
  `СОБЫТИЕ ${e.key} | ${e.cat} | ${e.league} | ${e.home} — ${e.away} | старт ${hm(e.ts)} (${Math.round(((now - e.ts) / HOUR) * 10) / 10} ч назад) | state=${e.state} счёт ${e.hs ?? "—"}:${e.as ?? "—"} | статус «${e.status ?? ""}» | завершён ${hm(e.finishedAt)} | прогноз ${predText(e.pred ?? null)}`;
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
