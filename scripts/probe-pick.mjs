#!/usr/bin/env node
// Разбор главного прогноза конкретного матча: что модель знала на момент выбора,
// какие рынки рассматривала и почему выбрала именно этот. Ничего не меняет.
//   node scripts/probe-pick.mjs "Беднарж"      — поиск события по названию
//   node scripts/probe-pick.mjs --key=fs-XXXX   — по ключу события
import { writeFileSync } from "fs";
const BASE = process.env.SITE_URL ?? "https://prognoz-sport.vercel.app";
const args = process.argv.slice(2);
const keyArg = args.find((a) => a.startsWith("--key="))?.slice(6);
const find = new RegExp(args.find((a) => !a.startsWith("--")) ?? ".", "i");
const out = [];
const say = (s = "") => { out.push(s); console.log(s); };

const get = async (path, ms = 90_000) => {
  try {
    const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(ms), headers: { "cache-control": "no-cache" } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (e) { return { status: 0, body: null, err: String(e?.message ?? e) }; }
};

const snap = await get("/api/snapshot?fresh=1", 120_000);
const events = snap.body?.events ?? [];
say(`Сайт: ${BASE} · событий в снимке: ${events.length}`);
const keys = keyArg ? [keyArg] : events.filter((e) => find.test(`${e.home} ${e.away}`)).map((e) => e.key);
say(`подходит под «${find.source}»: ${keys.length}`);
const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);

for (const k of keys.slice(0, 3)) {
  const m = await get(`/api/match?id=${encodeURIComponent(k)}`, 90_000);
  const ev = m.body?.ev;
  const d = m.body?.detail;
  if (!ev) { say(`событие ${k}: карточка не получена (HTTP ${m.status})`); continue; }
  say("");
  say(`СОБЫТИЕ ${k} | ${ev.cat} | ${ev.league} | ${ev.home} — ${ev.away}`);
  say(`старт ${new Date(ev.ts).toISOString()} | состояние ${ev.state} | счёт ${ev.hs ?? "—"}:${ev.as ?? "—"} | статус «${ev.status ?? ""}»`);
  if (ev.ranks) say(`рейтинги в событии: ${JSON.stringify(ev.ranks)}`);
  if (ev.bo) say(`покрытие/лучшая из: ${ev.bo}`);
  const en = d?.enrich;
  if (en?.tennisRanks) say(`рейтинцы тенниса: ${JSON.stringify(en.tennisRanks)}`);
  const form = (g = []) => g.map((x) => `${x.r} ${x.gf}:${x.ga} (${x.opp}, ${new Date(x.ts).toISOString().slice(0, 10)})`).join(" | ");
  if (en?.home?.length) say(`форма ${ev.home}: ${form(en.home)}`);
  if (en?.away?.length) say(`форма ${ev.away}: ${form(en.away)}`);
  if (en?.h2h?.length) say(`личные встречи: ${form(en.h2h)}`);
  const o = en?.odds;
  if (o) {
    say(`котировки:`);
    for (const b of o.books ?? []) say(`  1X2 ${b.book}: ${b.h} / ${b.d ?? "—"} / ${b.a}${b.openH ? ` (открытие ${b.openH}/${b.openA})` : ""}`);
    for (const b of o.ot ?? []) say(`  с ОТ ${b.book}: ${b.h} / ${b.a}`);
    for (const b of o.hcps ?? []) say(`  фора ${b.book}: линия ${b.line} · хозяева ${b.h} / гости ${b.a}`);
    for (const b of o.totals ?? []) say(`  тотал ${b.book}: линия ${b.line} · больше ${b.over} / меньше ${b.under}`);
  } else say("котировок букмекера в карточке нет");
  const p = ev.pred ?? d?.pick ?? m.body?.pred;
  say("");
  say("ГЛАВНЫЙ ПРОГНОЗ:");
  if (!p) say("  прогноза нет");
  else {
    say(`  ${p.label} | рынок ${p.market}:${p.sel} линия ${p.line ?? "—"} | исход ${p.status ?? "—"}`);
    say(`  вероятность ${pct(p.p)} (до калибровки ${pct(p.pRaw)}, стат-модель ${pct(p.pStat)}, без маржи ${pct(p.noVigP)})`);
    say(`  кф ${p.odds ?? "—"} (${p.book ?? "—"}), справедливый ${p.fair ?? "—"}, edge ${pct(p.edge)}, EV ${pct(p.ev)}`);
    say(`  опубликован: ${p.published} | низкая уверенность: ${p.lowConf ?? false} | модель ${p.modelName ?? "?"} ${p.modelVer ?? "?"} | ревизия правил ${p.rulesRev ?? "—"}`);
    say(`  шансы на победу: ${p.winP ? `хозяева ${pct(p.winP.h)} / ничья ${pct(p.winP.d)} / гости ${pct(p.winP.a)}` : "—"}`);
    say(`  почему: ${p.why || "—"}`);
    for (const f of p.factors ?? []) say(`  фактор: ${f}`);
    for (const f of p.factorDetails ?? []) say(`  фактор подробно: ${JSON.stringify(f)}`);
    for (const s of p.superseded ?? []) say(`  снят: ${s.label} ${pct(s.p)} кф ${s.odds ?? "—"} — ${s.reason}`);
    say(`  рекомендаций: ${(p.recs ?? []).length}`);
    for (const r of p.recs ?? []) say(`    ${r.label} | ${r.market}:${r.sel} ${r.line ?? ""} | ${pct(r.p)} | кф ${r.odds ?? "—"} | fair ${r.fair} | edge ${pct(r.edge)} | safe ${r.safe}`);
  }
  if (d?.probs) say(`шансы в карточке: хозяева ${pct(d.probs.h)} / ничья ${pct(d.probs.d)} / гости ${pct(d.probs.a)}`);
  if (d?.noVigProbs) say(`без маржи (${d.noVigProbs.book}): хозяева ${pct(d.noVigProbs.h)} / ничья ${pct(d.noVigProbs.d)} / гости ${pct(d.noVigProbs.a)}`);
}
writeFileSync("diag/pick.txt", out.join("\n") + "\n");
