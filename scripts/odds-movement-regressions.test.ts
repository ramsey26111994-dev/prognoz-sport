import assert from "node:assert/strict";
import { getOddsMovement, type OddsMovementPick } from "../src/lib/oddsMovement";

const pick = (extra: Partial<OddsMovementPick> = {}): OddsMovementPick => ({
  market: "ml",
  sel: "1",
  label: "П1",
  odds: 1.5,
  openOdds: 1.35,
  firstOdds: 1.4,
  ...extra,
});

const rising = getOddsMovement(pick(), "Брига", "Северсталь");
assert.ok(rising);
assert.equal(rising.outcome, "П1 · Брига");
assert.equal(rising.start, 1.35);
assert.equal(rising.startLabel, "открытие");
assert.equal(rising.direction, "against");
assert.equal(rising.directionLabel, "против П1");
assert.deepEqual(rising.points.map((point) => point.label), ["открытие", "первый прогноз", "сейчас"]);

const falling = getOddsMovement(pick({ odds: 1.3, openOdds: null }), "Брига", "Северсталь");
assert.ok(falling);
assert.equal(falling.direction, "for");
assert.equal(falling.directionLabel, "в пользу П1");
assert.equal(falling.start, 1.4);
assert.equal(falling.startLabel, "первый прогноз");
assert.equal(falling.current, 1.3);

const flat = getOddsMovement(pick({ odds: 1.4, openOdds: 1.4 }), "Брига", "Северсталь");
assert.ok(flat);
assert.equal(flat.direction, "flat");
assert.equal(flat.directionLabel, "без движения");
assert.deepEqual(flat.points.map((point) => point.label), ["открытие", "сейчас"]);

const away = getOddsMovement(pick({ sel: "2", label: "П2", odds: 2.1, firstOdds: 2, openOdds: null }), "Брига", "Северсталь");
assert.ok(away);
assert.equal(away.outcome, "П2 · Северсталь");
assert.equal(away.direction, "against");

const withoutFirst = getOddsMovement(pick({ firstOdds: null, openOdds: 1.4, odds: 1.3 }), "Брига", "Северсталь");
assert.ok(withoutFirst);
assert.equal(withoutFirst.start, 1.4);
assert.deepEqual(withoutFirst.points.map((point) => point.label), ["открытие", "сейчас"]);

assert.equal(getOddsMovement(pick({ label: "П1 · Брига" }), "Брига", "Северсталь")?.outcome, "П1 · Брига");
assert.equal(getOddsMovement(pick({ label: "", sel: "1X" }), "Брига", "Северсталь")?.outcome, "1X · Брига не проиграет");
assert.equal(getOddsMovement(pick({ odds: null }), "Брига", "Северсталь"), null);
assert.equal(getOddsMovement(pick({ firstOdds: null, openOdds: null }), "Брига", "Северсталь"), null);

console.log("odds movement regressions: ok");
