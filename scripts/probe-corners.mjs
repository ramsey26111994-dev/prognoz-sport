/**
 * Проверка источника котировок (5DollarFootballAPI) из раннера GitHub Actions.
 *
 * Зачем: ключ живёт в окружении Vercel, но сайт сейчас не собирается, поэтому проверить
 * источник можно только отсюда. Ключ берём из секрета репозитория FOOTBALL_API_KEY
 * (принимаем и API_FOOTBALL_KEY). Если ключа нет — скрипт честно об этом пишет.
 *
 * Смотрим: какие матчи источник отдаёт на ближайшие дни, какие рынки у букмекера есть
 * на самом деле (угловые, карточки, обе забьют, фолы и прочее) и таблицу угловых лиги.
 *
 * Использование: node scripts/probe-corners.mjs "<регулярка для названий команд>" [сколько матчей]
 */
import { writeFileSync } from "fs";

const key = process.env.FOOTBALL_API_KEY ?? process.env.API_FOOTBALL_KEY ?? "";
const find = new RegExp(process.argv[2] ?? ".*", "i");
const limit = Number(process.argv[3] ?? 5);
const API = "https://api.5dollarfootballapi.com/v1";
const out = [
  `Проверка 5DollarFootballAPI: ${new Date().toISOString()}`,
  `ключ задан: ${key ? "да (" + key.length + " симв.)" : "НЕТ — добавьте секрет FOOTBALL_API_KEY в GitHub и переменную в Vercel"}`,
];
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-zа-я0-9]/g, "");
const same = (a, b) => {
  const [x, y] = [norm(a), norm(b)];
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};
const H = key ? { Authorization: `Bearer ${key}` } : {};

