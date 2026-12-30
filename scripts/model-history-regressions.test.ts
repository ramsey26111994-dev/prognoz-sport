import assert from "node:assert/strict";
import { computeRest, freshLearned, predict, freshModel, statModel } from "../src/lib/model";
import type { Enrich, EvFull, Game, Odds } from "../src/lib/types";
import { expandExpressEvents } from "../src/lib/express";

const DAY = 86_400_000;
const base = Date.UTC(2026, 11, 20, 12);
const game = (id: string, ts: number, opp: string, gf: number, ga: number, home = true): Game => ({
  id,
  ts,
  opp,
  oppLogo: null,
  home,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "Test",
});

const homeUnique = [
  game("h-new", base - DAY, "A", 2, 1),
  game("h-mid", base - 2 * DAY, "B", 0, 0),
  game("h-old", base - 4 * DAY, "C", 1, 0),
];
const awayUnique = [game("a-new", base - 3 * DAY, "H", 1, 0, false), game("a-old", base - 6 * DAY, "H", 0, 1, false)];
const h2hUnique = [
  game("x-new", base - DAY, "Away", 2, 1),
  game("x-mid", base - 2 * DAY, "Away", 0, 0, false),
  game("x-old", base - 3 * DAY, "Away", 1, 2),
];
const copy = (source: Game, id: string): Game => ({ ...source, id });
const homeMessy = [homeUnique[2], homeUnique[0], copy(homeUnique[0], "h-copy"), homeUnique[1], copy(homeUnique[1], "h-copy-2")];
const awayMessy = [awayUnique[1], awayUnique[0], copy(awayUnique[0], "a-copy")];
const h2hMessy = [h2hUnique[2], h2hUnique[0], copy(h2hUnique[0], "x-copy"), h2hUnique[1], copy(h2hUnique[1], "x-copy-2")];

const enrich = (home: Game[], away: Game[], h2h: Game[]) =>
  ({ home, away, h2h, odds: null, injuries: null, injurySource: { name: "test", status: "ok" } }) as Enrich;

const rest = computeRest(base, homeMessy, awayMessy);
assert.equal(rest.home.lastTs, homeUnique[0].ts, "rest должен взять последний уникальный матч, а не первый в старом массиве");
assert.equal(rest.away.lastTs, awayUnique[0].ts);

const uniqueModel = statModel("football", enrich(homeUnique, awayUnique, h2hUnique), null, null, freshLearned(), base);
const messyModel = statModel("football", enrich(homeMessy, awayMessy, h2hMessy), null, null, freshLearned(), base);
assert.ok(uniqueModel && messyModel);
for (const key of ["n", "h", "d", "a", "bttsYes", "mean"] as const)
  assert.deepEqual(messyModel[key], uniqueModel[key], `duplicates/order must not change ${key}`);
assert.equal(messyModel.total(2.5), uniqueModel.total(2.5));
assert.equal(messyModel.cover(1.5), uniqueModel.cover(1.5));

