import assert from "node:assert/strict";
import { dayOf } from "../src/lib/eventTiming";
import {
  FOOTBALL_EXTRA_DAILY_LIMIT,
  remainingFootballExtraSlots,
  selectSportScoreFootballAdditions,
  sportScoreDatesForMskDay,
} from "../src/lib/footballDiscovery";
import { sportScoreMatchToEvent } from "../src/lib/sportscore";
import type { EvFull } from "../src/lib/types";

const NOW = Date.parse("2026-12-23T09:00:00.000Z"); // 12:00 MSK
const DAY = 86_400_000;
const tomorrow = Math.floor((NOW + 3 * 3_600_000) / DAY) + 1;

const fixture = (id: string, date: string, home = "Home FC", away = "Away United") => ({
  id,
  sport: "football",
  home,
  away,
  time: `${date}T12:00:00Z`,
  status: "upcoming",
  competition: "Test League",
});

assert.deepEqual(sportScoreDatesForMskDay(tomorrow), ["2026-12-23", "2026-12-24"]);
assert.equal(FOOTBALL_EXTRA_DAILY_LIMIT, 50);

const selected = selectSportScoreFootballAdditions(
  [
    fixture("today", "2026-12-23"),
    fixture("tomorrow", "2026-12-24"),
    { ...fixture("tennis", "2026-12-24"), sport: "tennis" },
    fixture("tomorrow", "2026-12-24"),
    fixture("duplicate-team", "2026-12-24", "home fc", "away united"),
  ],
  [],
  NOW,
  tomorrow,
);
assert.deepEqual(selected.map((event) => event.sportScoreId), ["tomorrow"]);
assert.equal(selected[0].state, "pre");
assert.equal(dayOf(selected[0], NOW), "tomorrow");

// A primary Flashscore event is not duplicated by a SportScore fallback row.
const primary = sportScoreMatchToEvent(fixture("primary", "2026-12-24"), NOW, "football")!;
const primaryWithoutProviderIdentity: EvFull = {
  ...primary,
  key: "flashscore:1:primary",
  source: "Flashscore",
  sportScoreId: undefined,
  sportScoreSlug: undefined,
};
assert.equal(
  selectSportScoreFootballAdditions([fixture("fallback", "2026-12-24")], [primaryWithoutProviderIdentity], NOW, tomorrow).length,
  0,
);

// Repeating a refresh cannot exceed the daily target, including across days.
const existingFallback: EvFull = {
  ...sportScoreMatchToEvent(fixture("existing", "2026-12-24"), NOW, "football")!,
  source: "SportScore",
};
const many = Array.from({ length: 60 }, (_, index) => fixture(`extra-${index}`, "2026-12-24", `Home ${index}`, `Away ${index}`));
const firstPass = selectSportScoreFootballAdditions(many, [], NOW, tomorrow);
assert.equal(firstPass.length, 50);
const secondPass = selectSportScoreFootballAdditions(many, [existingFallback, ...firstPass], NOW, tomorrow);
assert.equal(secondPass.length, 0);
assert.equal(remainingFootballExtraSlots([existingFallback, ...firstPass], tomorrow), 0);
assert.equal(remainingFootballExtraSlots([existingFallback], tomorrow + 1), 50);

// Invalid provider records and malformed input cannot create synthetic events.
assert.equal(selectSportScoreFootballAdditions([{ id: "missing-teams", time: "bad" }], [], NOW, tomorrow).length, 0);

console.log("football discovery regressions: ok");
