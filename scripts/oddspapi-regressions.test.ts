import assert from "node:assert/strict";
import type { EvFull } from "../src/lib/types";
import {
  alignOddsPapiFixture,
  hasOddsPapiApi,
  oddspapiAccount,
  oddspapiLookup,
  parseOddsPapiCurrent,
  parseOddsPapiHistorical,
  type OddsPapiFixture,
  type OddsPapiMarket,
} from "../src/lib/oddspapi";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const event = (overrides: Partial<EvFull> = {}): EvFull =>
  ({
    key: "lp-cs2-1",
    kind: "esport",
    cat: "esports",
    game: "cs2",
    sport: "CS2",
    league: "ESL Pro League",
    home: "Natus Vincere",
    away: "Team Spirit",
    ts: NOW + 2 * 3_600_000,
    state: "pre",
    source: "Liquipedia",
    ...overrides,
  }) as EvFull;

const fixture = (overrides: Partial<OddsPapiFixture> = {}): OddsPapiFixture => ({
  fixtureId: "id-test-fixture",
  sportId: 42,
  statusId: 0,
  startTime: new Date(NOW + 2 * 3_600_000).toISOString(),
  trueStartTime: null,
  participant1Name: "Natus Vincere",
  participant1ShortName: "NAVI",
  participant2Name: "Team Spirit",
  participant2ShortName: "Spirit",
  tournamentName: "ESL Pro League",
  ...overrides,
});

const market: OddsPapiMarket = {
  marketId: 900,
  sportId: 42,
  playerProp: false,
  period: "result",
  marketType: "moneyline",
  handicap: 0,
  outcomes: [
    { outcomeId: 901, outcomeName: "Natus Vincere" },
    { outcomeId: 902, outcomeName: "Team Spirit" },
  ],
};

const price = (value: unknown, active = true) => ({ active, price: value, exchangeMeta: null });
const currentPayload = (bookmakerOdds: unknown) => ({ fixtureId: "id-test-fixture", bookmakerOdds });

