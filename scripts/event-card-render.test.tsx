import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { DataProvider } from "../src/components/data";
import { EventAnalytics } from "../src/components/EventAnalytics";
import { MatchRow } from "../src/components/MatchRow";
import { OddsMovement } from "../src/components/OddsMovement";
import { SuperExpressBlock } from "../src/components/SuperExpress";
import { Logo, Photo } from "../src/components/ui";
import { FormBars } from "../src/components/charts";
import type { Detail, Ev, Express, Game, Leader, Snapshot } from "../src/lib/types";

const DAY = 86_400_000;
const base = Date.UTC(2026, 10, 20, 12);
const game = (id: string, ts: number, opp: string, gf: number, ga: number, home = true, oppLogo: string | null = null): Game => ({
  id,
  ts,
  opp,
  oppLogo,
  home,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "League",
});
const leader = (name: string, photo: string): Leader => ({
  name,
  photo,
  flag: null,
  sub: "F · №11",
  value: 3,
  text: "3 + 0",
  number: "11",
  role: "F",
});

const ev = {
  key: "fixture",
  kind: "sport",
  cat: "football",
  sport: "Футбол",
  league: "League",
  country: "Country",
  leagueKey: "football:test",
  prio: 100,
  home: "Home",
  away: "Away",
  homeAbbr: "HOM",
  awayAbbr: "AWY",
  homeLogo: "https://img.test/home.png",
  awayLogo: "https://img.test/away.png",
  ts: base,
  state: "pre",
  status: "Предстоящий",
  hs: null,
  as: null,
  source: "test",
  pred: null,
} as unknown as Ev;

const detail = {
  at: base,
  enrich: {
    at: base,
    home: [
      game("h1", base - DAY, "Opponent A", 2, 1),
      game("h1-copy", base - DAY, "Opponent A", 2, 1),
      game("h2", base - 2 * DAY, "Opponent B", 0, 2),
      game("h3", base - 3 * DAY, "Opponent C", 1, 1),
      game("h4", base - 4 * DAY, "Opponent D", 3, 0),
      game("h5", base - 5 * DAY, "Opponent E", 1, 2),
    ],
    away: [game("a1", base - DAY, "Home", 1, 0, false), game("a2", base - 2 * DAY, "Home", 0, 1, false)],
    h2h: [
      game("draw-home", base - 10 * DAY, "Away", 1, 1, true, "https://img.test/away.png"),
      game("draw-away", base - 20 * DAY, "Away", 0, 0, false, "https://img.test/away.png"),
    ],
    odds: null,
    injuries: null,
    injurySource: { name: "test", status: "ok" },
  },
  rest: null,
  recommendations: [],
  liveProb: null,
  stats: [],
  incidents: [],
  table: null,
  tennis: null,
  lineups: { home: null, away: null },
  leaders: {
    home: [
      leader("Leader One", "https://img.test/leader-1.png"),
      leader("Leader Two", "https://img.test/leader-2.png"),
      leader("Leader Three", "https://img.test/leader-3.png"),
      leader("Leader Four", "https://img.test/leader-4.png"),
    ],
    away: [leader("Away Leader", "https://img.test/away-leader.png")],
    label: "Test leaders",
    source: { name: "test", status: "ok" },
  },
  leaderChecks: [],
  losses: null,
  matrix: null,
  probs: null,
  noVigProbs: null,
  corners: null,
} as unknown as Detail;

const snapshot = {
  now: base,
  events: [],
  partial: false,
  quota: { expandedWindow: false },
  stats: { config: { modelVersion: "test" } },
} as unknown as Snapshot;

const html = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <EventAnalytics id="fixture" initial={{ ev, detail, ready: true }} />
  </DataProvider>,
);

