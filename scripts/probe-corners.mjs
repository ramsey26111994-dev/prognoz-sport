/**
 * Проверка источника котировок на угловые (5DollarFootballAPI) из раннера GitHub Actions.
 *
 * Зачем: ключ живёт в окружении Vercel, но сайт сейчас не собирается, поэтому проверить
 * источник можно только отсюда. Ключ берём из секрета репозитория FOOTBALL_API_KEY
 * (принимаем и API_FOOTBALL_KEY). Если ключа нет — скрипт честно об этом пишет.
 *
 * Использование: node scripts/probe-corners.mjs "<регулярка для названий команд>" [сколько матчей]
 */
import { writeFileSync } from "fs";

const key = process.env.FOOTBALL_API_KEY ?? process.env.API_FOOTBALL_KEY ?? "";
const find = new RegExp(process.argv[2] ?? ".*", "i");
const limit = Number(process.argv[3] ?? 8);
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

if (key) {
  const headers = { Authorization: `Bearer ${key}` };
  const start = Math.floor(new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z").getTime() / 1000);
  try {
    const r = await fetch(`${API}/fixtures?start_time=${start}&end_time=${start + 86399}&per_page=100&lang=ru`, { headers });
    const d = await r.json();
    const list = d?.data ?? [];
    out.push(`HTTP ${r.status} · матчей за сутки: ${list.length}${d?.notice ? ` · notice: ${JSON.stringify(d.notice)}` : ""}`);
    if (d?.error) out.push(`ошибка источника: ${JSON.stringify(d.error)}`);
    const shown = list.filter((f) => find.test(`${f.teams?.home?.name} — ${f.teams?.away?.name}`)).slice(0, limit);
    out.push(`подходит под «${find.source}»: ${shown.length}`);
    for (const f of shown) {
      out.push(`МАТЧ ${f.id} | ${f.league?.name} | ${f.teams?.home?.name} — ${f.teams?.away?.name} | старт ${f.kickoff_utc} | статус ${f.status}`);
      try {
        const o = await fetch(`${API}/fixtures/${f.id}/odds`, { headers }).then((x) => x.json());
        const b = o?.data?.bookmakers?.[0];
        if (!b) {
          out.push(`  котировок нет${o?.error ? ` · ${JSON.stringify(o.error)}` : ""}`);
          continue;
        }
        for (const m of ["corner_line", "corner_asian", "corner_line_half"]) {
          const v = b.odds?.[m];
          out.push(`  ${b.name} · ${m}: ${JSON.stringify(v)}`);
        }
      } catch (e) {
        out.push(`  котировки не получены: ${String(e).slice(0, 140)}`);
      }
      // Таблица угловых лиги: сколько команды подают и допускают
      try {
        const s = await fetch(`${API}/standings?league=${f.league?.id}&type=corner&lang=ru`, { headers }).then((x) => x.json());
        const rows = s?.data?.table ?? [];
        out.push(`  таблица угловых лиги «${f.league?.name}»: строк ${rows.length}`);
        for (const r of rows.filter((r) => same(r.team?.name, f.teams?.home?.name) || same(r.team?.name, f.teams?.away?.name)))
          out.push(`    ${r.team?.name}: играл ${r.played}, подаёт ${r.average_for}, допускает ${r.average_against} (1-й тайм ${r.first_half?.average_for}/${r.first_half?.average_against})`);
      } catch (e) {
        out.push(`  таблица угловых не получена: ${String(e).slice(0, 140)}`);
      }
    }
  } catch (e) {
    out.push(`источник не ответил: ${String(e).slice(0, 200)}`);
  }
}
writeFileSync("diag/corners.txt", out.join("\n") + "\n");
console.log(out.join("\n"));
