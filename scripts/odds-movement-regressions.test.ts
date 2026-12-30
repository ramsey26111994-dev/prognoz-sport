import assert from "node:assert/strict";
import { getFavoriteWinMovement, getOddsComparison, getOddsMovement, type OddsMovementPick } from "../src/lib/oddsMovement";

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
assert.equal(rising.direction, "up");
assert.equal(rising.directionLabel, "кф вырос · П1");
assert.deepEqual(rising.points.map((point) => point.label), ["открытие", "первый прогноз", "сейчас"]);

const falling = getOddsMovement(pick({ odds: 1.3, openOdds: null }), "Брига", "Северсталь");
assert.ok(falling);
assert.equal(falling.direction, "down");
assert.equal(falling.directionLabel, "кф снизился · П1");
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
assert.equal(away.direction, "up");

const withoutFirst = getOddsMovement(pick({ firstOdds: null, openOdds: 1.4, odds: 1.3 }), "Брига", "Северсталь");
assert.ok(withoutFirst);
assert.equal(withoutFirst.start, 1.4);
assert.deepEqual(withoutFirst.points.map((point) => point.label), ["открытие", "сейчас"]);

assert.equal(getOddsMovement(pick({ label: "П1 · Брига" }), "Брига", "Северсталь")?.outcome, "П1 · Брига");
assert.equal(getOddsMovement(pick({ label: "", sel: "1X" }), "Брига", "Северсталь")?.outcome, "1X · Брига не проиграет");
assert.equal(getOddsMovement(pick({ odds: null }), "Брига", "Северсталь"), null);
assert.equal(getOddsMovement(pick({ firstOdds: null, openOdds: null }), "Брига", "Северсталь"), null);

assert.equal(rising.delta, 0.15);
assert.equal(falling.delta, -0.1);

// Главный прогноз может быть форой: график всё равно показывает только чистую
// победу фаворита и котировки этой победы, а не кф форы.
const favorite = getFavoriteWinMovement({
  pick: {
    market: "hcp",
    sel: "1",
    label: "Фора Home (+1.5)",
    odds: 1.21,
    openOdds: 1.19,
    firstOdds: 1.21,
    book: "1xBet",
  },
  home: "Home",
  away: "Away",
  odds: {
    books: [{ book: "Fonbet", prio: 1, h: 1.8, d: 4, a: 3.5, openH: 2, openD: 4.2, openA: 3.8 }],
    ot: [],
  },
  probabilities: { h: 0.55, d: null, a: 0.45 },
  line: { h: 1.8, d: 4, a: 3.5, book: "Fonbet" },
});
assert.ok(favorite);
assert.equal(favorite.outcome, "П1 · Home");
assert.equal(favorite.start, 2);
assert.equal(favorite.current, 1.8);
assert.equal(favorite.delta, -0.2);
assert.equal(favorite.direction, "down");
assert.equal(favorite.book, "Fonbet");
assert.equal(favorite.probability, 0.55);
assert.deepEqual(favorite.points.map((point) => point.label), ["открытие", "сейчас"]);

// Если главный прогноз уже является победой, сохраняем его реальную историю.
const directFavorite = getFavoriteWinMovement({
  pick: pick({ book: "1xBet" }),
  home: "Home",
  away: "Away",
  probabilities: { h: 0.6, d: 0.1, a: 0.3 },
});
assert.ok(directFavorite);
assert.equal(directFavorite.outcome, "П1 · Home");
assert.equal(directFavorite.start, 1.35);
assert.equal(directFavorite.current, 1.5);
assert.equal(directFavorite.probability, 0.6);