const formCounts = [...html.matchAll(/aria-label="Форма: последние пять матчей, доступно (\d+)"/g)].map((match) => Number(match[1])).sort();
assert.deepEqual(formCounts, [2, 5], "SSR должен показать пять уникальных матчей и три явных пустых слота");
assert.equal((html.match(/aria-label="Нет данных"/g) ?? []).length, 3);
const drawDotTags = [...html.matchAll(/<span[^>]*aria-label="ничья"[^>]*>/g)].map((match) => match[0]);
assert.ok(drawDotTags.length > 0, "SSR должен содержать кружок ничьей");
assert.ok(drawDotTags.every((tag) => tag.includes("bg-gold")), "ничья в кружках формы должна быть жёлтой");
assert.ok(drawDotTags.every((tag) => !tag.includes("bg-mut2")), "ничья не должна быть серой");
const emptyDotTags = [...html.matchAll(/<span[^>]*aria-label="Нет данных"[^>]*>/g)].map((match) => match[0]);
assert.ok(emptyDotTags.every((tag) => tag.includes("bg-mut2/10") && tag.includes("border-dashed")), "отсутствие данных должно остаться серым пунктиром");
assert.ok(html.includes('aria-label="Home — Away"'), "ничья с home=true должна показывать обе стороны");
assert.ok(html.includes('aria-label="Away — Home"'), "ничья с home=false должна разворачивать стороны");
const h2hRow = (label: string) => {
  const start = html.indexOf(`aria-label="${label}"`);
  assert.ok(start >= 0, `не найдена строка H2H ${label}`);
  const end = html.indexOf("</b>", start);
  assert.ok(end > start, `не найден счёт в строке H2H ${label}`);
  return html.slice(start, end + 4);
};
const homeDraw = h2hRow("Home — Away");
const awayDraw = h2hRow("Away — Home");
assert.ok(homeDraw.indexOf("home.png") < homeDraw.indexOf("away.png"), "ничья home=true: эмблемы должны совпадать со счётом");
assert.ok(awayDraw.indexOf("away.png") < awayDraw.indexOf("home.png"), "ничья home=false: эмблемы должны быть развёрнуты");
assert.ok(homeDraw.includes(">1:1</b>"));
assert.ok(awayDraw.includes(">0:0</b>"));
for (const name of ["Leader One", "Leader Two", "Leader Three"])
  assert.ok(html.includes(name), `SSR должен показать ${name}`);
assert.ok(!html.includes("Leader Four"), "в карточке не более трёх лидеров команды");
for (const photo of ["leader-1.png", "leader-2.png", "leader-3.png"])
  assert.ok(html.includes(photo), `SSR должен сохранить фото ${photo}`);

const malformedCache = renderToStaticMarkup(
  <>
    <Photo src={42 as unknown as string} name={null as unknown as string} number="11" />
    <Logo src={{} as unknown as string} abbr={null as unknown as string} />
  </>,
);
assert.ok(malformedCache.includes("№11"), "legacy malformed photo должен показать номер");
assert.ok(!malformedCache.includes('src="42"'), "legacy malformed src не должен попадать в DOM");

const formBarsHtml = renderToStaticMarkup(
  <FormBars
    games={[game("form-draw", base - DAY, "Opponent", 1, 1)]}
    side={{ name: "Home", logo: null, abbr: "HOM" }}
    color="blue"
  />,
);
assert.ok(formBarsHtml.includes("bg-gold/20 text-gold"), "ничья в FormBars должна быть жёлтой");
assert.ok(!formBarsHtml.includes("bg-raise text-mut"), "ничья в FormBars не должна быть серой");

// Delayed pre-events are shown in a separate group, not as live matches.
const delayedRow = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <MatchRow ev={{ ...ev, cat: "tennis", state: "pre", status: "Not started" }} />
  </DataProvider>,
);
assert.ok(!delayedRow.includes("LIVE"), "delayed pre-event must not get a LIVE badge");
const liveRow = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <MatchRow ev={{ ...ev, cat: "tennis", state: "pre", status: "1st set" }} live />
  </DataProvider>,
);
assert.ok(liveRow.includes("LIVE"), "the explicit live tab still marks live rows");

