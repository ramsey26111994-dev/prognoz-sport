import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// Bundle the actual route with its storage/engine boundaries replaced by small
// test doubles. This exercises cold-start alias resolution without a database,
// a Next server, or any production writes.
const stubs = new Map([
  ["next/cache", `export const unstable_cache = (fn) => fn;`],
  ["drizzle-orm", `export const eq = (column, value) => ({ column, value });`],
  ["@/db/schema", `export const eventSnapshots = { eventId: "eventId" };`],
  ["@/db", `
    export const hasDb = true;
    export const db = {
      select() {
        return {
          from() { return this; },
          where(query) { globalThis.__eventRouteTest.wheres.push(query); return this; },
          limit() { return Promise.resolve(globalThis.__eventRouteTest.rows); },
        };
      },
      insert() {
        return {
          values(values) {
            globalThis.__eventRouteTest.inserts.push(values);
            return { onConflictDoUpdate: async () => ({}) };
          },
        };
      },
    };
  `],
  ["@/lib/engine", `
    export const currentEventAlias = (key) => globalThis.__eventRouteTest.aliases[key];
    export const getMatch = async (...args) => {
      globalThis.__eventRouteTest.matchCalls.push(args);
      return globalThis.__eventRouteTest.match;
    };
  `],
  ["@/lib/etag", `
    export const eventCacheControl = () => "no-store";
    export const eventSnapshotTtlMs = () => 1000;
    export const etagFor = () => "test-etag";
    export const ifNoneMatchMatches = () => false;
  `],
]);

const result = await build({
  entryPoints: [fileURLToPath(new URL("../src/app/api/event/[id]/route.ts", import.meta.url))],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "event-route-test-doubles",
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (stubs.has(args.path)) return { path: args.path, namespace: "event-route-test" };
          return undefined;
        });
        build.onLoad({ filter: /.*/, namespace: "event-route-test" }, (args) => ({
          contents: stubs.get(args.path),
          loader: "js",
        }));
      },
    },
  ],
});
const routeSource = result.outputFiles[0].text;
const route = await import(`data:text/javascript;base64,${Buffer.from(routeSource).toString("base64")}`);

const alias = "lp-dota2-alias";
const canonical = "lp-dota2-canonical";
const payload = (key) => ({ ev: { key, state: "pre" }, detail: {}, ready: true });
const staleRow = (key) => ({ eventId: key, status: "pre", payload: payload(key), updatedAt: new Date(0) });

function setup({ aliases = {}, rows = [], match = payload(canonical) } = {}) {
  globalThis.__eventRouteTest = { aliases, rows, match, wheres: [], inserts: [], matchCalls: [] };
  return globalThis.__eventRouteTest;
}

async function get(id) {
  return route.GET(new Request(`https://test.local/api/event/${encodeURIComponent(id)}`), {
    params: Promise.resolve({ id }),
  });
}

test("cold-start direct detail stores the canonical returned key, not the requested alias", async () => {
  const state = setup({ rows: [] });
  const response = await get(alias);

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).ev.key, canonical);
  assert.deepEqual(state.matchCalls, [[alias, 15_000]], "the requested id remains the engine lookup input");
  assert.deepEqual(state.wheres, [{ column: "eventId", value: alias }]);
  assert.equal(state.inserts.length, 1);
  assert.equal(state.inserts[0].eventId, canonical);
  assert.equal(state.inserts[0].payload.ev.key, canonical);
});

test("cold-start cached detail uses the same canonical snapshot key", async () => {
  const state = setup({ rows: [staleRow(alias)] });
  const response = await get(alias);

  assert.equal(response.status, 200);
  assert.deepEqual(state.matchCalls, [[alias, 15_000]]);
  assert.deepEqual(state.wheres, [{ column: "eventId", value: alias }]);
  assert.equal(state.inserts.length, 1);
  assert.equal(state.inserts[0].eventId, canonical);
});

test("a warm alias resolves the snapshot lookup but still requests the original id", async () => {
  const state = setup({ aliases: { [alias]: canonical }, rows: [staleRow(canonical)] });
  const response = await get(alias);

  assert.equal(response.status, 200);
  assert.deepEqual(state.wheres, [{ column: "eventId", value: canonical }]);
  assert.deepEqual(state.matchCalls, [[alias, 15_000]]);
  assert.equal(state.inserts.length, 1);
  assert.equal(state.inserts[0].eventId, canonical);
});
