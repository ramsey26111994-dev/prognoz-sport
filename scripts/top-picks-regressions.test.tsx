import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { TopPicks } from "../src/components/TopPicks";
import { selectTopPicks } from "../src/lib/topPicks";
import { demoContext } from "../src/app/odds-preview/demo";

const picks = selectTopPicks(demoContext);
assert.equal(picks.length, 3, "the display list must contain exactly three picks when enough special lines exist");
assert.deepEqual(
  picks.map((pick) => pick.label),
  ["Тотал угловых · больше 4,5", "Обе забьют · да", "Карточки · больше 4,5"],
  "picks must be the three most confident special markets, sorted by our probability",
);
assert.equal(picks[0].odds, 1.75);
assert.equal(picks[0].probability, 0.78);
assert.ok(picks[0].reason.includes("2,2") && picks[0].reason.includes("2,3") && picks[0].reason.includes("4,5"));
assert.ok(picks[1].reason.includes("70%"), "the BTTS explanation must use the actual H2H sample");
assert.ok(
  picks.every((pick) => pick.odds >= 1.65),
  "every shown coefficient must be at least 1.65",
);
assert.ok(!picks.some((pick) => /фор/i.test(pick.label)), "handicaps must never be recommended in this block");
assert.ok(!picks.some((pick) => pick.label.includes("Модельная оценка без цены")), "a model estimate without a usable coefficient is not a takeable line");
assert.equal(selectTopPicks(demoContext, 2).length, 2, "the component helper also supports a smaller preview");

const specials = demoContext.specials!;
// Use the public shape rather than relying on a provider-specific duplicate.
const duplicateLine = { ...specials.lines[0], book: "Другой бук", p: 0.77, odds: 1.8 };
const deduped = selectTopPicks({
  ...demoContext,
  specials: { ...specials, lines: [...specials.lines, duplicateLine] },
});
assert.equal(deduped.length, 3);
assert.equal(deduped.filter((pick) => pick.id === deduped[0].id).length, 1, "the same outcome from two books must occupy one slot");
assert.equal(deduped[0].book, "Betfair", "the higher-probability quote wins the duplicate slot");

// A confident handicap and a too-short price must both stay out, even when
// their model probability is higher than every eligible special line.
const filtered = selectTopPicks({
  ...demoContext,
  specials: {
    ...specials,
    lines: [
      { ...specials.lines[0], p: 0.9, odds: 1.5 },
      {
        kind: "handicap",
        label: "Фора угловых",
        sel: "2",
        line: 1.5,
        p: 0.95,
        noVigP: 0.5,
        odds: 2.1,
        book: "Betfair",
        edge: 0.45,
        ev: 1,
        n: 12,
      },
      ...specials.lines,
    ],
  },
});
assert.ok(filtered.every((pick) => pick.odds >= 1.65), "coefficients below 1.65 must be filtered out");
assert.ok(!filtered.some((pick) => /фор/i.test(pick.label)), "handicap lines must be filtered out");

const html = renderToStaticMarkup(<TopPicks {...demoContext} />);
assert.equal((html.match(/data-top-pick=/g) ?? []).length, 3, "SSR must render exactly three recommendation cards");
assert.ok(html.includes("Тотал угловых · больше 4,5"));
assert.ok(html.includes("1.75") && html.includes("78%") && html.includes("text-gold"), "the chosen corners coefficient and percentage must be yellow");
assert.ok(/text-gold[^>]*>\s*1\.75/.test(html) && /text-gold[^>]*>\s*78%/.test(html), "the coefficient and percentage digits themselves must be yellow (text-gold)");
assert.ok(!/text-ok[^>]*>\s*1\.75/.test(html) && !/text-ok[^>]*>\s*78%/.test(html), "the digits must no longer be green");
assert.ok(html.includes("2.00") && html.includes("66%"), "every chosen pick must show its coefficient and confidence");
assert.ok(html.includes("Почему:") && html.includes("4,5"), "each card must include its explanation");
assert.ok(/text-center[^>]*>\s*<b[^>]*>Почему:/.test(html), "the why-comment must be centred");
assert.ok(html.includes("-webkit-line-clamp:2"), "the why-comment must wrap to two lines instead of one truncated line");
assert.ok(!/truncate[^>]*>\s*<b[^>]*>Почему:/.test(html), "the why-comment must no longer be squeezed into a single truncated line");
assert.ok(html.includes("остальные скрыты") && html.includes("Рекомендуем") && html.includes("text-gold"), "the compact block must show the centred yellow Рекомендуем heading");
for (const hidden of ["ТМ 2.5", "ТБ 2.5", "П1 · Команда А", "1X · Команда А", "Модельная оценка без цены"])
  assert.ok(!html.includes(hidden), `non-special or ineligible demo line must not be rendered: ${hidden}`);

// Statistical fallback: with no special-market data, totals priced by the
// bookmaker are filled from recent championship form blended with H2H.
const statPicks = selectTopPicks({
  recommendations: [],
  specials: null,
  homeGames: demoContext.homeGames,
  awayGames: demoContext.awayGames,
  h2hGames: demoContext.h2hGames,
  totals: [{ line: 2.5, over: 2.0, under: 1.8, book: "Bet365" }],
});
assert.ok(statPicks.length >= 1, "statistical totals must fill an otherwise empty block");
assert.ok(statPicks[0].label.startsWith("ТМ"), "the low combined form must favour the under");
assert.ok(
  statPicks[0].reason.includes("чемпионата") && statPicks[0].reason.includes("личным встречам"),
  "the statistical reason must cite league form and H2H, not H2H alone",
);
assert.ok(statPicks.every((pick) => pick.odds >= 1.65), "statistical fill must respect the 1.65 coefficient bar");
const statLines = statPicks.map((pick) => pick.label.replace(/^[Т][БМ]\s*/, ""));
assert.equal(new Set(statLines).size, statLines.length, "opposite sides of the same total line must not both be recommended");

const emptyHtml = renderToStaticMarkup(<TopPicks recommendations={[]} specials={null} />);
assert.ok(emptyHtml.includes("Пока нет трёх линий"), "an empty state must not invent recommendations");
assert.equal((emptyHtml.match(/data-top-pick=/g) ?? []).length, 0);

console.log("top picks regressions: ok");