// Блок топ-3 показывает ровно три линии с реальной ценой по нашему шансу.
// Линия без коэффициента (ниже минимума 1.20) не является ставкой и не берётся.
const recommendation = (index: number, p: number, odds = 1.9) => ({
  market: "total" as const,
  sel: "over" as const,
  label: `Оценка ${index}`,
  line: 2.5 + index,
  unit: null,
  p,
  pRaw: p,
  pStat: p,
  noVigP: null,
  odds,
  fair: 1 / p,
  book: odds >= 1.2 ? "TestBook" : null,
  edge: null,
  ev: null,
  safe: false,
  status: "pending" as const,
});
const recommendationsHtml = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <EventAnalytics
      id="fixture"
      initial={{
        ev,
        detail: {
          ...detail,
          recommendations: [recommendation(5, 0.5), recommendation(2, 0.8), recommendation(4, 0.6), recommendation(1, 0.9), recommendation(3, 0.7)],
        },
        ready: true,
      }}
    />
  </DataProvider>,
);
for (const index of [1, 2, 3]) assert.ok(recommendationsHtml.includes(`Оценка ${index}`), `SSR must show assessment ${index}`);
const assessmentPositions = [1, 2, 3].map((index) => recommendationsHtml.indexOf(`Оценка ${index}`));
assert.ok(assessmentPositions.every((position, index) => index === 0 || assessmentPositions[index - 1] < position), "SSR must sort assessments by descending probability");
assert.ok(!recommendationsHtml.includes("Оценка 4") && !recommendationsHtml.includes("Оценка 5"), "SSR must show only the top three assessments");
assert.ok(!recommendationsHtml.includes("Оценка 9"), "a high estimate whose coefficient is below the minimum must not be shown");
assert.equal((recommendationsHtml.match(/data-top-pick=/g) ?? []).length, 3, "the compact block must render exactly three picks");
assert.ok(recommendationsHtml.includes("1.90"), "each pick must show its bookmaker coefficient");

const renderComparison = (openH: number | null, openA: number | null = 3.8) =>
  renderToStaticMarkup(
    <OddsMovement
      pick={{
        market: "hcp",
        sel: "1",
        label: "Фора Barcelona (+1.5)",
        odds: 1.21,
        openOdds: 1.19,
        firstOdds: 1.21,
        book: "1xBet",
      }}
      home="Barcelona"
      away="Real Madrid"
      homeLogo="https://img.test/home.png"
      awayLogo="https://img.test/away.png"
      homeAbbr="BAR"
      awayAbbr="RMA"
      odds={{
        books: [{ book: "Fonbet", prio: 1, h: 1.8, d: 4, a: 3.5, openH, openD: 4.2, openA }],
        ot: [],
      }}
      probabilities={{ h: 0.62, d: 0.2, a: 0.18 }}
      line={{ h: 1.8, d: 4, a: 3.5, book: "Fonbet" }}
    />,
  );

const fallingMovementHtml = renderComparison(2);
assert.ok(fallingMovementHtml.includes("Barcelona") && fallingMovementHtml.includes("Real Madrid"), "должны быть оба участника");
assert.ok(!fallingMovementHtml.includes("Фора"), "в блоке сравнения не должно быть форы");
assert.ok(fallingMovementHtml.includes("1.80") && fallingMovementHtml.includes("3.50"), "должны быть текущие кф обоих исхода");
assert.ok(fallingMovementHtml.includes("было 2.00") && fallingMovementHtml.includes("было 3.80"), "должны быть реальные открытия");
assert.ok(fallingMovementHtml.includes("−10.0%") && fallingMovementHtml.includes("−7.9%"), "должны быть проценты падения для каждого исхода");
assert.ok(fallingMovementHtml.includes("text-bad"), "падение кф должно быть красным");
assert.ok(fallingMovementHtml.includes("home.png") && fallingMovementHtml.includes("away.png"), "должны быть эмблемы обоих клубов");
assert.ok(fallingMovementHtml.includes("bg-[#05070a]"), "блок должен иметь чёрную подложку");
assert.ok(fallingMovementHtml.includes("linear-gradient"), "должна быть тёмная сетка и объёмный фон");

const risingMovementHtml = renderComparison(1.6);
assert.ok(risingMovementHtml.includes("+12.5%"), "должен быть виден процент роста П1");
assert.ok(risingMovementHtml.includes("text-ok"), "рост кф должен быть зелёным");
assert.ok(risingMovementHtml.includes("−7.9%") && risingMovementHtml.includes("text-bad"), "падение П2 должно остаться красным");

const awayRisingHtml = renderComparison(2, 3.2);
assert.ok(awayRisingHtml.includes("+9.4%"), "должен быть виден процент роста П2");

const noOpeningHtml = renderComparison(null, null);
assert.ok(noOpeningHtml.includes("открытие недоступно"), "отсутствие открытия должно быть подписано");
assert.ok(noOpeningHtml.includes("нет открытия"), "стрелку при отсутствии открытия не выдумываем");

