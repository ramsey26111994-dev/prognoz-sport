import assert from "node:assert/strict";
import { normalizeSearch, searchEvents } from "../src/lib/search";
import type { Ev } from "../src/lib/types";

const base: Ev = {
  key: "base",
  kind: "sport",
  cat: "hockey",
  sport: "Хоккей",
  league: "КХЛ",
  country: "Россия",
  leagueKey: "khl",
  prio: 1,
  home: "Хозяева",
  away: "Гости",
  homeAbbr: "ХОЗ",
  awayAbbr: "ГОС",
  homeLogo: null,
  awayLogo: null,
  ts: 100,
  state: "pre",
  status: "",
  hs: null,
  as: null,
  source: "test",
};

const event = (key: string, home: string, away: string, extra: Partial<Ev> = {}): Ev => ({
  ...base,
  key,
  home,
  away,
  homeAbbr: home.slice(0, 3).toUpperCase(),
  awayAbbr: away.slice(0, 3).toUpperCase(),
  ...extra,
});

const events = [
  event("sevastopol-lokomotiv", "Северсталь", "Локомотив"),
  event("ak-bars-sevastopol", "Ак Барс", "Северсталь", { ts: 200 }),
  event("torpedo-dynamo", "Торпедо", "Динамо", { league: "Другая лига", ts: 300 }),
  event("yo-lka", "Ёлка", "Тест", { ts: 400 }),
];

const keys = (query: string, source = events) => searchEvents(source, query).map((item) => item.key);

assert.deepEqual(keys("Северсталь"), ["sevastopol-lokomotiv", "ak-bars-sevastopol"]);
assert.deepEqual(keys("северсталь"), keys("СЕВЕРСТАЛЬ"));
assert.deepEqual(keys("север"), ["sevastopol-lokomotiv", "ak-bars-sevastopol"]);
assert.deepEqual(keys("Северсталь Локомотив"), ["sevastopol-lokomotiv"]);
assert.deepEqual(keys("ак барс"), ["ak-bars-sevastopol"]);
assert.deepEqual(keys("другая"), ["torpedo-dynamo"]);
assert.deepEqual(keys("елка"), ["yo-lka"]);
assert.deepEqual(keys(""), []);
assert.deepEqual(keys("Северсталь", [events[0], events[0]]), ["sevastopol-lokomotiv"]);
assert.equal(normalizeSearch("  ЁЛКА—тест "), "елка тест");

console.log("search regressions: ok");
