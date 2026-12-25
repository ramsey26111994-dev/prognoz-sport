// Ищем в странице матча и во всех скриптах сайта Flashscore запрос, который отдаёт
// котировки на угловые и карточки. Только чтение. WRITE=1 → diag/web2.txt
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
const ctx = (text, word, before = 400, after = 400, limit = 3) => {
  let from = 0;
  let n = 0;
  while (n < limit) {
    const i = text.indexOf(word, from);
    if (i < 0) break;
    say(`      …${text.slice(Math.max(0, i - before), i + after).replace(/\s+/g, " ")}`);
    from = i + word.length;
    n++;
  }
  return n;
};

const WORDS = ["CORNER", "Corner", "corner", "YELLOW_CARD", "FOUL", "findOddsByEventId", "pq_graphql", "bettingType", "CORNERS_OVER"];

const main = async () => {
  say(`Поиск запроса котировок на спецрынки ${new Date().toISOString()}`);

  // 1. Страница лиги: достаём ссылки на матчи
  const league = "https://www.flashscorekz.com/football/england/premier-league/";
  const lr = await get(league);
  say(`страница лиги: HTTP ${lr.status}, ${lr.text.length} знаков`);
  const links = [...new Set([...lr.text.matchAll(/href="(\/match\/[^"]+)"/g)].map((m) => m[1]))];
  say(`ссылок на матчи: ${links.length}, например ${links.slice(0, 3).join(" | ")}`);

  // 2. Страница матча: ищем упоминания нужных слов и показываем контекст
  const matchUrl = links.length ? new URL(links[0], "https://www.flashscorekz.com").href : null;
  let matchText = "";
  if (matchUrl) {
    const mr = await get(matchUrl);
    matchText = mr.text;
    say(`\nстраница матча ${matchUrl}: HTTP ${mr.status}, ${mr.text.length} знаков`);
    for (const w of WORDS) {
      const n = matchText.split(w).length - 1;
      if (!n) continue;
      say(`  «${w}» — ${n} раз`);
      ctx(matchText, w);
    }
  }

  // 3. Все скрипты со страниц матча и лиги
  const srcs = new Set();
  for (const t of [lr.text, matchText]) {
    for (const m of t.matchAll(/<script[^>]+src="([^"]+)"/g)) {
      const u = m[1].startsWith("http") ? m[1] : new URL(m[1], "https://www.flashscorekz.com").href;
      srcs.add(u);
    }
  }
  const list = [...srcs].filter((u) => /\/res\/_fs\/build\//.test(u) || /odds|match|detail/i.test(u));
  say(`\nскриптов к разбору: ${list.length} из ${srcs.size}`);
  for (const u of list) {
    try {
      const r = await get(u, H, 30_000);
      if (r.status !== 200 || !r.text.length) continue;
      const hits = WORDS.map((w) => [w, r.text.split(w).length - 1]).filter(([, n]) => n);
      if (!hits.length) continue;
      say(`  ${u.split("/").pop()}: ${r.text.length} знаков, находки ${hits.map(([w, n]) => `${w}×${n}`).join(", ")}`);
      for (const w of ["findOddsByEventId", "CORNERS_OVER", "YELLOW_CARD", "CORNER"]) {
        if (r.text.includes(w)) ctx(r.text, w, 300, 300, 2);
      }
    } catch (e) {
      say(`  ${u.split("/").pop()}: ${e.message}`);
    }
  }

  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/web2.txt", out.join("\n") + "\n");
  }
};

await main();
