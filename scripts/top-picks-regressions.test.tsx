import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { TopPicks } from "../src/components/TopPicks";
import { selectTopPicks } from "../src/lib/topPicks";
import { demoContext } from "../src/app/odds-preview/demo";
import type { Game, RecView, SpecialsView } from "../src/lib/types";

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

// ХОККЕЙ: баннер собирается по статистике, а не тремя тоталами с разных
// линий. Ожидаемый тотал 5,0 (форма чемпионата + H2H) — одна сторона ТБ 4,5,
// без ТМ 4,5 и без второго ТБ 5,5; плюс броски по воротам и П1.
let hkN = 0;
const hkGame = (gf: number, ga: number, r: "W" | "L" = "W"): Game =>
  ({ id: `hk-${hkN++}`, ts: 0, opp: "Opponent", oppLogo: null, home: true, gf, ga, r, league: "Extraliga" }) as Game;
const hkHome = [hkGame(2, 3, "L"), hkGame(3, 2), hkGame(4, 1), hkGame(1, 4, "L")];
const hkAway = [hkGame(3, 2), hkGame(2, 3, "L"), hkGame(4, 1), hkGame(1, 4, "L")];
const hkH2h = [hkGame(3, 2), hkGame(2, 3, "L")];
const hkTotals = [
  { line: 4.5, over: 1.72, under: 2.2, book: "1xBet" },
  { line: 5.5, over: 2.4, under: 1.75, book: "Unibet" },
];
const hkRec = (partial: Partial<RecView>): RecView => ({ line: null, unit: null, book: "Winline", edge: null, ev: null, ...partial } as unknown as RecView);
const hkRecs: RecView[] = [
  hkRec({ market: "ml", sel: "1", label: "П1 · Хозяева", p: 0.62, odds: 1.9 }),
  hkRec({ market: "ml", sel: "2", label: "П2 · Гости", p: 0.38, odds: 2.1 }),
  hkRec({ market: "total", sel: "under", label: "ТМ 4,5", line: 4.5, p: 0.44, odds: 2.2 }),
];
const hkSpecials = {
  at: 0,
  source: null,
  fixtureId: null,
  lines: [
    { kind: "total", label: "Броски по воротам · наша линия", sel: "over", line: 55.5, p: 0.6, noVigP: null, odds: null, book: null, edge: null, ev: null, n: 10 },
    { kind: "total", label: "Броски по воротам · наша линия", sel: "under", line: 55.5, p: 0.4, noVigP: null, odds: null, book: null, edge: null, ev: null, n: 10 },
    { kind: "total", label: "Штрафные минуты · наша линия", sel: "over", line: 12.5, p: 0.58, noVigP: null, odds: null, book: null, edge: null, ev: null, n: 10 },
  ],
  avg: { home: null, away: null, n: 0 },
  cards: { home: null, away: null, n: 0 },
  missing: [],
  note: "",
} as unknown as SpecialsView;
const hkContext = {
  cat: "hockey" as const,
  recommendations: hkRecs,
  specials: hkSpecials,
  totals: hkTotals,
  homeGames: hkHome,
  awayGames: hkAway,
  h2hGames: hkH2h,
  homeName: "Хозяева",
  awayName: "Гости",
};
const hkPicks = selectTopPicks(hkContext);
assert.equal(hkPicks.length, 3, "hockey banner must show three picks");
assert.ok(/брос/i.test(hkPicks[0].label), "shots on goal must lead the hockey banner");
const hkGoalTotals = hkPicks.filter((pick) => /^Т[БМ]\s/.test(pick.label));
assert.equal(hkGoalTotals.length, 1, "exactly one goals total in the hockey banner");
assert.ok(
  hkGoalTotals[0].label === "ТБ 4,5" || hkGoalTotals[0].label === "ТМ 5,5",
  `single total must be the strongest side consistent with expected 5,0, got ${hkGoalTotals[0].label}`,
);
assert.ok(!hkPicks.some((pick) => pick.label.startsWith(hkGoalTotals[0].label.startsWith("ТБ") ? "ТМ" : "ТБ")), "no opposite side of any goals total next to the chosen one");
assert.ok(hkPicks.some((pick) => pick.id.startsWith("market:ml:")), "П1/П2 moneyline must be in the hockey banner");
assert.ok(hkPicks.every((pick) => pick.odds >= 1.65));

const hkNoSpecials = selectTopPicks({ ...hkContext, specials: null });
assert.equal(hkNoSpecials.filter((pick) => /^Т[БМ]\s/.test(pick.label)).length, 1, "without specials still exactly one goals total");
assert.ok(hkNoSpecials.some((pick) => pick.id.startsWith("market:ml:")), "moneyline stays without specials data");

// Низкий ожидаемый тотал — одна сторона ТМ, без ТБ рядом.
const hkLow = selectTopPicks({
  ...hkContext,
  specials: null,
  homeGames: [hkGame(2, 1), hkGame(1, 2, "L")],
  awayGames: [hkGame(2, 1), hkGame(2, 1)],
  h2hGames: [hkGame(2, 1), hkGame(1, 2, "L")],
});
assert.ok(hkLow.some((pick) => pick.label.startsWith("ТМ")), "low expected total must recommend the under");
assert.ok(!hkLow.some((pick) => pick.label.startsWith("ТБ")), "no over next to the under");

// Крайние элементы строк сдвинуты от краёв карточки к центру: название и кф,
// процент и букмекер не прижаты к краям.
assert.ok(html.includes("gap-2 px-6"), "pick label and odds rows must be inset toward the centre");
assert.ok(html.includes("gap-1.5 px-6"), "probability and bookmaker row must be inset the same way");
assert.ok(html.includes("right-6"), "the header hint must align with the inset right column");

console.log("top picks regressions: ok");
