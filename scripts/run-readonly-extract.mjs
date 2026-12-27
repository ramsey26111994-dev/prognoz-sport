#!/usr/bin/env node
/**
 * Read-only extract runner for the manual GitHub Actions workflow.
 *
 * The selected connection is used only inside a REPEATABLE READ READ ONLY
 * transaction. Both SQL files contain one SELECT and are executed unchanged.
 * No application boot, cron, migration, or write query is involved.
 *
 * Environment (provided by the workflow, never printed):
 *   EXTRACT_DATABASE=aiven|supabase
 *   TARGET_URL / SOURCE_URL
 *   EXTRACT_OUT_DIR=readonly
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { connectSource, maskSecrets } from "./db-migrate.mjs";

const outDir = resolve(process.env.EXTRACT_OUT_DIR || "readonly");

async function main() {
  const database = process.env.EXTRACT_DATABASE;
  if (database !== "aiven" && database !== "supabase") {
    throw new Error("EXTRACT_DATABASE должен быть aiven или supabase");
  }
  const raw = database === "aiven" ? process.env.TARGET_URL : process.env.SOURCE_URL;
  if (!raw?.trim()) throw new Error(`нет read-only подключения для ${database}`);

  const root = process.cwd();
  const sql = (name) => readFileSync(resolve(root, "scripts", name), "utf8");
  const writeJson = (name, value) => writeFileSync(resolve(outDir, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");

  let client;
  let transactionOpen = false;
  try {
    client = await connectSource(raw, `prognoz-readonly-extract-${database}`);
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionOpen = true;

    const upcomingResult = await client.query(sql("extract-upcoming-recalculation.sql"));
    const qualityResult = await client.query(sql("extract-prediction-quality.sql"));
    const upcoming = upcomingResult.rows[0]?.extract;
    const quality = qualityResult.rows[0]?.extract;
    if (!upcoming || !Array.isArray(upcoming.predictions) || !Array.isArray(upcoming.events) || !Array.isArray(upcoming.expresses)) {
      throw new Error("upcoming extract имеет неожиданную структуру");
    }
    if (!quality || !Array.isArray(quality.rows)) throw new Error("quality extract имеет неожиданную структуру");

    // End the read-only transaction before writing any local artifact.
    await client.query("ROLLBACK");
    transactionOpen = false;

    mkdirSync(outDir, { recursive: true });
    writeJson("upcoming-extract.json", upcoming);
    writeJson("quality-extract.json", quality);
    writeJson("run-summary.json", {
      database,
      generatedAt: new Date().toISOString(),
      transaction: "REPEATABLE READ READ ONLY; rolled back",
      writes: 0,
      counts: {
        predictions: upcoming.predictions.length,
        events: upcoming.events.length,
        expresses: upcoming.expresses.length,
        settledRows: quality.rows.length,
      },
    });
    console.log(`Read-only extract written to ${outDir}; no database writes performed.`);
  } finally {
    if (client) {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => {});
      await client.end().catch(() => {});
    }
  }
}

main().catch((error) => {
  const rawMessage = error?.message ?? String(error);
  const message = maskSecrets(rawMessage).replace(/(?:postgres(?:ql)?:\/\/)[^\s]+/gi, "[connection redacted]");
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      resolve(outDir, "error.json"),
      `${JSON.stringify({ message, code: typeof error?.code === "string" ? error.code : null }, null, 2)}\n`,
      "utf8",
    );
  } catch {
    // Logging must never hide the original failure or expose a connection string.
  }
  const annotation = message.replace(/%/g, "%25").replace(/[\r\n]+/g, " ");
  console.error(`::error title=Read-only extract::${annotation}`);
  console.error(maskSecrets(`Read-only extract failed: ${message}`));
  process.exitCode = 1;
});