// Футбольная защита: пример с last-five form 1W/2D/2L против 3W/2D
// и общим H2H 4/5/11 (победы хозяев/ничьи/победы гостей).
const guardFixture = (eventTs: number, state: EvFull["state"]) => {
  const at = (daysAgo: number) => eventTs - daysAgo * DAY;
  const guardHome = [
    game("gh-1", at(0), "Away", 0, 1, true),
    game("gh-2", at(14), "Sporting", 1, 0, true),
    game("gh-3", at(16), "Sporting", 0, 0, false),
    game("gh-4", at(20), "Away", 1, 3, false),
    game("gh-5", at(24), "Away", 0, 0, true),
  ];
  const guardAway = [
    game("ga-1", at(0), "Home", 1, 0, true),
    game("ga-2", at(14), "Saprissa", 1, 1, false),
    game("ga-3", at(17), "Saprissa", 1, 0, true),
    game("ga-4", at(20), "Home", 3, 1, true),
    game("ga-5", at(24), "Home", 0, 0, false),
  ];
  // Счёт уже нормализован к текущей домашней команде. Порядок первых пяти
  // встреч не совпадает с общим балансом: защита должна видеть весь архив.
  const scores: [number, number][] = [
    [0, 1], [1, 3], [0, 0], [2, 1], [3, 1],
    [2, 0], [1, 0], [0, 0], [1, 1], [0, 0], [1, 1],
    [0, 1], [0, 2], [1, 2], [0, 1], [0, 2], [0, 1], [1, 3], [0, 1], [0, 2],
  ];
  const guardH2h = scores.map(([gf, ga], i) => game(`gx-${i}`, at(30 + i * 20), `Opponent ${i}`, gf, ga, i % 2 === 0));
  const ev = {
    key: "football-home-1x-guard",
    cat: "football",
    kind: "sport",
    state,
    ts: eventTs,
    home: "Home",
    away: "Away",
    league: "Test",
    country: "Test",
    bo: 3,
  } as EvFull;
  const odds: Odds = {
    books: [{ book: "Betano", prio: 1, h: 2.4, d: 3.2, a: 3.1 }],
    ot: [],
    dc: [{ book: "Betano", prio: 1, hx: 1.29, xa: 1.8 }],
    btts: [],
    totals: [{ book: "Betano", prio: 1, line: 2.5, over: 2.2, under: 1.4 }],
    hcps: [],
  };
  const en: Enrich = {
    at: eventTs,
    home: guardHome,
    away: guardAway,
    h2h: guardH2h,
    odds,
    injuries: null,
    injurySource: { name: "test", status: "ok" },
  };
  return { ev, en, h2h: guardH2h };
};

const futureGuard = guardFixture(Date.now() + 3 * DAY, "pre");
const guardedPick = predict(futureGuard.ev, futureGuard.en, freshModel());
assert.ok(guardedPick, "должен остаться допустимый альтернативный прогноз");
assert.ok(!(guardedPick.market === "dc" && guardedPick.sel === "1X"), "1X хозяев не должен быть главным");
assert.ok(guardedPick.factors.some((x) => x.includes("предупреждение") && x.includes("1X")), "warning должен быть видимым фактором");
assert.ok(guardedPick.factorDetails?.some((x) => x.name === "Контроль фаворита, формы и H2H"), "warning должен объяснить сигналы");
const pastClockPick = predict(futureGuard.ev, futureGuard.en, freshModel(), futureGuard.ev.ts + 1);
assert.equal(pastClockPick?.market, "dc", "injected clock must control future-only guards");
// Без будущей защиты главный выбор следует форме и H2H гостей, а не рынку.
assert.equal(pastClockPick?.sel, "X2");
assert.ok(
  !guardedPick.recs?.some((x) => x.market === "dc" && x.sel === "1X"),
  "1X не должен попадать в рекомендации и внутреннюю сборку экспрессов",
);
assert.ok(guardedPick.recs?.length, "model recommendations must remain available");
assert.ok(
  guardedPick.recs.every((rec) => typeof rec.pRaw === "number"),
  "raw probability must be persisted with every new recommendation",
);
const expandedGuard = expandExpressEvents([{ ev: futureGuard.ev, pick: guardedPick, status: "pending" }]);
assert.ok(!expandedGuard.some((x) => x.pick.market === "dc" && x.pick.sel === "1X"));

// Тот же матч без доминирования гостей в H2H: защита не должна срабатывать.
const control = guardFixture(Date.now() + 3 * DAY, "pre");
control.en.h2h = control.h2h.map((x) => ({ ...x, gf: x.ga, ga: x.gf, r: x.gf < x.ga ? "W" : x.gf > x.ga ? "L" : "D" }));
const controlPick = predict(control.ev, control.en, freshModel());
assert.ok(controlPick, "контрольный кейс должен давать прогноз");
// Главный рынок теперь следует усиленным форме/H2H, поэтому проверяем именно
// отсутствие защиты, а не конкретный рынок.
assert.ok(!controlPick.factors.some((x) => x.includes("предупреждение")));

