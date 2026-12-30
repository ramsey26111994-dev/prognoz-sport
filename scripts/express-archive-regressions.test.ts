import assert from "node:assert/strict";
import { expressStats } from "../src/lib/express";
import type { Express, PickStatus } from "../src/lib/types";
import { splitShownExpresses } from "../src/lib/expressOrder";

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

// Шапка статистики: не более пяти свежих карточек и не более одной не зашедшей —
// остальные проигравшие уходят в архив.
const mkCard = (id: string, status: PickStatus): Express =>
  ({ id, day: 1, createdAt: 0, legs: [], p: 0.5, odds: 2, status, settledAt: 0 }) as unknown as Express;
const ids = (list: Express[]) => list.map((x) => x.id);

const mixedSplit = splitShownExpresses([
  mkCard("l1", "lost"), mkCard("l2", "lost"),
  mkCard("w3", "won"), mkCard("w4", "won"), mkCard("w5", "won"), mkCard("w6", "won"), mkCard("w7", "won"),
]);
assert.deepEqual(ids(mixedSplit.shown), ["l1", "w3", "w4", "w5", "w6"], "only the freshest failure stays on top");
assert.deepEqual(ids(mixedSplit.archived), ["l2", "w7"]);

const allWonSplit = splitShownExpresses(Array.from({ length: 6 }, (_, i) => mkCard(`w${i}`, "won")));
assert.equal(allWonSplit.shown.length, 5);
assert.deepEqual(ids(allWonSplit.archived), ["w5"]);

const allLostSplit = splitShownExpresses([mkCard("l1", "lost"), mkCard("l2", "lost"), mkCard("l3", "lost")]);
assert.deepEqual(ids(allLostSplit.shown), ["l1"], "a single failed express is shown");
assert.deepEqual(ids(allLostSplit.archived), ["l2", "l3"]);

assert.deepEqual(splitShownExpresses([]), { shown: [], archived: [] });

const voidSplit = splitShownExpresses([
  mkCard("v1", "void"), mkCard("l1", "lost"), mkCard("l2", "lost"),
  mkCard("w4", "won"), mkCard("w5", "won"), mkCard("w6", "won"),
]);
assert.deepEqual(ids(voidSplit.shown), ["v1", "l1", "w4", "w5", "w6"], "void fills a slot but is not a failure");
assert.deepEqual(ids(voidSplit.archived), ["l2"]);

const lostBeyondCap = splitShownExpresses([
  ...Array.from({ length: 5 }, (_, i) => mkCard(`w${i}`, "won")), mkCard("l6", "lost"),
]);
assert.deepEqual(ids(lostBeyondCap.shown), ["w0", "w1", "w2", "w3", "w4"]);
assert.deepEqual(ids(lostBeyondCap.archived), ["l6"], "a failure beyond the five freshest belongs to the archive");

console.log("express archive regressions: ok");