const tennisMovementHtml = renderToStaticMarkup(
  <OddsMovement
    pick={{ market: "ml", sel: "1", label: "П1", odds: 1.8, openOdds: 1.7, firstOdds: null, book: "Fonbet" }}
    home="Player One"
    away="Player Two"
    homeLogo="https://img.test/flag-home.png"
    awayLogo="https://img.test/flag-away.png"
    homePhoto="https://img.test/player-one.png"
    awayPhoto="https://img.test/player-two.png"
    tennis
    odds={{ books: [{ book: "Fonbet", prio: 1, h: 1.8, d: null, a: 2.1, openH: 1.7, openA: 2.2 }], ot: [] }}
  />,
);
assert.ok(tennisMovementHtml.includes("player-one.png") && tennisMovementHtml.includes("player-two.png"), "для тенниса должны быть фото обоих игроков");
assert.ok(!tennisMovementHtml.includes("flag-home.png") && !tennisMovementHtml.includes("flag-away.png"), "фото игрока имеет приоритет над флагом");

// «Супер экспресс на удачу» при входе на страницу должен быть закрыт и
// открываться только по нажатию на заголовок (aria-expanded=false, групп внутри нет).
const superExpressHtml = renderToStaticMarkup(
  <DataProvider initial={{ ...snapshot, superExpress: [] } as unknown as Snapshot}>
    <SuperExpressBlock />
  </DataProvider>,
);
assert.ok(superExpressHtml.includes("Супер экспресс на удачу"), "заголовок супер-экспресса должен рендериться");
assert.ok(superExpressHtml.includes('aria-expanded="false"'), "блок супер-экспресса должен стартовать закрытым");
assert.ok(!superExpressHtml.includes("Уверенный экспресс"), "содержимое блока не должно показываться до нажатия");

// Суммарная стоимость составов — в шапке матча под эмблемами команд.
const squadValueHtml = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <EventAnalytics
      id="fixture"
      initial={{ ev: { ...ev, homeValue: "€71m", awayValue: "€1,2 млрд" }, detail, ready: true }}
    />
  </DataProvider>,
);
assert.ok(squadValueHtml.includes("€71m"), "сумма состава хозяев должна быть в шапке матча");
assert.ok(squadValueHtml.includes("€1,2 млрд"), "сумма состава гостей должна быть в шапке матча");

// Экспресс с проигранной ногой сразу уходит с главной в архив: если все
// сегодняшние super-карточки мёртвые, блок не рендерится вовсе.
const mskDayOfBase = Math.floor((base + 3 * 3_600_000) / DAY);
const superCard = (id: string, kind: Express["kind"], legStatus: string): Express =>
  ({
    id,
    kind,
    day: mskDayOfBase,
    createdAt: base,
    status: "pending",
    settledAt: null,
    p: 0.3,
    odds: 4,
    legs: [
      { key: `${id}-leg`, cat: "football", home: "Home", away: "Away", homeLogo: null, awayLogo: null, league: "League", ts: base + 3_600_000, market: "ml", sel: "2", line: null, label: "П2", p: 0.7, odds: 1.5, real: true, status: legStatus },
    ],
  }) as unknown as Express;
const deadLuckHtml = renderToStaticMarkup(
  <DataProvider initial={{ ...snapshot, superExpress: [superCard("dead-luck", "super-luck", "lost")] } as unknown as Snapshot}>
    <SuperExpressBlock />
  </DataProvider>,
);
assert.ok(!deadLuckHtml.includes("Супер экспресс на удачу"), "dead luck express must leave the homepage immediately");
const mixedSuperHtml = renderToStaticMarkup(
  <DataProvider
    initial={
      {
        ...snapshot,
        superExpress: [superCard("dead-luck", "super-luck", "lost"), superCard("live-conf", "super-confident", "won")],
      } as unknown as Snapshot
    }
  >
    <SuperExpressBlock />
  </DataProvider>,
);
assert.ok(mixedSuperHtml.includes("Супер экспресс на удачу"), "alive confident express keeps the block on the homepage");
assert.ok(/text-gold">1</.test(mixedSuperHtml), "header counter must count only alive slips");

console.log("event-card SSR regressions: ok");
