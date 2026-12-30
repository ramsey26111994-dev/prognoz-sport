import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { DataProvider } from "../src/components/data";
import { Feed } from "../src/components/Feed";
import { MatchRow } from "../src/components/MatchRow";
import { sortLiveEventsBySport } from "../src/lib/eventTiming";
import type { Cat, Ev, Snapshot } from "../src/lib/types";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const MINUTE = 60_000;

function event(key: string, cat: Cat, league: string, delayed = false): Ev {
  return {
    key,
    kind: "sport",
    cat,
    sport: cat,
    league,
    country: "Test",
    leagueKey: `${cat}:${key}`,
    prio: 50,
    home: `Home ${key}`,
    away: `Away ${key}`,
    homeAbbr: "H",
    awayAbbr: "A",
    homeLogo: null,
    awayLogo: null,
    ts: NOW - (delayed ? 60 : 10) * MINUTE,
    state: delayed ? "pre" : "in",
    status: delayed ? "Not started" : "1st half",
    hs: delayed ? null : 1,
    as: delayed ? null : 0,
    source: "test",
    pred: null,
  } as Ev;
}

const events = [
  event("tennis-live", "tennis", "Tennis live"),
  event("football-live", "football", "Football live"),
  event("tennis-delayed", "tennis", "Tennis delayed", true),
  event("hockey-live", "hockey", "Hockey live"),
  event("volleyball-live", "volleyball", "Volleyball live"),
  event("basketball-live", "basketball", "Basketball live"),
  event("hockey-delayed", "hockey", "Hockey delayed", true),
];

const sorted = sortLiveEventsBySport(events);
assert.deepEqual(
  sorted.map((item) => item.cat),
  ["hockey", "hockey", "basketball", "football", "volleyball", "tennis", "tennis"],
  "Live order must be hockey, basketball, football, volleyball, tennis",
);
assert.equal(events[0].cat, "tennis", "sorting must not mutate the source feed");

const emptyDay = () => ({ all: 0 });
const snapshot = {
  now: NOW,
  events,
  partial: false,
  quota: { expandedWindow: false },
  counts: {
    sport: {
      today: emptyDay(),
      tomorrow: emptyDay(),
      live: { all: 5, hockey: 1, basketball: 1, football: 1, volleyball: 1, tennis: 1 },
      past: emptyDay(),
      delayed: { all: 2 },
    },
    esport: { today: emptyDay(), tomorrow: emptyDay(), live: emptyDay(), past: emptyDay(), delayed: emptyDay() },
  },
  express: [],
  stats: { esports: { n: 0, retroN: 0, avgOdds: null }, config: { noLineMinP: 0.65 } },
  syncedAt: NOW,
  esportsAt: NOW,
  sensational: null,
} as unknown as Snapshot;

const html = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <Feed kind="sport" initialDay="live" />
  </DataProvider>,
);

const expectedLeagues = ["Hockey live", "Hockey delayed", "Basketball live", "Football live", "Volleyball live", "Tennis live", "Tennis delayed"];
const positions = expectedLeagues.map((league) => html.indexOf(league));
assert.ok(positions.every((position) => position >= 0), "every live and delayed card must be rendered");
assert.ok(
  positions.every((position, index) => index === 0 || positions[index - 1] < position),
  `live groups must retain sport order, got ${positions.join(",")}`,
);
assert.equal(
  (html.match(/data-live-indicator/g) ?? []).length,
  events.length + 1,
  "the Live tab and every unfinished event row must have a Live indicator",
);
assert.ok(html.includes("blink h-1.5 w-1.5 shrink-0 rounded-full bg-bad"), "the indicator must be red and blinking");
assert.ok(html.includes('class="search-frost mb-3"'), "the hint banner must use the same frost treatment as search");
assert.ok(html.includes('class="text-sky">Нажмите на матч'), "the hint heading must use the search blue accent");
assert.ok(html.includes("bg-panel2/95"), "the hint banner must be darker");
assert.ok(html.includes("px-3.5 py-2"), "the hint banner must have reduced vertical padding");
assert.ok(html.includes("bg-panel2/70 px-3 py-2"), "the hint legend must also be shorter");
assert.ok(!html.includes("rounded-full bg-sky text-[13px]"), "the round blue info icon must be removed");
assert.ok(!html.includes("text-emerald-100/90"), "the hint banner must not keep the old green text treatment");

const postRow = renderToStaticMarkup(
  <DataProvider initial={snapshot}>
    <MatchRow ev={{ ...events[0], state: "post", status: "Finished" }} live />
  </DataProvider>,
);
assert.ok(!postRow.includes("data-live-indicator"), "a finished event must not keep the Live indicator");

console.log("live feed regressions: ok");
