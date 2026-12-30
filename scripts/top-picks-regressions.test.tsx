import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { TopPicks } from "../src/components/TopPicks";
import { selectTopPicks } from "../src/lib/topPicks";
import { demoContext } from "../src/app/odds-preview/demo";

const picks = selectTopPicks(demoContext);
assert.equal(picks.length, 3, "the display list must contain exactly three picks when enough real lines exist");
assert.deepEqual(
  picks.map((pick) => pick.label),
  ["Тотал угловых · больше 4,5", "ТБ 2.5", "Обе забьют — да"],
  "picks must be sorted by our probability",
);
assert.equal(picks[0].odds, 1.75);
assert.equal(picks[0].probability, 0.78);
assert.ok(picks[0].reason.includes("2,2") && picks[0].reason.includes("2,3") && picks[0].reason.includes("4,5"));
assert.ok(picks[1].reason.includes("3,0"), "the total explanation must use the actual demo form averages");
assert.ok(picks[2].reason.includes("70%"), "the BTTS explanation must use the actual H2H sample");
assert.ok(!picks.some((pick) => pick.label.includes("Модельная оценка без цены")), "a model estimate without a price is not a takeable line");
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

const html = renderToStaticMarkup(<TopPicks {...demoContext} />);
assert.equal((html.match(/data-top-pick=/g) ?? []).length, 3, "SSR must render exactly three recommendation cards");
assert.ok(html.includes("Тотал угловых · больше 4,5"));
assert.ok(html.includes("1.75") && html.includes("78%") && html.includes("text-ok"), "the high-confidence corners pick must be green");
assert.ok(html.includes("Почему:") && html.includes("4,5"), "each card must include its explanation");
assert.ok(html.includes("остальные скрыты") && html.includes("Спецсобытие"), "the compact block must label the special-event top three");
for (const hidden of ["ТМ 2.5", "П1 · Команда А", "1X · Команда А", "Модельная оценка без цены", "Карточки · больше 4,5"])
  assert.ok(!html.includes(hidden), `hidden demo line must not be rendered: ${hidden}`);

const emptyHtml = renderToStaticMarkup(<TopPicks recommendations={[]} specials={null} />);
assert.ok(emptyHtml.includes("Пока нет трёх линий"), "an empty state must not invent recommendations");
assert.equal((emptyHtml.match(/data-top-pick=/g) ?? []).length, 0);

console.log("top picks regressions: ok");