const awayFavorite = getFavoriteWinMovement({
  pick: { market: "total", sel: "over", label: "ТБ 2.5", odds: 1.8, openOdds: 1.7, firstOdds: 1.75 },
  home: "Home",
  away: "Away",
  odds: {
    books: [{ book: "Fonbet", prio: 1, h: 2, d: null, a: 1.5, openH: 2.2, openA: 1.8 }],
    ot: [],
  },
  probabilities: { h: 0.2, d: null, a: 0.8 },
});
assert.ok(awayFavorite);
assert.equal(awayFavorite.outcome, "П2 · Away");
assert.equal(awayFavorite.start, 1.8);
assert.equal(awayFavorite.current, 1.5);
assert.equal(awayFavorite.direction, "down");

const overtimeFavorite = getFavoriteWinMovement({
  pick: { market: "hcp", sel: "1", label: "Фора Home (+1.5)", odds: 1.21, openOdds: 1.19 },
  home: "Home",
  away: "Away",
  overtime: true,
  odds: {
    books: [{ book: "Fonbet", prio: 1, h: 1.8, d: 4, a: 3.5, openH: 2, openD: 4.2, openA: 3.8 }],
    ot: [{ book: "1xBet", prio: 1, h: 1.3, a: 3, openH: 1.2, openA: 3.2 }],
  },
  probabilities: { h: 0.6, d: null, a: 0.4 },
});
assert.ok(overtimeFavorite);
assert.equal(overtimeFavorite.outcome, "П1 (с ОТ) · Home");
assert.equal(overtimeFavorite.start, 1.2);
assert.equal(overtimeFavorite.current, 1.3);
assert.equal(overtimeFavorite.direction, "up");

// Без реального открытия не рисуем и не подменяем его текущим кф.
const withoutOpening = getFavoriteWinMovement({
  pick: { market: "hcp", sel: "1", label: "Фора Home (+1.5)", odds: 1.21, openOdds: 1.19 },
  home: "Home",
  away: "Away",
  odds: {
    books: [{ book: "Fonbet", prio: 1, h: 1.8, d: 4, a: 3.5, openH: null, openD: 4.2, openA: 3.8 }],
    ot: [],
  },
  probabilities: { h: 0.55, d: null, a: 0.45 },
});
assert.equal(withoutOpening, null);

// Новый блок карточки показывает оба исхода из одной строки конторы.
const comparison = getOddsComparison({
  odds: {
    books: [{ book: "Fonbet", prio: 1, h: 2.15, d: null, a: 2.85, openH: 2.1, openA: 2.9 }],
    ot: [],
  },
  line: { h: 2.15, d: null, a: 2.85, book: "Fonbet" },
});
assert.ok(comparison);
assert.equal(comparison.book, "Fonbet");
assert.equal(comparison.overtime, false);
assert.equal(comparison.home.direction, "up");
assert.equal(comparison.away.direction, "down");
assert.equal(comparison.home.delta, 0.05);
assert.equal(comparison.home.deltaPercent, 0.0238);
assert.equal(comparison.away.delta, -0.05);
assert.equal(comparison.away.deltaPercent, -0.0172);

// Если открытия нет, текущий кф остаётся видимым, но стрелку не выдумываем.
const comparisonWithoutOpening = getOddsComparison({
  odds: { books: [{ book: "Fonbet", prio: 1, h: 2.15, d: null, a: 2.85, openH: null, openA: null }], ot: [] },
});
assert.ok(comparisonWithoutOpening);
assert.equal(comparisonWithoutOpening.home.current, 2.15);
assert.equal(comparisonWithoutOpening.home.start, null);
assert.equal(comparisonWithoutOpening.home.delta, null);
assert.equal(comparisonWithoutOpening.away.start, null);

// ОТ — запасной вариант только при отсутствии регулярной 1X2-линии.
const overtimeComparison = getOddsComparison({
  odds: {
    books: [],
    ot: [{ book: "Winline", prio: 1, h: 1.7, a: 2.15, openH: 1.67, openA: 2.19 }],
  },
});
assert.ok(overtimeComparison);
assert.equal(overtimeComparison.overtime, true);
assert.equal(overtimeComparison.home.direction, "up");
assert.equal(overtimeComparison.away.direction, "down");

console.log("odds movement regressions: ok");
