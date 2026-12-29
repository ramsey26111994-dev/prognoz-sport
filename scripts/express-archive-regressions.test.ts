import assert from "node:assert/strict";
import { expressStats } from "../src/lib/express";
import type { Express, PickStatus } from "../src/lib/types";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const HOUR = 3_600_000;

function card(index: number, status: PickStatus): Express {
  return {
    id: `card-${index}`,
    day: 1,
    createdAt: NOW - (20 - index) * HOUR,
    legs: [],
    p: 0.7,
    odds: 2,
    status,
    settledAt: status === "pending" ? null : NOW - (20 - index) * HOUR,
  };
}

const cards = Array.from({ length: 18 }, (_, index) =>
  card(index, index === 16 ? "pending" : index === 17 ? "pending" : index === 15 ? "void" : index % 2 ? "lost" : "won"),
);
const stats = expressStats(cards, []);
assert.equal(stats.last.length, 16, "the stats payload must not truncate the archive to 12 cards");
assert.equal(stats.last.filter((item) => item.status === "pending").length, 0, "pending cards are not settled history");
assert.ok(stats.last.some((item) => item.status === "void"), "returned expresses must remain visible in the archive");
assert.deepEqual(
  stats.last.map((item) => item.id),
  cards.filter((item) => item.status !== "pending").sort((a, b) => b.settledAt! - a.settledAt!).map((item) => item.id),
  "the archive must be newest first",
);
assert.equal(stats.pending, 2);
assert.equal(stats.n, 15, "void cards must not distort won/lost accuracy counters");

console.log("express archive regressions: ok");