// Ретро-расчёт с теми же сигналами не перезаписывается новой будущей защитой.
const retro = guardFixture(Date.now() - 3 * DAY, "post");
const retroPick = predict(retro.ev, retro.en, freshModel());
assert.ok(retroPick, "ретро-расчёт должен существовать");
assert.ok(!retroPick.factors.some((x) => x.includes("предупреждение")));

// Одна игра у каждой стороны без независимого рейтинга не считается
// достаточной базой для «excellent last-five form».
const sparse = guardFixture(Date.now() + 3 * DAY, "pre");
sparse.en.home = sparse.en.home.slice(0, 1);
sparse.en.away = sparse.en.away.slice(0, 1);
const sparsePick = predict(sparse.ev, sparse.en, freshModel());
assert.ok(!sparsePick?.factors.some((x) => x.includes("предупреждение")));

// Хоккейный кейс «Маунтфилд — Спарта»: рынок ставит хозяев, но Спарта выше
// в таблице (#6 против #9, очки за игру 49/31 против 45/31), выиграла 8 из 10
// последних игр против 2 из 10 у хозяев, а общий H2H — 9–11 в её пользу.
// Форма, таблица и широкий H2H должны перевесить линию рынка.
const mntTs = Date.now() + DAY;
const mntAt = (daysAgo: number) => mntTs - daysAgo * DAY;
const mntHome = [
  [1, 2], [1, 3], [4, 2], [3, 4], [1, 2], [2, 3], [0, 2], [3, 1], [1, 2], [2, 3],
].map(([gf, ga], i) => game(`mnt-h${i}`, mntAt(2 + i * 2), "Sparta", gf, ga, i % 2 === 0));
const mntAway = [
  [4, 1], [7, 0], [4, 1], [4, 3], [4, 3], [3, 2], [5, 1], [2, 1], [1, 3], [2, 4],
].map(([gf, ga], i) => game(`mnt-a${i}`, mntAt(2 + i * 2), "Mountfield", gf, ga, i % 2 === 0));
const mntH2hScores: [number, number][] = [
  [3, 1], [4, 3], [6, 3], [2, 1], [1, 4],
  ...Array.from({ length: 5 }, () => [2, 1] as [number, number]),
  ...Array.from({ length: 10 }, () => [1, 3] as [number, number]),
];
const mntH2h = mntH2hScores.map(([gf, ga], i) => game(`mnt-x${i}`, mntAt(40 + i * 15), "Sparta", gf, ga, i % 2 === 0));
const mntEv = {
  key: "mnt-spa",
  cat: "hockey",
  kind: "sport",
  state: "pre",
  ts: mntTs,
  home: "Mountfield",
  away: "Sparta",
  league: "Extraliga",
  country: "Czechia",
  bo: null,
} as EvFull;
const mntOdds: Odds = {
  books: [{ book: "Test", prio: 1, h: 1.8, d: null, a: 2.1 }],
  ot: [],
  dc: [],
  btts: [],
  totals: [{ book: "Test", prio: 1, line: 5.5, over: 1.9, under: 1.9 }],
  hcps: [],
};
const mntEn: Enrich = {
  at: mntTs,
  home: mntHome,
  away: mntAway,
  h2h: mntH2h,
  odds: mntOdds,
  injuries: null,
  injurySource: { name: "test", status: "ok" },
  standing: {
    hPos: 9, aPos: 6, hWinPct: 15 / 31, aWinPct: 16 / 31,
    hPpg: 45 / 31, aPpg: 49 / 31, hStreak: -2, aStreak: 5,
  },
};
const mntPick = predict(mntEv, mntEn, freshModel());
assert.ok(mntPick, "хоккейный кейс должен давать прогноз");
assert.ok(
  mntPick.market === "ml" && mntPick.sel === "2",
  `главным должен быть исход Спарты (форма, таблица, H2H 11–9), получено ${mntPick.market}/${mntPick.sel}`,
);
const mntNoOdds = predict(mntEv, { ...mntEn, odds: null }, freshModel());
assert.ok(!(mntNoOdds?.market === "ml" && mntNoOdds.sel === "1"), "без рынка хозяин со слабой формой не должен быть главным исходом");

console.log("model history regressions: ok");
