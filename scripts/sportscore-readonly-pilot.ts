// Read-only SportScore coverage pilot. No engine import and no prediction writes.
// Usage: npx tsx scripts/sportscore-readonly-pilot.ts
// Env: SPORTSCORE_SPORT=tennis SPORTSCORE_DATE=2026-12-23 SPORTSCORE_LIMIT=3
// Optional: SPORTSCORE_MATCH_ID=<id> — also read detail, stats, incidents and odds.
// Optional: WRITE=1 — save the report to diag/sportscore-pilot.json.
import { mkdirSync, writeFileSync } from "node:fs";
import {
  SPORTSCORE_ATTRIBUTION_TEXT,
  SPORTSCORE_ATTRIBUTION_URL,
  SPORTSCORE_SUPPORTED_SPORTS,
  fetchSportScoreFixtures,
  fetchSportScoreMatch,
  isSportScoreSport,
  sportScoreIncidents,
  sportScoreMatchToEvent,
  sportScoreOddsToOdds,
  sportScoreQuota,
  sportScoreStats,
} from "../src/lib/sportscore";

const sport = process.env.SPORTSCORE_SPORT?.trim() || "tennis";
const date = process.env.SPORTSCORE_DATE || new Date().toISOString().slice(0, 10);
const limit = Number(process.env.SPORTSCORE_LIMIT || 3);
const matchId = process.env.SPORTSCORE_MATCH_ID?.trim();

const report = async () => {
  if (!isSportScoreSport(sport)) {
    return {
      ok: false,
      reason: "unsupported_sport",
      sport,
      supportedSports: SPORTSCORE_SUPPORTED_SPORTS,
      attribution: { text: SPORTSCORE_ATTRIBUTION_TEXT, url: SPORTSCORE_ATTRIBUTION_URL },
      note: "SportScore не отправляет hockey/ice-hockey запросы: официальный API не поддерживает этот вид спорта.",
    };
  }

  const fixtures = await fetchSportScoreFixtures(sport, { date, limit });
  const events = fixtures.data
    .map((match) => sportScoreMatchToEvent(match, Date.now(), sport))
    .filter((event): event is NonNullable<typeof event> => Boolean(event));
  const detail = matchId ? await fetchSportScoreMatch(sport, { id: matchId }) : null;
  const result = {
    ok: true,
    provider: fixtures.source.provider,
    sourceId: fixtures.source.id,
    attribution: fixtures.source.attribution,
    sport,
    date,
    count: fixtures.data.length,
    events: events.map((event) => ({
      key: event.key,
      home: event.home,
      away: event.away,
      ts: event.ts,
      state: event.state,
      hs: event.hs,
      as: event.as,
      league: event.league,
    })),
    detail: detail
      ? {
          sourceId: detail.source.id,
          stats: sportScoreStats(detail.data),
          incidents: sportScoreIncidents(detail.data),
          odds: sportScoreOddsToOdds(detail.data),
        }
      : null,
    quota: sportScoreQuota.snapshot(),
  };
  if (process.env.WRITE === "1") {
    mkdirSync("diag", { recursive: true });
    writeFileSync("diag/sportscore-pilot.json", `${JSON.stringify(result, null, 2)}\n`);
  }
  return result;
};

report()
  .then((value) => console.log(JSON.stringify(value, null, 2)))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
