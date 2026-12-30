import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { DataProvider } from "../src/components/data";
import { StatsPage } from "../src/components/StatsPage";
import type { Express, Snapshot } from "../src/lib/types";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const HOUR = 3_600_000;

function card(index: number): Express {
  return {
    id: `card-${index}`,
    day: 1,
    createdAt: NOW - index * HOUR,
    legs: [{
      key: `event-${index}`,
      cat: "football",
      home: `Home ${index}`,
      away: `Away ${index}`,
      homeLogo: null,
      awayLogo: null,
      league: "Test league",
      ts: NOW - index * HOUR,
      market: "ml",
      sel: "1",
      line: null,
      unit: null,
      label: `Express ${index + 1}`,
      p: 0.9,
      odds: 2,
      real: true,
      status: "won",
      score: "1:0",
    }],
    p: 0.9,
    odds: 2,
    status: "won",
    settledAt: NOW - index * HOUR,
  };
}

function superCard(index: number): Express {
  const base = card(index);
  const kind = index % 2 ? "super-confident" : "super-luck";
  return {
    ...base,
    id: `super-${index}`,
    kind,
    legs: Array.from({ length: 5 }, (_, leg) => ({
      ...base.legs[0],
      key: `super-event-${index}-${leg}`,
      label: `Новогодний ${index + 1}`,
      odds: kind === "super-confident" ? 1.5 : 2,
    })),
    p: 0.5,
    odds: kind === "super-confident" ? 7.59 : 32,
  };
}

const openCard = card(8);
openCard.status = "pending";
openCard.settledAt = null;
openCard.legs[0].status = "pending";
openCard.legs[0].score = undefined;

const dayResult = { delta: 0, won: 0, lost: 0, pending: 0 };
const snapshot = {
  now: NOW,
  events: [],
  express: [openCard],
  partial: false,
  quota: { expandedWindow: false },
  stats: {
    at: NOW,
    total: 0,
    won: 0,
    lost: 0,
    pending: 0,
    bank: {
      start: 1_000_000,
      stake: 5_000,
      now: 1_000_000,
      byOdds: 0,
      curve: [],
      last: [],
      today: dayResult,
      yesterday: dayResult,
    },
    config: {
      modelVersion: "test",
      formGames: 10,
      pMin: 0.65,
      oddsMin: 1.2,
      oddsMax: 10,
      h2hWeight: 0.1,
      injuryStep: 0.05,
      pStrong: 0.75,
      edgeMin: 0.02,
      evMin: 0.02,
      edgeStrong: 0.03,
      evStrong: 0.03,
      thrBase: 70,
    },
    model: { statWeight: 0.5, platt: {}, learned: undefined },
    retro: { n: 0, won: 0, byOdds: 0, bySport: [] },
    metrics: { brier: null, logLoss: null, avgClv: null, clvToday: null, avgEdge: null, avgEv: null },
    restStats: { weightPp: 0, buckets: [], notable: [] },
    express: {
      n: 8,
      won: 8,
      lost: 0,
      pending: 0,
      expected: 0.9,
      legs: { n: 0, won: 0 },
      last: Array.from({ length: 8 }, (_, index) => card(index)),
      factors: [],
    },
    chartRetro: false,
    chart: [],
    impact: [],
    adjustments: [],
    bySport: [],
    byMarket: [],
    oddsBuckets: [],
    calibration: [],
    misses: [],
    lessons: [],
  },
} as unknown as Snapshot;

const superCards = Array.from({ length: 7 }, (_, index) => superCard(index));
snapshot.superExpress = superCards;
snapshot.stats.superExpressStats = {
  n: 7,
  won: 7,
  lost: 0,
  pending: 0,
  expected: 0.5,
  legs: { n: 35, won: 35 },
  last: superCards,
  factors: [],
};

const html = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <StatsPage />
  </DataProvider>,
);

