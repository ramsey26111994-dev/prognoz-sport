import assert from "node:assert/strict";
import { findPlayerValue, formatEurValue, transliterateRuToEn, formatSquadTotal, teamSquadValueLabel, type TmValuesAsset } from "../src/lib/playerValues";

// Russian surnames from lineup sources transliterate to Transfermarkt spellings.
assert.equal(transliterateRuToEn("Лено"), "leno");
assert.equal(transliterateRuToEn("Гарсия"), "garsia"); // EN "Garcia" (with c) is caught by the squad fuzzy match
assert.equal(transliterateRuToEn("Ндойе"), "ndoye");
assert.equal(transliterateRuToEn("Шер"), "sher");
assert.equal(transliterateRuToEn("Бёрн"), "bern");

// Compact EUR formatting used on the board.
assert.equal(formatEurValue(8_000_000), "€8m");
assert.equal(formatEurValue(12_500_000), "€12,5m");
assert.equal(formatEurValue(750_000), "€750k");
assert.equal(formatEurValue(0), null);
assert.equal(formatEurValue(null), null);

const asset: TmValuesAsset = {
  generatedAt: "2026-12-01T00:00:00.000Z",
  source: "test",
  clubs: {
    fulham: [
      { n: "Bernd Leno", last: "Leno", v: 8_000_000 },
      { n: "Calvin Bassey", last: "Bassey", v: 25_000_000 },
      { n: "Rodrigo Muniz", last: "Muniz", v: 20_000_000 },
      { n: "Andreas Pereira", last: "Pereira", v: 18_000_000 },
    ],
    "newcastle united": [{ n: "Fabian Schar", last: "Schar", v: 9_000_000 }],
    liverpool: [{ n: "Florian Wirtz", last: "Wirtz", v: 100_000_000 }],
    chelsea: [
      { n: "Moises Caicedo", last: "Caicedo", v: 100_000_000 },
      { n: "Morgan Rogers", last: "Rogers", v: 70_000_000 },
      { n: "Danny Welbeck", last: "Welbeck", v: 5_000_000 },
    ],
    "ipswitch town": [{ n: "Christian Walton", last: "Walton", v: 3_000_000 }],
    rangers: [{ n: "James Tavernier", last: "Tavernier", v: 8_000_000 }],
    dundee: [{ n: "Simon Murray", last: "Murray", v: 1_000_000 }],
    "dundee united": [{ n: "Sam Dalby", last: "Dalby", v: 2_000_000 }],
  },
};

// Club resolved by Russian name, player by transliterated surname.
assert.equal(findPlayerValue("Фулхэм", "Лено", asset), 8_000_000);
assert.equal(findPlayerValue("Fulham", "Бернд Лено", asset), 8_000_000, "full Russian name must match by surname");
// Fuzzy squad match: RU «Басси» vs EN Bassey (common transliteration drift).
assert.equal(findPlayerValue("Фулхэм", "Басси", asset), 25_000_000);
// English club + English surname straight through.
assert.equal(findPlayerValue("Newcastle United", "Schar", asset), 9_000_000);
assert.equal(findPlayerValue("Ньюкасл", "Шер", asset), 9_000_000, "German Schar from Russian «Шер» must match via the sch variant");
assert.equal(findPlayerValue("Ньюкасл Юнайтед", "Шер", asset), 9_000_000, "full RU club name «Ньюкасл Юнайтед» must resolve (dropped-token variant)");
assert.equal(teamSquadValueLabel("Ньюкасл Юнайтед", asset), "€9m", "squad total must resolve by the full club name too");
assert.equal(findPlayerValue("Рейнджерс", "Тавернье", asset), 8_000_000, "«Рейнджерс» must resolve to rangers via the phonetic skeleton fallback");
assert.equal(teamSquadValueLabel("Данди", asset), "€1m", "«Данди» must resolve to dundee via the phonetic skeleton fallback");
assert.equal(teamSquadValueLabel("Данди Юнайтед", asset), "€2m", "full «Данди Юнайтед» must not collapse into plain «Данди»");
assert.equal(findPlayerValue("Ливерпуль", "Вирц", asset), 100_000_000, "German Wirtz from Russian «Вирц» must match via the w variant");
assert.equal(findPlayerValue("Челси", "Кайседо", asset), 100_000_000, "«Кайседо» must match Caicedo via k->c / y->i variants");
assert.equal(findPlayerValue("Челси", "Роджерс", asset), 70_000_000, "«Роджерс» must match Rogers via dzh->g variant");
assert.equal(findPlayerValue("Челси", "Уэлбек", asset), 5_000_000, "«Уэлбек» must match Welbeck via u->w variant");
assert.equal(findPlayerValue("Ипсвич Таун", "Уолтон", asset), 3_000_000, "non-registry club must resolve by edit-distance club fallback");
// No confident match -> no guessed price.
assert.equal(findPlayerValue("Фулхэм", "Зидане", asset), null);
assert.equal(findPlayerValue("Фулхэм", "М.", asset), null, "a lone initial must never match");
// Unknown club with city-only ambiguity stays empty.
assert.equal(findPlayerValue("Лос-Анджелес", "Джеймс", asset), null);

// Суммарная стоимость состава для шапки матча: только цифры и знак евро.
assert.equal(formatSquadTotal(311_300_000), "€311,3m");
assert.equal(formatSquadTotal(1_250_000_000), "€1,3 млрд");
assert.equal(formatSquadTotal(0), null);
assert.equal(teamSquadValueLabel("Фулхэм", asset), "€71m", "8+25+20+18 млн по синтетическому составу");
assert.equal(teamSquadValueLabel("Ипсвич Таун", asset), "€3m");
assert.equal(teamSquadValueLabel("Реал Мадрид", asset), null, "клуба нет в снимке — цены нет");

console.log("player values regressions: ok");
