#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { analyze, preMatchTime, selectAnalysisRows, wilson } from "./analyze-prediction-quality.mjs";

const at = (iso) => new Date(iso);
const row = (id, overrides = {}) => ({
  event_key: id,
  sport: "football",
  cat: "football",
  market: "ml",
  status: "won",
  probability: 0.76,
  odds: 1.35,
  retro: false,
  published: true,
  commence: at("2026-12-20T12:00:00Z"),
  created_at: at("2026-12-19T12:00:00Z"),
  pick: { fixedAt: +at("2026-12-19T12:00:00Z"), lowConf: false, published: true },
  ...overrides,
});

let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}\n     ${error.stack ?? error}`);
  }
};

test("Wilson interval is wide for a small sample and bounded", () => {
  const interval = wilson(1, 2);
  assert.equal(interval.length, 2);
  assert.ok(interval[0] >= 0 && interval[1] <= 100);
  assert.ok(interval[1] - interval[0] > 50);
  assert.equal(wilson(0, 0), null);
});

test("pre-match time uses fixedAt and does not hide a post-start recalculation", () => {
  assert.equal(preMatchTime(row("a")).source, "pick.fixedAt");
  const fallback = row("b", { pick: { lowConf: false } });
  assert.equal(preMatchTime({ ...fallback, createdAt: fallback.created_at }).source, "created_at fallback");
  const late = row("c", { pick: { fixedAt: +at("2026-12-20T13:00:00Z") } });
  assert.equal(preMatchTime(late).at, null);
  assert.equal(preMatchTime(late).source, "fixedAt_not_before_commence");
  const invalid = row("d", { pick: { fixedAt: "not-a-date" } });
  assert.equal(preMatchTime(invalid).source, "invalid_fixedAt");
  const numericString = row("e", { pick: { fixedAt: String(+at("2026-12-19T12:00:00Z")) } });
  assert.equal(preMatchTime(numericString).source, "pick.fixedAt");
});

test("selection removes retro, lowConf, invalid odds and post-start rows", () => {
  const rows = [
    row("ok"),
    row("retro", { retro: true }),
    row("low", { pick: { fixedAt: +at("2026-12-19T12:00:00Z"), lowConf: true } }),
    row("odds", { odds: null }),
    row("late", { pick: { fixedAt: +at("2026-12-20T13:00:00Z") } }),
    row("pending", { status: "pending" }),
  ];
  const selected = selectAnalysisRows(rows);
  assert.deepEqual(selected.rows.map((r) => r.event_key), ["ok"]);
  assert.equal(selected.exclusions.retro, 1);
  assert.equal(selected.exclusions.lowConfidence, 1);
  assert.equal(selected.exclusions.invalidOdds, 1);
  assert.equal(selected.exclusions.noPreMatchTime, 1);
  assert.equal(selected.exclusions.notSettled, 1);
});

test("aggregation keeps sport x market x odds x calibration segments and internal ROI", () => {
  const rows = [
    row("a", { sport: "football", market: "ml", probability: 0.76, odds: 1.35, status: "won" }),
    row("b", { sport: "football", market: "ml", probability: 0.77, odds: 1.35, status: "lost" }),
    row("c", { sport: "hockey", market: "total", probability: 0.82, odds: 1.55, status: "won" }),
  ];
  const report = analyze(rows, { minSettled: 2 });
  assert.equal(report.totals.n, 3);
  assert.equal(report.totals.won, 2);
  assert.equal(report.totals.accuracyPct, 66.7);
  assert.equal(report.totals.internalRoiPct, -3.3);
  const segment = report.segments.find((x) => x.sport === "football" && x.market === "ml");
  assert.equal(segment.n, 2);
  assert.equal(segment.oddsBucket, "1.30–1.45");
  assert.equal(segment.calibrationBucket, "75–80%");
  assert.equal(segment.enoughData, true);
  assert.equal(report.calibration.find((x) => x.label === "75–80%").n, 2);
  assert.equal(report.odds.find((x) => x.label === "1.30–1.45").n, 2);
  assert.equal(report.signals.length, 1);
});

test("date and published filters use prediction time, not match time", () => {
  const rows = [
    row("old", { created_at: at("2026-11-01T00:00:00Z"), pick: { fixedAt: +at("2026-11-01T00:00:00Z"), published: true } }),
    row("new", { published: false, pick: { fixedAt: +at("2026-12-19T12:00:00Z"), published: false } }),
  ];
  const dated = selectAnalysisRows(rows, { since: "2026-12-01", until: "2026-12-20" });
  assert.deepEqual(dated.rows.map((r) => r.event_key), ["new"]);
  const published = selectAnalysisRows(rows, { publishedOnly: true });
  assert.deepEqual(published.rows.map((r) => r.event_key), ["old"]);
});

test("CLI can analyze a JSON extract without any DB environment", () => {
  const dir = mkdtempSync(join(tmpdir(), "quality-test-"));
  try {
    const input = join(dir, "rows.json");
    const output = join(dir, "report.json");
    writeFileSync(input, JSON.stringify({ rows: [row("a"), row("b", { status: "lost" })] }));
    const env = { ...process.env };
    for (const name of ["DATABASE_URL_READONLY", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_URL_UNPOOLED"]) delete env[name];
    const result = spawnSync(process.execPath, [resolve("scripts/analyze-prediction-quality.mjs"), `--input=${input}`, `--out=${output}`], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(report.source.type, "json extract");
    assert.equal(report.totals.n, 2);
    assert.equal(report.totals.won, 1);
    assert.equal(report.exclusions.retro, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI fails closed when neither extract nor connection is configured", () => {
  const env = { ...process.env };
  for (const name of ["DATABASE_URL_READONLY", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_URL_UNPOOLED"]) delete env[name];
  const result = spawnSync(process.execPath, [resolve("scripts/analyze-prediction-quality.mjs")], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ни одна не задана/);
});

if (failed) process.exitCode = 1;