assert.ok(html.includes(">Сегодня<"), "the today bank tile must be rendered");
assert.ok(html.includes(">Вчера<"), "the yesterday bank tile must be rendered");
assert.ok(html.includes("за сегодня"), "the model block must be scoped to today");
assert.ok(html.includes("Архив экспрессов"), "the archive section must be rendered");
assert.ok(html.includes("Открытые экспрессы"), "published pending cards must also be visible");
for (let index = 1; index <= 9; index++) assert.ok(html.includes(`Express ${index}`), `Express ${index} must be published`);
const latestPositions = [1, 2, 3, 4, 5].map((index) => html.indexOf(`Express ${index}`));
assert.ok(latestPositions.every((position, index) => index === 0 || latestPositions[index - 1] < position), "the five latest cards must be first");
const archivePosition = html.indexOf("Архив экспрессов");
assert.ok(archivePosition > latestPositions[4], "the archive must be below the latest five");
const archivedPositions = [6, 7, 8].map((index) => html.indexOf(`Express ${index}`));
assert.ok(archivedPositions.every((position) => position > archivePosition), "all remaining cards must be inside the archive");
assert.ok(!html.includes("Показать ещё"), "the archive must not be hidden behind the old show-more button");

assert.ok(html.includes("Супер экспрессы: статистика и архив"), "super express stats must have their own section");
const superLatestPositions = [1, 2, 3, 4, 5].map((index) => html.indexOf(`Новогодний ${index}`));
assert.ok(superLatestPositions.every((position) => position >= 0), "the latest five super cards must be published");
assert.ok(superLatestPositions.every((position, index) => index === 0 || superLatestPositions[index - 1] < position));
const superArchivePosition = html.indexOf("Архив супер-экспрессов");
assert.ok(superArchivePosition > superLatestPositions[4], "the super archive must be below the latest five");
for (const index of [6, 7]) assert.ok(html.indexOf(`Новогодний ${index}`) > superArchivePosition, `old super card ${index} must remain in the archive`);

// Не зашедшие экспрессы: сверху показываем последние два разобранных, остальные — в архив.
const snapshot2 = structuredClone(snapshot) as unknown as Snapshot;
const lostDailyCard = (index: number): Express => {
  const c = card(100 + index);
  c.id = `lost-daily-${index}`;
  c.status = "lost";
  c.legs[0].status = "lost";
  c.legs[0].label = `LostExpress ${index + 1}`;
  c.legs[0].score = "0:2";
  return c;
};
const lostSuperCard = (index: number): Express => {
  const c = superCard(100 + index);
  c.id = `lost-super-${index}`;
  c.status = "lost";
  c.legs = c.legs.map((l) => ({ ...l, status: "lost" as const, label: `LostSuper ${index + 1}` }));
  return c;
};
snapshot2.stats.express.last = [lostDailyCard(0), lostDailyCard(1), lostDailyCard(2), card(0), card(1), card(2), card(3), card(4)];
snapshot2.stats.express.n = 8;
snapshot2.stats.express.won = 5;
snapshot2.stats.express.lost = 3;
snapshot2.stats.superExpressStats!.last = [lostSuperCard(0), lostSuperCard(1), lostSuperCard(2), superCard(0), superCard(1), superCard(2), superCard(3)];
snapshot2.stats.superExpressStats!.n = 7;
snapshot2.stats.superExpressStats!.won = 4;
snapshot2.stats.superExpressStats!.lost = 3;

// Мёртвые pending-карточки: нога уже проиграла, статус ещё pending — сразу в архив.
const deadDaily = card(200);
deadDaily.id = "dead-daily";
deadDaily.status = "pending";
deadDaily.settledAt = null;
deadDaily.legs[0].status = "lost";
deadDaily.legs[0].label = "DeadDaily 1";
deadDaily.legs[0].score = "0:2";
snapshot2.express = [...(snapshot2.express ?? []), deadDaily];
const deadSuper: Express = {
  ...superCard(300),
  id: "dead-super",
  status: "pending",
  settledAt: null,
  legs: [{ ...superCard(300).legs[0], key: "dead-super-leg", label: "DeadSuper 1", status: "lost", score: "0:2" }],
};
snapshot2.superExpress = [...(snapshot2.superExpress ?? []), deadSuper];

