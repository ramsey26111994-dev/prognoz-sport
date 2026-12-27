import assert from "node:assert/strict";
import { formWindow, h2hLogos, h2hView, mergeGameSources, normalizeGameResults, recentGames } from "../src/lib/game";
import { fillLeaderPhotos, leaderNumber, lineupPhotoCandidates, uniqueLeaders, type LeaderPhotoCandidate } from "../src/lib/leaders";
import type { Game, Leader, Lineup, Player } from "../src/lib/types";
import { externalImageUrl, proxiedImageUrl } from "../src/lib/image";

const DAY = 86_400_000;
const base = Date.UTC(2026, 10, 20, 12);
const game = (id: string, ts: number, opp: string, gf: number, ga: number, oppLogo: string | null = null): Game => ({
  id,
  ts,
  opp,
  oppLogo,
  home: true,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "Premier League",
});

// Одни и те же матчи приходят из двух источников с разными названиями клубов.
const games = [
  game("fs-1", base, "Ковентри Сити", 2, 1, ""),
  game("api-1", base, "Ковентри", 2, 1, "https://img.test/coventry.png"),
  game("fs-2", base - DAY, "Ипсвич Таун", 0, 2),
  game("api-2", base - DAY, "Ипсвич", 0, 2),
  game("fs-3", base - 2 * DAY, "Манчестер Сити", 1, 1),
  game("api-3", base - 2 * DAY, "Ман Сити", 1, 1),
  game("fs-4", base - 3 * DAY, "Лидс", 3, 0),
  game("fs-5", base - 4 * DAY, "Арсенал", 1, 2),
];
const unique = recentGames(games, 5);
assert.equal(unique.length, 5, "дубли не должны занимать места в пяти матчах");
assert.equal(formWindow(games, 5).length, 5);
assert.equal(unique.find((x) => x.id === "fs-1")?.oppLogo, "https://img.test/coventry.png");
assert.equal(recentGames([game("a", base, "A", 1, 1), game("b", base, "B", 1, 1)], 5).length, 2);

// Старый кэш мог хранить записи без id или без части полей. Пустой id не должен
// склеивать разные матчи, а отсутствующий счёт не превращается в фиктивную ничью.
const legacyWithoutIds = [
  { ...game("old-a", base, "A", 1, 0), id: undefined },
  { ...game("old-b", base - DAY, "B", 0, 1), id: undefined },
] as unknown as Game[];
assert.equal(recentGames(legacyWithoutIds, 5).length, 2);
assert.equal(new Set(recentGames(legacyWithoutIds, 5).map((x) => x.id)).size, 2);
const withBrokenScore = [
  game("valid", base, "A", 1, 0),
  { ...game("broken", base - DAY, "B", 0, 1), gf: null },
] as unknown as Game[];
assert.deepEqual(recentGames(withBrokenScore, 5).map((x) => x.id), ["valid"]);
assert.deepEqual(normalizeGameResults([null, ...withBrokenScore] as unknown as Game[]).map((x) => x.id), ["valid"]);

// Даже если источники вместе отдали 10 записей, дубли удаляются до slice.
const crowded = [
  game("a1", base, "Ковентри Сити", 2, 1),
  game("a2", base, "Ковентри", 2, 1),
  game("b1", base - DAY, "Ипсвич Таун", 0, 2),
  game("b2", base - DAY, "Ипсвич", 0, 2),
  game("c1", base - 2 * DAY, "Манчестер Сити", 1, 1),
  game("c2", base - 2 * DAY, "Ман Сити", 1, 1),
  game("old-1", base - 3 * DAY, "Лидс", 3, 0),
  game("old-2", base - 4 * DAY, "Арсенал", 1, 2),
  game("old-3", base - 5 * DAY, "Челси", 2, 2),
  game("old-4", base - 6 * DAY, "Эвертон", 0, 1),
];
const fiveAfterMerge = recentGames(crowded, 5);
assert.equal(fiveAfterMerge.length, 5);
assert.deepEqual(fiveAfterMerge.map((x) => x.id), ["a1", "b1", "c1", "old-1", "old-2"]);