if (key) {
  // Матчи: сегодня и три следующего дня — на Рождество в топ-5 лигах пусто
  let list = [];
  let day = "";
  for (let i = 0; i < 4 && !list.length; i++) {
    const start = Math.floor(new Date(new Date(Date.now() + i * 864e5).toISOString().slice(0, 10) + "T00:00:00Z").getTime() / 1000);
    const d = new Date(start * 1000).toISOString().slice(0, 10);
    try {
      const r = await fetch(`${API}/fixtures?start_time=${start}&end_time=${start + 86399}&per_page=100&lang=ru`, { headers: H });
      const j = await r.json();
      const got = j?.data ?? [];
      out.push(`${d}: HTTP ${r.status} · матчей ${got.length}${j?.notice ? ` · ${j.notice.message ?? j.notice.code}` : ""}`);
      if (j?.error) out.push(`  ошибка: ${JSON.stringify(j.error)}`);
      if (got.length) [list, day] = [got, d];
    } catch (e) {
      out.push(`${d}: источник не ответил: ${String(e).slice(0, 140)}`);
    }
  }
  out.push(list.length ? `смотрим матчи за ${day}` : "за четыре дня матчей источника нет");

  const shown = list.filter((f) => find.test(`${f.teams?.home?.name} — ${f.teams?.away?.name}`)).slice(0, limit);
  const marketNames = new Set();
  for (const f of shown) {
    out.push(`МАТЧ ${f.id} | ${f.league?.name} | ${f.teams?.home?.name} — ${f.teams?.away?.name} | старт ${f.kickoff_utc} | ${f.status}`);
    try {
      const o = await fetch(`${API}/fixtures/${f.id}/odds`, { headers: H }).then((x) => x.json());
      const b = o?.data?.bookmakers?.[0];
      if (!b) {
        out.push(`  котировок нет${o?.error ? ` · ${JSON.stringify(o.error)}` : ""}`);
        continue;
      }
      out.push(`  букмекер: ${b.name} (${b.slug}) · рынков в ответе: ${Object.keys(b.odds ?? {}).length}`);
      for (const [m, v] of Object.entries(b.odds ?? {})) {
        marketNames.add(m);
        out.push(`    ${m}: ${JSON.stringify(v).slice(0, 300)}`);
      }
    } catch (e) {
      out.push(`  котировки не получены: ${String(e).slice(0, 140)}`);
    }
    // Форма команд и личные встречи: матчи каждой команды, среди них — общие
    try {
      const [hid, aid] = [f.teams?.home?.id, f.teams?.away?.id];
      if (hid && aid) {
        const [hm, am] = await Promise.all([
          fetch(`${API}/teams/${hid}/fixtures?status=finished&per_page=40&lang=ru`, { headers: H }).then((x) => x.json()),
          fetch(`${API}/teams/${aid}/fixtures?status=finished&per_page=40&lang=ru`, { headers: H }).then((x) => x.json()),
        ]);
        const [hl, al] = [hm?.data ?? [], am?.data ?? []];
        const h2h = hl.filter((m) => m.teams?.home?.id === aid || m.teams?.away?.id === aid);
        out.push(`  форма: ${f.teams?.home?.name} — ${hl.length} матчей, ${f.teams?.away?.name} — ${al.length} матчей; личных встреч найдено ${h2h.length}`);
        for (const m of h2h.slice(0, 6))
          out.push(`    ЛИЧНАЯ ${m.kickoff_utc?.slice(0, 10)} | ${m.teams?.home?.name} ${m.goals?.home}:${m.goals?.away} ${m.teams?.away?.name} | ${m.league?.name} | угловые ${m.corners?.home ?? "-"}:${m.corners?.away ?? "-"} | карточки ${m.cards?.home?.yellow ?? "-"}:${m.cards?.away?.yellow ?? "-"}`);
        for (const [name, list2] of [[f.teams?.home?.name, hl], [f.teams?.away?.name, al]]) {
          out.push(`    последние матчи ${name}:`);
          for (const m of list2.slice(0, 5))
            out.push(`      ${m.kickoff_utc?.slice(0, 10)} | ${m.teams?.home?.name} ${m.goals?.home}:${m.goals?.away} ${m.teams?.away?.name} | угловые ${m.corners?.home ?? "-"}:${m.corners?.away ?? "-"} | карточки ${m.cards?.home?.yellow ?? "-"}:${m.cards?.away?.yellow ?? "-"}`);
        }
      } else out.push("  у матча нет id команд — форму и личные встречи не получить");
    } catch (e) {
      out.push(`  форма и личные встречи не получены: ${String(e).slice(0, 140)}`);
    }
    try {
      const s = await fetch(`${API}/standings?league=${f.league?.id}&type=corner&lang=ru`, { headers: H }).then((x) => x.json());
      const rows = s?.data?.table ?? [];
      out.push(`  таблица угловых лиги: строк ${rows.length}`);
      const cs = await fetch(`${API}/standings?league=${f.league?.id}&type=card&lang=ru`, { headers: H }).then((x) => x.json());
      const crows = cs?.data?.table ?? [];
      out.push(`  таблица карточек лиги: строк ${crows.length}`);
      for (const r of crows.filter((r) => same(r.team?.name, f.teams?.home?.name) || same(r.team?.name, f.teams?.away?.name)))
        out.push(`    ${r.team?.name}: карточек получает ${r.average_for}, соперники ${r.average_against}`);
      for (const r of rows.filter((r) => same(r.team?.name, f.teams?.home?.name) || same(r.team?.name, f.teams?.away?.name)))
        out.push(`    ${r.team?.name}: играл ${r.played}, подаёт ${r.average_for}, допускает ${r.average_against} (1-й тайм ${r.first_half?.average_for}/${r.first_half?.average_against})`);
    } catch (e) {
      out.push(`  таблица угловых не получена: ${String(e).slice(0, 140)}`);
    }
  }
  if (marketNames.size) out.push(`ВСЕ РЫНКИ В ОТВЕТЕ: ${[...marketNames].join(", ")}`);
}
writeFileSync("diag/corners.txt", out.join("\n") + "\n");
console.log(out.join("\n"));
