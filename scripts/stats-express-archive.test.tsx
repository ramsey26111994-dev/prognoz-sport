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

console.log("stats express archive: ok");