// Основной источник не заменяется записью второго источника с тем же id,
// даже если у неё новый timestamp и другой счёт. Старый ключ дня/соперника
// также остаётся совместимым с кэшем.
const primaryConflict = game("shared", base, "A", 1, 0);
const extraConflict = { ...game("shared", base + 3_600_000, "A", 2, 0), id: "shared" };
assert.equal(mergeGameSources([primaryConflict], [extraConflict])[0].gf, 1);
const legacyExtra = { ...game("other-id", base + 1_800_000, "A", 2, 0) };
assert.equal(mergeGameSources([primaryConflict], [legacyExtra])[0].id, "shared");
// При настоящем дубле второй источник может добить только Missing metadata:
// эмблема появляется, но счёт, timestamp и результат primary не заменяются.
const primaryWithoutLogo = game("logo-shared", base, "A", 1, 0, null);
const extraWithLogo = { ...game("logo-extra", base + 3_600_000, "A", 1, 0, "https://img.test/a.png"), r: "L" as const };
const mergedLogo = mergeGameSources([primaryWithoutLogo], [extraWithLogo]);
assert.equal(mergedLogo[0].id, "logo-shared");
assert.equal(mergedLogo[0].gf, 1);
assert.equal(mergedLogo[0].r, "W");
assert.equal(mergedLogo[0].oppLogo, "https://img.test/a.png");
// Не переносим логотип из конфликтующего по сопернику источника.
const conflictingMetadata = mergeGameSources(
  [primaryWithoutLogo],
  [{ ...game("logo-other", base, "B", 1, 0, "https://img.test/b.png"), id: "logo-shared" }],
);
assert.equal(conflictingMetadata[0].oppLogo, null);
assert.equal(mergeGameSources(legacyWithoutIds, [], 5).length, 2);
const mergedOrder = mergeGameSources(
  [{ ...game("old", base - DAY, "A", 0, 1), r: "W" as const }],
  [game("new", base, "B", 2, 1)],
);
assert.deepEqual(mergedOrder.map((x) => x.id), ["new", "old"], "модель получает историю от новых матчей к старым");
assert.equal(mergedOrder[1].r, "L", "результат пересчитывается из счёта, а не доверяется кэшу");

// Не склеиваем разные команды только по похожему названию.
const real = game("real", base, "Real Madrid", 2, 1);
const castilla = game("castilla", base - 2 * 3_600_000, "Real Madrid Castilla", 2, 1);
assert.equal(recentGames([real, castilla], 5).length, 2);

// Даже ничья в H2H получает обе эмблемы, с учётом исторической стороны.
assert.deepEqual(h2hLogos({ home: true, oppLogo: "away-logo" }, "home-logo", "current-away"), ["home-logo", "away-logo"]);
assert.deepEqual(h2hLogos({ home: false, oppLogo: "away-logo" }, "current-home", "away-logo"), ["away-logo", "current-home"]);
assert.deepEqual(h2hLogos({ home: true, oppLogo: null }, "home-logo", "away-logo"), ["home-logo", "away-logo"]);
assert.deepEqual(h2hView({ home: false, oppLogo: "away-logo", gf: 1, ga: 2 }, "home-logo", "away-logo"), {
  logos: ["away-logo", "home-logo"],
  score: [2, 1],
  result: "W",
});
assert.deepEqual(h2hView({ home: true, oppLogo: "away-logo", gf: 1, ga: 1 }, "home-logo", "away-logo").result, "D");

