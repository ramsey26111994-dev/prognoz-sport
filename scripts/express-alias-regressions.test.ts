import assert from "node:assert/strict";
import { buildExpresses } from "../src/lib/express";
import type { ExpressEvent } from "../src/lib/express";
import type { EvFull, Express, ExpressLeg, Pick, PickStatus } from "../src/lib/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-27T12:00:00Z");
const day = Math.floor((NOW + 3 * HOUR) / DAY);
const dayEnd = (day + 1) * DAY - 3 * HOUR;

const pick = (sel = "1"): Pick => ({
  market: "ml",
  sel,
  label: `Pick ${sel}`,
  line: null,
  unit: null,
  p: 0.9,
  pStat: 0.9,
  noVigP: 0.8,
  odds: 2,
  openOdds: null,
  firstOdds: null,
  book: "test",
  fair: 1.11,
  edge: 0.1,
  ev: 0.1,
  published: true,
  lowConf: false,
  score: null,
  factors: [],
  why: "",
  pMarket: null,
});

const event = (key: string): EvFull => ({
  key,
  kind: "sport",
  cat: "football",
  sport: "Football",
  league: "Test League",
  country: "Test",
  leagueKey: "test",
  prio: 50,
  home: `Home ${key}`,
  away: `Away ${key}`,
  homeAbbr: "H",
  awayAbbr: "A",
  homeLogo: null,
  awayLogo: null,
  ts: NOW + 2 * HOUR,
  state: "pre",
  status: "",
  hs: null,
  as: null,
  source: "test",
});

const item = (key: string, sel = "1"): ExpressEvent => ({ ev: event(key), pick: pick(sel), status: "pending" });
const canonicalKey = (key: string): string => (key === "alias" ? "canonical" : key);
const options = { includeAllMarkets: true, minOdds: 1.2, canonicalKey } as const;

// Two source keys for one canonical event cannot become two legs together.
const generated = buildExpresses(
  [],
  [item("canonical"), item("alias", "2"), item("other-1"), item("other-2"), item("other-3")],
  NOW,
  day,
  dayEnd,
  [],
  0.82,
  options,
);
assert.ok(generated.length > 0);
for (const express of generated) {
  const keys = express.legs.map((leg) => canonicalKey(leg.key));
  assert.equal(new Set(keys).size, keys.length, "canonical legs are unique inside an express");
}

const leg = (key: string, status: PickStatus = "pending"): ExpressLeg => ({
  key,
  cat: "football",
  home: `Home ${key}`,
  away: `Away ${key}`,
  homeLogo: null,
  awayLogo: null,
  league: "Test League",
  ts: NOW + 2 * HOUR,
  market: "ml",
  sel: "1",
  line: null,
  unit: null,
  label: key,
  p: 0.9,
  odds: 2,
  real: true,
  status,
});
const existing: Express = {
  id: `${day}-1`,
  day,
  createdAt: NOW,
  legs: [leg("alias"), leg("old-1"), leg("old-2")],
  p: 0.7,
  odds: 8,
  status: "pending",
  settledAt: null,
};
const protectedFromAlias = buildExpresses(
  [existing],
  [item("canonical"), item("other-1"), item("other-2"), item("other-3"), item("other-4")],
  NOW,
  day,
  dayEnd,
  [],
  0.82,
  options,
);
assert.ok(protectedFromAlias.length > 0);
for (const express of protectedFromAlias) {
  assert.ok(express.legs.every((item) => canonicalKey(item.key) !== "canonical"), "an existing alias leg protects its canonical event");
}

console.log("express alias regressions: ok");
