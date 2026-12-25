/**
 * Проверка источника (5DollarFootballAPI) из раннера GitHub Actions.
 * Ключ — секрет репозитория FOOTBALL_API_KEY (принимаем и API_FOOTBALL_KEY).
 *
 * Отдельно проверяется достоверность угловых: сверяем среднее по отдельным матчам
 * команды с тем, что источник сам пишет в таблице угловых лиги, и с тем, что по тем же
 * матчам отдаёт Flashscore. Если числа расходятся — модели верить нельзя, и мы должны
 * знать об этом.
 *
 * Использование: node scripts/probe-corners.mjs "<регулярка для названий команд>" [сколько матчей]
 */
import { writeFileSync } from "fs";

const key = process.env.FOOTBALL_API_KEY ?? process.env.API_FOOTBALL_KEY ?? "";
const find = new RegExp(process.argv[2] ?? ".*", "i");
const limit = Number(process.argv[3] ?? 2);
const API = "https://api.5dollarfootballapi.com/v1";
const FS = "https://www.flashscore.com/x/feed/proxy-fetch";
const out = [`Проверка 5DollarFootballAPI: ${new Date().toISOString()}`, `ключ задан: ${key ? "да" : "НЕТ"}`];
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-zа-я0-9]/g, "");
const same = (a, b) => {
  const [x, y] = [norm(a), norm(b)];
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};
const H = key ? { Authorization: `Bearer ${key}` } : {};