const html2 = renderToStaticMarkup(
  <DataProvider initial={snapshot2}>
    <StatsPage />
  </DataProvider>,
);
const dailyBlockPos = html2.indexOf("Последние 5 экспрессов и разбор");
const superBlockPos = html2.indexOf("Новогодний блок");
const dailyArchivePos = html2.indexOf("Архив экспрессов");
assert.ok(dailyBlockPos >= 0 && superBlockPos > dailyBlockPos && dailyArchivePos > superBlockPos, "stats layout order");
assert.ok(html2.indexOf("LostExpress 1") > dailyBlockPos && html2.indexOf("LostExpress 1") < dailyArchivePos, "the freshest failed daily express stays on top");
assert.ok(html2.indexOf("LostExpress 2") > dailyBlockPos && html2.indexOf("LostExpress 2") < dailyArchivePos, "the second freshest analyzed failure also stays on top");
assert.ok(html2.indexOf("LostExpress 3") > dailyArchivePos, "older failed daily expresses go to the archive");
assert.equal(html2.slice(dailyBlockPos, superBlockPos).split("✗ не зашёл").length - 1, 2, "exactly the last two analyzed daily failures are shown on top");
assert.ok(html2.indexOf("DeadDaily 1") > dailyArchivePos, "a dead pending daily express goes straight to the archive");
assert.ok(html2.indexOf("DeadDaily 1") < html2.indexOf("Открытые экспрессы"), "dead daily cards must not sit in the open section");

const superArchivePos = html2.indexOf("Архив супер-экспрессов");
assert.ok(superArchivePos > superBlockPos, "the super archive must be rendered");
assert.ok(html2.indexOf("LostSuper 1") > superBlockPos && html2.indexOf("LostSuper 1") < superArchivePos, "the freshest failed super express stays on top");
assert.ok(html2.indexOf("LostSuper 2") > superBlockPos && html2.indexOf("LostSuper 2") < superArchivePos, "the second freshest analyzed super failure also stays on top");
assert.ok(html2.indexOf("LostSuper 3") > superArchivePos, "older failed super expresses go to the archive");
assert.ok(html2.indexOf("DeadSuper 1") > superArchivePos, "a dead pending super express goes straight to the archive");
const superOpenPos = html2.indexOf("Открытые супер-экспрессы");
assert.ok(superOpenPos === -1 || html2.indexOf("DeadSuper 1") < superOpenPos, "dead super cards must not sit in the open section");

// В «Архив экспрессов» виден только один проигравший; остальные не зашедшие —
// за раскрывающейся кнопкой и в исходном HTML не рендерятся.
const snapshot3 = structuredClone(snapshot) as unknown as Snapshot;
snapshot3.stats.express.last = [
  card(0), lostDailyCard(0), lostDailyCard(1), lostDailyCard(2), lostDailyCard(3), card(1), card(2), card(3),
];
snapshot3.stats.express.n = 8;
snapshot3.stats.express.won = 4;
snapshot3.stats.express.lost = 4;
snapshot3.stats.superExpressStats!.last = [
  superCard(0), lostSuperCard(0), lostSuperCard(1), lostSuperCard(2), lostSuperCard(3), superCard(1), superCard(2),
];
snapshot3.stats.superExpressStats!.n = 7;
snapshot3.stats.superExpressStats!.won = 3;
snapshot3.stats.superExpressStats!.lost = 4;

const html3 = renderToStaticMarkup(
  <DataProvider initial={snapshot3}>
    <StatsPage />
  </DataProvider>,
);
const dailyArchivePos3 = html3.indexOf("Архив экспрессов");
assert.ok(dailyArchivePos3 > 0, "the daily archive must be rendered");
assert.ok(html3.indexOf("LostExpress 3") > dailyArchivePos3, "the freshest archived failure stays visible in the archive");
assert.ok(!html3.includes("LostExpress 4"), "older archived failures are hidden behind the expand button");
assert.ok(html3.includes("Показать не зашедшие"), "the expand button for hidden archived failures must be rendered");
assert.ok(html3.indexOf("Express 4") > dailyArchivePos3, "won archived cards stay visible");

const superArchivePos3 = html3.indexOf("Архив супер-экспрессов");
assert.ok(superArchivePos3 > 0, "the super archive must be rendered");
assert.ok(html3.indexOf("LostSuper 3") > superArchivePos3, "the freshest archived super failure stays visible");
assert.ok(!html3.includes("LostSuper 4"), "older archived super failures are hidden behind the expand button");

console.log("stats express archive: ok");
