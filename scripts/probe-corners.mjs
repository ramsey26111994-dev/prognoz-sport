/**
 * Проверка источника котировок на угловые (API-Football) прямо из раннера GitHub Actions.
 *
 * Зачем: ключ API_FOOTBALL_KEY живёт в окружении Vercel, но сайт сейчас не собирается,
 * поэтому проверить источник можно только отсюда. Ключ берём из секрета репозитория
 * API_FOOTBALL_KEY; если его нет — скрипт честно об этом пишет.
 *
 * Использование: node scripts/probe-corners.mjs "<регулярка для названий команд>" [сколько матчей]
 */
import { writeFileSync } from "fs";

const key = process.env.API_FOOTBALL_KEY ?? "";
const find = new RegExp(process.argv[2] ?? ".*", "i");
const limit = Number(process.argv[3] ?? 6);
const API = "https://v3.football.api-sports.io";
const FS = "https://www.flashscore.com/x/feed/proxy-fetch";
const H = { "x-fsign": "SW9D1eZo", "user-agent": "Mozilla/5.0" };

const out = [`Проверка API-Football: ${new Date().toISOString()}`, `ключ задан: ${key ? "да (" + key.length + " симв.)" : "НЕТ — добавьте секрет API_FOOTBALL_KEY в GitHub и переменную в Vercel"}`];

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-zа-я0-9]/g, "");
const same = (a, b) => {
  const [x, y] = [norm(a), norm(b)];
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};

if (key) {
  const headers = { "x-apisports-key": key };
  const date = new Date().toISOString().slice(0, 10);
  // 1. Сколько запросов осталось в бесплатном тарифе
  try {
    const st = await fetch(`${API}/status`, { headers }).then((r) => r.json());
    const req = st?.response?.requests;
    out.push(`тариф: ${st?.response?.subscription?.plan ?? "?"} · запросов сегодня ${req?.current ?? "?"} из ${req?.limit_day ?? "?"}`);
  } catch (e) {
    out.push(`статус не получен: ${String(e).slice(0, 120)}`);
  }

  // 2. Расписание на сегодня
  let fixtures = [];
  try {
    const d = await fetch(`${API}/fixtures?date=${date}&timezone=UTC`, { headers }).then((r) => r.json());
    fixtures = d?.response ?? [];
    out.push(`матчей в API-Football на ${date}: ${fixtures.length}`);
    for (const f of fixtures.slice(0, 5)) out.push(`  ${f.fixture?.id} | ${f.teams?.home?.name} — ${f.teams?.away?.name} | ${f.league?.name} | ${f.fixture?.date}`);
  } catch (e) {
    out.push(`расписание не получено: ${String(e).slice(0, 160)}`);
  }

  // 3. Наши футбольные матчи из Flashscore и попытка сопоставления
  let ours = [];
  try {
    const raw = await fetch(`${FS}?path=/x/feed/df_1_${date.replace(/-/g, "")}_1_3_en_1`, { headers: H }).then((r) => r.text());
    const lines = raw.split("~");
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^AA÷([A-Za-z0-9]+)$/);
      if (!m) continue;
      const key2 = m[1];
      let home = "";
      let away = "";
      let ts = 0;
      for (let j = i; j < Math.min(i + 40, lines.length); j++) {
        if (lines[j].startsWith("AE÷") && !home) home = lines[j].slice(3);
        else if (lines[j].startsWith("AF÷") && !away) away = lines[j].slice(3);
        else if (lines[j].startsWith("AD÷") && !ts) ts = Number(lines[j].slice(3)) * 1000;
        else if (j > i && lines[j].startsWith("AA÷")) break;
      }
      if (home && away) ours.push({ key: key2, home, away, ts });
    }
    out.push(`футбольных матчей в Flashscore на ${date}: ${ours.length}`);
  } catch (e) {
    out.push(`Flashscore не отдал список: ${String(e).slice(0, 160)}`);
  }

  // 4. Сопоставление и линии на угловые
  let shown = 0;
  for (const o of ours) {
    if (!find.test(`${o.home} — ${o.away}`)) continue;
    if (shown >= limit) break;
    const hit = fixtures.find((f) => {
      const t = (f.fixture?.timestamp ?? 0) * 1000;
      if (o.ts && Math.abs(t - o.ts) > 3 * 3_600_000) return false;
      return same(f.teams?.home?.name, o.home) || same(f.teams?.away?.name, o.away);
    });
    out.push(`НАШ ${o.key} | ${o.home} — ${o.away} | старт ${o.ts ? new Date(o.ts).toISOString() : "?"}`);
    if (!hit) {
      out.push("  соответствия в API-Football не найдено");
      shown++;
      continue;
    }
    out.push(`  найден: ${hit.fixture.id} | ${hit.teams.home.name} — ${hit.teams.away.name} | ${hit.league.name}`);
    try {
      const od = await fetch(`${API}/odds?fixture=${hit.fixture.id}`, { headers }).then((r) => r.json());
      const books = od?.response?.[0]?.bookmakers ?? [];
      const cornerBets = [];
      for (const b of books) for (const bet of b.bets ?? []) if (/corner|углов/i.test(bet.name)) cornerBets.push(`${b.name}: ${bet.name} → ${bet.values.map((v) => `${v.value}@${v.odd}`).join(", ")}`);
      out.push(`  контор в ответе: ${books.length}, рынков угловых: ${cornerBets.length}`);
      for (const c of cornerBets.slice(0, 8)) out.push(`    ${c}`);
    } catch (e) {
      out.push(`  котировки не получены: ${String(e).slice(0, 160)}`);
    }
    shown++;
  }
}

writeFileSync("diag/corners.txt", out.join("\n") + "\n");
console.log(out.join("\n"));