if (key) {
  // Сначала проверяем справочники: пустой список fixtures может означать,
  // что лига или команды не входят в текущий план, а не ошибку сопоставления.
  for (const [kind, query, extra] of [["leagues", "Libyan", ""], ["leagues", "Libya", ""], ["leagues", "", "&country=LY"], ["teams", "Sharara", ""], ["teams", "Nasr", ""]]) {
    const response = await fetch(`${API}/${kind}?${query ? `search=${encodeURIComponent(query)}` : "per_page=100"}${extra}&per_page=100&lang=ru`, { headers: H });
    const j = await response.json().catch(() => ({}));
    const rows = j?.data ?? [];
    out.push(`СПРАВОЧНИК ${kind}?${query ? `search=${query}` : extra}: HTTP ${response.status}, найдено ${rows.length}, ошибка ${JSON.stringify(j?.error ?? j?.message ?? null)}`);
    for (const row of rows.slice(0, 10)) out.push(`  ${row.id} | ${row.name ?? row.short_name ?? ""} | ${row.country?.name ?? row.country?.code ?? ""}`);
  }
  let list = [];
  let day = "";
  const seen = new Set();
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  // Проверяем и прошедшие даты: матч мог быть уже сыгран, а проба только
  // следующих дней покажет ноль даже при наличии данных в источнике.
  for (let i = -7; i <= 4; i++) {
    const start = Math.floor(new Date(today.getTime() + i * 864e5).getTime() / 1000);
    const d = new Date(start * 1000).toISOString().slice(0, 10);
    const response = await fetch(`${API}/fixtures?start_time=${start}&end_time=${start + 86400}&per_page=100&page=1&lang=ru`, { headers: H });
    const j = await response.json().catch(() => ({}));
    const got = j?.data ?? [];
    out.push(`${d}: HTTP ${response.status}, матчей ${got.length}, еще страниц ${Boolean(j?.pagination?.has_more)}${j?.error ? `, ошибка ${j.error}` : ""}`);
    if (got.length && !day) day = d;
    for (const f of got) if (f?.id != null && !seen.has(Number(f.id))) { seen.add(Number(f.id)); list.push(f); }
  }
  out.push(`смотрим матчи за ${day || "диапазон"}, всего уникальных ${list.length}`);
  const shown = list.filter((f) => find.test(`${f.teams?.home?.name} — ${f.teams?.away?.name}`)).slice(0, limit);
  for (const f of shown) {
    out.push(`МАТЧ ${f.id} | ${f.league?.name} | ${f.teams?.home?.name} — ${f.teams?.away?.name} | ${f.kickoff_utc}`);
    // 1. Таблица угловых лиги — что источник сам говорит про команду за сезон
    const st = await fetch(`${API}/standings?league=${f.league?.id}&type=corner&lang=ru`, { headers: H }).then((x) => x.json());
    const rows = st?.data?.table ?? [];
    const season = rows.filter((r) => same(r.team?.name, f.teams?.home?.name) || same(r.team?.name, f.teams?.away?.name));
    for (const r of season) out.push(`  ТАБЛИЦА угловых: ${r.team?.name} — играл ${r.played}, подаёт ${r.average_for}, допускает ${r.average_against}`);
    // 2. Те же команды: угловые в каждом сыгранном матче
    for (const [side, team] of [["хозяева", f.teams?.home], ["гости", f.teams?.away]]) {
      const j = await fetch(`${API}/teams/${team?.id}/fixtures?status=finished&per_page=40&lang=ru`, { headers: H }).then((x) => x.json());
      const ms = (j?.data ?? []).filter((m) => m.corners?.home != null);
      const vals = ms.map((m) => {
        const isHome = m.teams?.home?.id === team?.id;
        return { for: isHome ? m.corners.home : m.corners.away, against: isHome ? m.corners.away : m.corners.home, m, isHome };
      });
      const mean = (a) => (a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 100) / 100 : null);
      out.push(`  МАТЧИ ${side} ${team?.name}: ${ms.length} шт., среднее подаёт ${mean(vals.map((v) => v.for))}, допускает ${mean(vals.map((v) => v.against))}`);
      for (const v of vals.slice(0, 8))
        out.push(`    ${v.m.kickoff_utc?.slice(0, 10)} ${v.m.teams?.home?.name} ${v.m.goals?.home}:${v.m.goals?.away} ${v.m.teams?.away?.name} | угловые дома-гости ${v.m.corners.home}:${v.m.corners.away} → для ${team?.name} ${v.for}:${v.against}`);
      // 3. Сверка с Flashscore по первому матчу списка
      const first = vals[0];
      if (first) {
        const d = first.m.kickoff_utc.slice(0, 10).replace(/-/g, "");
        try {
          const raw = await fetch(`${FS}?path=/x/feed/df_1_${d}_1_3_en_1`, { headers: { "x-fsign": "SW9D1eZo", "user-agent": "Mozilla/5.0" } }).then((r) => r.text());
          const home = first.m.teams?.home?.name ?? "";
          const away = first.m.teams?.away?.name ?? "";
          const chunks = raw.split("~");
          let fsKey = null;
          for (let i = 0; i < chunks.length; i++) {
            if (!chunks[i].startsWith("AE÷")) continue;
            const h = chunks[i].slice(3);
            const a = chunks[i + 1]?.startsWith("AF÷") ? chunks[i + 1].slice(3) : "";
            if (same(h, home) && same(a, away)) {
              for (let j = i; j >= 0; j--) if (chunks[j].startsWith("AA÷")) { fsKey = chunks[j].slice(3); break; }
              break;
            }
          }
          out.push(`  СВЕРКА с Flashscore: ${home} — ${away} (${d}) → ${fsKey ? "матч " + fsKey + " найден" : "матч не найден в ленте Flashscore"}`);
          if (fsKey) {
            const sraw = await fetch(`${FS}?path=/x/feed/df_st_1_${fsKey}`, { headers: { "x-fsign": "SW9D1eZo", "user-agent": "Mozilla/5.0" } }).then((r) => r.text());
            const st2 = sraw.split("~").filter((x) => x.startsWith("SG÷") || x.startsWith("SH÷") || x.startsWith("SI÷"));
            let label = "";
            let h2 = "";
            let a2 = "";
            const pairs = [];
            for (const c of st2) {
              if (c.startsWith("SG÷")) {
                if (label) pairs.push([label, h2, a2]);
                [label, h2, a2] = [c.slice(3), "", ""];
              } else if (c.startsWith("SH÷")) h2 = c.slice(3);
              else if (c.startsWith("SI÷")) a2 = c.slice(3);
            }
            if (label) pairs.push([label, h2, a2]);
            for (const [l, hv, av] of pairs.filter(([l]) => /углов|карточ|фол/i.test(l)))
              out.push(`    Flashscore ${l}: ${hv}:${av}`);
            out.push(`    источник:       угловые ${first.m.corners.home}:${first.m.corners.away}, карточки ${first.m.cards?.home?.yellow ?? "-"}:${first.m.cards?.away?.yellow ?? "-"}`);
          }
        } catch (e) {
          out.push(`  сверка не удалась: ${String(e).slice(0, 140)}`);
        }
      }
    }
  }
}
writeFileSync("diag/corners.txt", out.join("\n") + "\n");
console.log(out.join("\n"));
