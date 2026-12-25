// Достаём из скрипта страницы матча Flashscore: перечисление видов ставок (bettingType),
// сам GraphQL-запрос findOddsByEventId с его хешем и названия вкладок котировок.
// Только чтение. WRITE=1 → diag/enum.txt
import { writeFileSync, mkdirSync } from "node:fs";

const H = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  Accept: "*/*",
  "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
};
const out = [];
const say = (s) => {
  out.push(s);
  console.log(s);
};
async function get(url, headers = H, timeout = 30_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers });
  return { status: r.status, text: await r.text() };
}

const main = async () => {
  say(`Разбор видов ставок ${new Date().toISOString()}`);
  const url = "https://www.flashscorekz.com/res/_fs/build/detail.DQzH6Ar.js";
  const r = await get(url);
  say(`скрипт ${url}: HTTP ${r.status}, ${r.text.length} знаков`);
  if (r.status !== 200) return;
  const t = r.text;

  // 1. Все вхождения bettingType с контекстом
  say("\n=== ВСЕ ВХОЖДЕНИЯ bettingType");
  let from = 0;
  let n = 0;
  while (n < 40) {
    const i = t.indexOf("bettingType", from);
    if (i < 0) break;
    say(`  [${++n}] …${t.slice(Math.max(0, i - 200), i + 200).replace(/\s+/g, " ")}`);
    from = i + 11;
  }

  // 2. Запрос findOddsByEventId целиком (ищем и хеш, и текст запроса)
  say("\n=== ЗАПРОС findOddsByEventId");
  let j = t.indexOf("findOddsByEventId");
  while (j >= 0) {
    say(`  …${t.slice(Math.max(0, j - 700), j + 700).replace(/\s+/g, " ")}`);
    j = t.indexOf("findOddsByEventId", j + 16);
  }

  // 3. Вкладки и подвкладки котировок
  for (const w of ["getOddsComparisonTabNames", "getOddsComparisonSubTabNames", "getOddsComparisonDefaultBettingType", "OddsComparisonTab"]) {
    say(`\n=== ${w}`);
    let k = t.indexOf(w);
    let c = 0;
    while (k >= 0 && c < 4) {
      say(`  …${t.slice(Math.max(0, k - 300), k + 400).replace(/\s+/g, " ")}`);
      k = t.indexOf(w, k + w.length);
      c++;
    }
  }

  // 4. Слова, связанные с угловыми/карточками/фолами рядом со ставками
  say("\n=== СЛОВА О СПЕЦРЫНКАХ");
  for (const w of ["CORNERS", "CORNER_", "Corners", "CARDS", "YELLOW_CARDS", "BOOKING", "FOULS", "FOULS_OVER", "офсайд", "OFFSIDE"]) {
    const c = t.split(w).length - 1;
    say(`  «${w}»: ${c} раз`);
    if (c) {
      let p = t.indexOf(w);
      for (let q = 0; q < Math.min(c, 3) && p >= 0; q++) {
        say(`    …${t.slice(Math.max(0, p - 250), p + 250).replace(/\s+/g, " ")}`);
        p = t.indexOf(w, p + w.length);
      }
    }
  }

  if (process.env.WRITE) {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/enum.txt", out.join("\n") + "\n");
  }
};

await main();