async function main() {
// Both participants, league and start time are required; orientation is explicit.
assert.deepEqual(alignOddsPapiFixture(event(), fixture(), 42), { flip: false });
assert.deepEqual(
  alignOddsPapiFixture(event({ home: "Team Spirit", away: "Natus Vincere" }), fixture(), 42),
  { flip: true },
);
assert.equal(alignOddsPapiFixture(event({ home: "Natus Vincere", away: "Other Team" }), fixture(), 42), null);
assert.equal(alignOddsPapiFixture(event({ league: "Different League" }), fixture(), 42), null);
assert.equal(alignOddsPapiFixture(event(), fixture({ sportId: 43 }), 42), null);
assert.equal(alignOddsPapiFixture(event(), fixture({ startTime: new Date(NOW + 20 * 3_600_000).toISOString() }), 42), null);
assert.equal(alignOddsPapiFixture(event({ oddspapiFixtureId: "id-other" }), fixture(), 42), null);
assert.deepEqual(alignOddsPapiFixture(event({ oddspapiFixtureId: "id-test-fixture" }), fixture(), 42), { flip: false });

// Current response: use only active whole-match winner markets and real prices.
const current = parseOddsPapiCurrent(
  fixture(),
  currentPayload({
    "pinnacle+30": {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(1.85) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
    bet365: {
      bookmakerIsActive: false,
      suspended: false,
      markets: {},
    },
    polymarket: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {},
    },
  }),
  [market],
  false,
  NOW,
);
assert.equal(current?.books.length, 1);
assert.equal(current?.books[0].book, "pinnacle+30");
assert.equal(current?.books[0].h, 1.85);
assert.equal(current?.books[0].a, 2.1);
assert.equal(current?.books[0].d, null);
assert.equal(current?.totals.length, 0, "winner-only adapter never invents totals");

const flipped = parseOddsPapiCurrent(
  fixture(),
  currentPayload({
    bet365: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(1.85) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
  }),
  [market],
  true,
  NOW,
);
assert.equal(flipped?.books[0].h, 2.1);
assert.equal(flipped?.books[0].a, 1.85);

const participantLabelMarket: OddsPapiMarket = {
  ...market,
  outcomes: [
    { outcomeId: 901, outcomeName: "participant1 / Home" },
    { outcomeId: 902, outcomeName: "participant2 / Away" },
  ],
};
const participantLabels = parseOddsPapiCurrent(
  fixture(),
  currentPayload({
    bet365: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(1.85) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
  }),
  [participantLabelMarket],
  false,
  NOW,
);
assert.equal(participantLabels?.books[0].h, 1.85);
assert.equal(participantLabels?.books[0].a, 2.1);

// Inactive, suspended, exchange and malformed prices are not repaired or flipped.
const rejected = parseOddsPapiCurrent(
  fixture(),
  currentPayload({
    bet365: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(0) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
    "1xbet": {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price("1.0/41.0") } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
    "betfair-ex": {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": { ...price(1.8), exchangeMeta: { back: [] } } } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
  }),
  [market],
  false,
  NOW,
);
assert.equal(rejected, null);

const inactive = parseOddsPapiCurrent(
  fixture(),
  currentPayload({
    bet365: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(1.8, false) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
  }),
  [market],
  false,
  NOW,
);
assert.equal(inactive, null);

// A stale upcoming fixture cannot turn an in-play price into a pre-match line.
const pastCurrent = parseOddsPapiCurrent(
  fixture({ startTime: new Date(NOW - 1000).toISOString() }),
  currentPayload({
    bet365: {
      bookmakerIsActive: true,
      suspended: false,
      markets: {
        "900": {
          marketActive: true,
          outcomes: {
            "901": { players: { "0": price(1.85) } },
            "902": { players: { "0": price(2.1) } },
          },
        },
      },
    },
  }),
  [market],
  false,
  NOW,
);
assert.equal(pastCurrent, null, "current odds require a scheduled start in the future");

// Historical snapshots are sorted by createdAt, restricted to pre-start active
// entries, and never confused with the latest/live entry.
const settled = fixture({ statusId: 2, startTime: new Date(NOW).toISOString(), trueStartTime: new Date(NOW + 3_600_000).toISOString() });
const historical = parseOddsPapiHistorical(
  settled,
  {
    fixtureId: settled.fixtureId,
    bookmakers: {
      bet365: {
        markets: {
          "900": {
            outcomes: {
              "901": {
                players: {
                  "0": [
                    { createdAt: new Date(NOW - 60_000).toISOString(), price: 1.95, active: true, exchangeMeta: null },
                    { createdAt: new Date(NOW - 3 * 3_600_000).toISOString(), price: 1.7, active: true, exchangeMeta: null },
                    { createdAt: new Date(NOW + 60_000).toISOString(), price: 9.99, active: true, exchangeMeta: null },
                    { createdAt: new Date(NOW - 30_000).toISOString(), price: 8.88, active: false, exchangeMeta: null },
                  ],
                },
              },
              "902": {
                players: {
                  "0": [
                    { createdAt: new Date(NOW - 3 * 3_600_000).toISOString(), price: 2.2, active: true, exchangeMeta: null },
                    { createdAt: new Date(NOW - 60_000).toISOString(), price: 1.8, active: true, exchangeMeta: null },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
  [market],
  false,
);
assert.equal(historical?.books[0].openH, 1.7);
assert.equal(historical?.books[0].openA, 2.2);
assert.equal(historical?.books[0].h, 1.95);
assert.equal(historical?.books[0].a, 1.8);
assert.match(historical?.source?.note ?? "", /не гарантированные/);

// No key means no request and no fallback odds.
const oldKey = process.env.ODDSPAPI_KEY;
const oldFetch = globalThis.fetch;
delete process.env.ODDSPAPI_KEY;
assert.equal(hasOddsPapiApi(), false);
assert.equal(await oddspapiLookup(event()), null);

// Account verification is mocked: the key is sent only as the documented query
// parameter, and the raw api_key field never escapes the adapter.
process.env.ODDSPAPI_KEY = "mock-not-a-real-key";
let requestedUrl = "";
globalThis.fetch = async (input) => {
  requestedUrl = String(input);
  return new Response(
    JSON.stringify({
      api_key: "mock-not-a-real-key",
      subscriptions: [
        {
          is_active: true,
          sport_ids: [42],
          bookmakers: { bet365: { has_live_odds: false } },
          request_limit: 250,
          request_count: 4,
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};
const account = await oddspapiAccount();
assert.equal(new URL(requestedUrl).searchParams.get("apiKey"), "mock-not-a-real-key");
assert.equal(account.requestLimit, 250);
assert.deepEqual(account.bookmakers, ["bet365"]);
assert.equal("api_key" in account, false);
assert.equal(JSON.stringify(account).includes("mock-not-a-real-key"), false);

// Full current-odds flow with dynamic sport/market discovery and a cache hit.
const fullKey = "mock-full-flow-key";
process.env.ODDSPAPI_KEY = fullKey;
const calls: string[] = [];
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  calls.push(`${url.pathname}${url.search}`);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  if (url.pathname === "/v4/account") {
    return json({
      api_key: fullKey,
      current_subscription_id: "sub-1",
      subscriptions: [
        {
          subscription_id: "sub-1",
          is_active: true,
          sport_ids: [42],
          bookmakers: { bet365: { has_live_odds: false } },
          request_limit: 250,
          request_count: 0,
        },
      ],
    });
  }
  if (url.pathname === "/v4/sports") return json([{ sportId: 42, slug: "esport-counter-strike", sportName: "ESport Counter-Strike" }]);
  if (url.pathname === "/v4/fixtures") {
    assert.equal(url.searchParams.get("sportId"), "42");
    assert.equal(url.searchParams.get("hasOdds"), null, "discovery must not hide fixtures priced by another bookmaker");
    assert.equal(url.searchParams.get("bookmakers"), null);
    return json([fixture({ fixtureId: "id-full-fixture" })]);
  }
  if (url.pathname === "/v4/markets") return json([market]);
  if (url.pathname === "/v4/fixture") {
    return json(
      fixture({
        fixtureId: "id-full-fixture",
        statusId: 2,
        startTime: new Date(NOW - 90 * 60_000).toISOString(),
        trueStartTime: new Date(NOW - 30 * 60_000).toISOString(),
      }),
    );
  }
  if (url.pathname === "/v4/historical-odds") {
    assert.equal(url.searchParams.get("fixtureId"), "id-full-fixture");
    assert.equal(url.searchParams.get("bookmakers"), "bet365");
    return json({
      fixtureId: "id-full-fixture",
      bookmakers: {
        bet365: {
          markets: {
            "900": {
              outcomes: {
                "901": {
                  players: {
                    "0": [
                      { createdAt: new Date(NOW - 4 * 3_600_000).toISOString(), price: 1.7, active: true, exchangeMeta: null },
                      { createdAt: new Date(NOW - 2 * 3_600_000).toISOString(), price: 1.85, active: true, exchangeMeta: null },
                      { createdAt: new Date(NOW - 60 * 60_000).toISOString(), price: 9.99, active: true, exchangeMeta: null },
                    ],
                  },
                },
                "902": {
                  players: {
                    "0": [
                      { createdAt: new Date(NOW - 4 * 3_600_000).toISOString(), price: 2.2, active: true, exchangeMeta: null },
                      { createdAt: new Date(NOW - 2 * 3_600_000).toISOString(), price: 2.1, active: true, exchangeMeta: null },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    });
  }
  if (url.pathname === "/v4/odds") {
    assert.equal(url.searchParams.get("fixtureId"), "id-full-fixture");
    assert.equal(url.searchParams.get("bookmakers"), "bet365");
    return json(
      currentPayload({
        bet365: {
          bookmakerIsActive: true,
          suspended: false,
          markets: {
            "900": {
              marketActive: true,
              outcomes: {
                "901": { players: { "0": price(1.85) } },
                "902": { players: { "0": price(2.1) } },
              },
            },
          },
        },
      }),
    );
  }
  throw new Error(`Unexpected mocked path: ${url.pathname}`);
};
const fullEvent = event({ oddspapiFixtureId: undefined });
const fullResult = await oddspapiLookup(fullEvent, NOW);
assert.equal(fullResult?.fixture.fixtureId, "id-full-fixture");
assert.equal(fullResult?.historical, false);
assert.equal(fullResult?.odds?.books[0].h, 1.85);
assert.equal(fullResult?.odds?.books[0].a, 2.1);
assert.ok(calls.some((call) => call.startsWith("/v4/odds?")));
assert.ok(calls.every((call) => call.includes(`apiKey=${fullKey}`)));
const callCount = calls.length;
assert.equal((await oddspapiLookup(fullEvent, NOW))?.odds?.books[0].h, 1.85);
assert.equal(calls.length, callCount, "reference, fixture and current odds responses are cached");

const postEvent = event({
  state: "post",
  ts: NOW,
  hs: 2,
  as: 1,
  oddspapiFixtureId: "id-full-fixture",
});
const historyStart = calls.length;
const historyResult = await oddspapiLookup(postEvent, NOW);
assert.equal(historyResult?.historical, true);
assert.equal(historyResult?.odds?.books[0].openH, 1.7);
assert.equal(historyResult?.odds?.books[0].h, 1.85);
assert.equal(historyResult?.odds?.books[0].openA, 2.2);
assert.equal(historyResult?.odds?.books[0].a, 2.1);
const historyCalls = calls.slice(historyStart);
assert.ok(historyCalls.some((call) => call.startsWith("/v4/historical-odds?")));
assert.ok(!historyCalls.some((call) => call.startsWith("/v4/odds?")), "settled fixtures use history, not current odds");

globalThis.fetch = oldFetch;
if (oldKey === undefined) delete process.env.ODDSPAPI_KEY;
else process.env.ODDSPAPI_KEY = oldKey;

console.log("oddspapi regressions: ok");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