const player: Player = {
  id: "jackson",
  name: "Nicolas Jackson",
  number: "11",
  flag: null,
  nat: "Senegal",
  photo: "https://a.espncdn.com/i/headshots/soccer/players/full/308524.png",
  role: "F",
  rating: null,
};
const lineup: Lineup = {
  formation: null,
  units: [{ name: "Атака", rows: [[player]] }],
  bench: [],
  confirmed: true,
  source: { name: "test", status: "ok" },
};
const leader = (name: string, number?: string): Leader => ({
  name,
  photo: null,
  flag: null,
  sub: number ? `F · №${number}` : "F",
  value: 9,
  text: "9",
});
const filled = fillLeaderPhotos([leader("Николас Джексон", "11")], lineupPhotoCandidates(lineup));
assert.equal(filled[0].photo, player.photo, "номер текущего состава добирает фото при другом языке имени");
assert.equal(uniqueLeaders([leader("Nicolas Jackson", "11"), leader("Николас Джексон", "11")]).length, 2, "номер не схлопывает разные записи протоколов");
assert.equal(uniqueLeaders([leader("Nicolas Jackson", "11"), leader("Николас Джексон", "11")], 3, true).length, 1, "номер разрешён только при объединении списков одной команды");

const ambiguous = fillLeaderPhotos([leader("Игрок", "11")], [
  { name: "Старый игрок", number: "11", photo: "https://img.test/old-1.png" },
  { name: "Другой игрок", number: "11", photo: "https://img.test/old-2.png" },
]);
assert.equal(ambiguous[0].photo, null, "не угадываем foto по неоднозначному старому номеру");
const ambiguousWithMissingPhoto = fillLeaderPhotos([leader("Игрок", "11")], [
  { name: "Старый игрок", number: "11", photo: null },
  { name: "Другой игрок", number: "11", photo: "https://img.test/other.png" },
]);
assert.equal(ambiguousWithMissingPhoto[0].photo, null, "пустое фото не должно скрываться при проверке неоднозначного номера");

const partialLineup = {
  units: [null, { name: "Часть состава" }, { rows: [null, [player]] }],
  bench: [null],
} as unknown as Lineup;
const partialCandidates = lineupPhotoCandidates(partialLineup);
assert.equal(partialCandidates.length, 1, "неполный кэш состава не должен ломать карточку");
assert.equal(partialCandidates[0].name, player.name);
assert.equal(leaderNumber({ ...leader("Без описания"), sub: undefined } as unknown as Leader), null);
assert.deepEqual(fillLeaderPhotos([null, leader("Игрок")] as unknown as Leader[], [null] as unknown as LeaderPhotoCandidate[]).length, 1);

const cdn = "https://static.flashscore.com/res/image/data/player.png";
assert.equal(proxiedImageUrl(cdn), `/api/img?p=${encodeURIComponent(cdn)}`);
assert.equal(proxiedImageUrl(cdn.replace("https:", "http:")), `/api/img?p=${encodeURIComponent(cdn)}`);
assert.equal(proxiedImageUrl("https://example.com/player.png"), "https://example.com/player.png");
assert.equal(externalImageUrl("https://static.flashscore.com@evil.example/player.png"), null);
assert.equal(externalImageUrl("http://static.flashscore.com/res/image/data/player.png"), null);
const liquipedia = "https://liquipedia.net/commons/images/8/8a/Test.png";
assert.equal(externalImageUrl(liquipedia)?.hostname, "liquipedia.net");
assert.equal(proxiedImageUrl("//liquipedia.net/commons/images/8/8a/Test.png"), `/api/img?p=${encodeURIComponent(liquipedia)}`);
assert.equal(proxiedImageUrl("/commons/images/8/8a/Test.png"), `/api/img?p=${encodeURIComponent("/commons/images/8/8a/Test.png")}`);
assert.equal(proxiedImageUrl("/not-a-liquipedia-image.png"), "/not-a-liquipedia-image.png");
assert.equal(externalImageUrl("https://liquipedia.net.evil.example/commons/images/8/8a/Test.png"), null);
assert.equal(proxiedImageUrl(42 as unknown as string), null, "legacy non-string src must be ignored");
assert.equal(proxiedImageUrl({} as unknown as string), null);
assert.equal(externalImageUrl(null as unknown as string), null);

console.log("event-card regressions: ok");
