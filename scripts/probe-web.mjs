// Поиск скрытых запросов с котировками на угловые/карточки/фолы в скриптах самого сайта Flashscore.
// Только чтение. Запуск: node scripts/probe-web.mjs   (WRITE=1 → diag/web.txt)
import { writeFileSync, mkdirSync } from "node:fs";

const H = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
};
const out = [];
const say = (s) => {
  out.push(s);
  console.log(s);
};
async function get(url, headers = H, timeout = 25_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers });
  return { status: r.status, text: await r.text() };
}

const WORDS = ["CORNER", "Corner", "corner", "CARDS_OVER", "YELLOW_CARDS", "FOULS", "FOUL_", "findOdds", "OddsByEventId", "pq_graphql", "_hash="];

const main = async () => {
  say(`Поиск скрытых запросов котировок ${new Date().toISOString()}`);
  const pages = ["https://www.flashscorekz.com/", "https://www.flashscore.com/", "https://www.flashscorekz.com/football/england/premier-league/"];
  const bundles = new Set();
  for (const p of pages) {
    try {
      const r = await get(p);
      say(`страница ${p}: HTTP ${r.status}, ${r.text.length} знаков`);
      if (r.status !== 200) continue;
      const srcs = [...r.text.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
      say(`  скриптов найдено ${srcs.length}: ${srcs.slice(0, 6).join(", ")}`);
      for (const s of srcs) {
        const u = s.startsWith("http") ? s : new URL(s, p).href;
        bundles.add(u);
      }
      // Прямые упоминания нужных слов в самой странице
      for (const w of WORDS) {
        const n = r.text.split(w).length - 1;
        if (n) say(`  в странице «${w}» ${n} раз`);
      }
    } catch (e) {
      say(`страница ${p}: ${e.message}`);
    }
  }

  say(`\nразбираю скрипты (${[...bundles].slice(0, 12).length} из ${bundles.size})`);
  let i = 0;
  for (const u of [...bundles].slice(0, 12)) {
    i++;
    try {
      const r = await get(u, H, 30_000);
      if (r.status !== 200) {
        say(`  [${i}] ${u.slice(-60)}: HTTP ${r.status}`);
        continue;
      }
      const hits = WORDS.map((w) => [w, r.text.split(w).length - 1]).filter(([, n]) => n);
      if (!hits.length) {
        say(`  [${i}] ${u.slice(-60)}: ${r.text.length} знаков, нужных слов нет`);
        continue;
      }
      say(`  [${i}] ${u.slice(-60)}: ${r.text.length} знаков, находки: ${hits.map(([w, n]) => `${w}×${n}`).join(", ")}`);
      // Показываем контекст вокруг упоминаний котировок и угловых
      for (const w of ["CORNER", "Corner", "findOdds", "OddsByEventId"]) {
        const idx = r.text.indexOf(w);
        if (idx < 0) continue;
        say(`      …${r.text.slice(Math.max(0, idx - 260), idx + 260).replace(/\s+/g, " ")}`);
      }
    } catch (e) {
      say(`  [${i}] ${u.slice(-60)}: ${e.message}`);
    }
  }

  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/web.txt", out.join("\n") + "\n");
  }
};

await main();
