#!/usr/bin/env node
/**
 * Emits a bounded slice of a generated report as workflow annotations.
 * Each annotation is below GitHub's 4 KB message limit and each run emits at
 * most eight data annotations. Base64 makes reassembly lossless.
 *
 * Environment: REPORT=quality|plan|all, REPORT_PART=zero-based group index.
 */
import { readFileSync } from "node:fs";

const CHUNK = 3500;
const PER_RUN = 8;
const report = process.env.REPORT || "quality";
const part = Number(process.env.REPORT_PART || "0");
if (!Number.isInteger(part) || part < 0) throw new Error("REPORT_PART must be a non-negative integer");
if (!["quality", "plan", "all"].includes(report)) throw new Error("REPORT must be quality, plan, or all");

const reports = [
  ["quality", "readonly/quality-report.json"],
  ["plan", "readonly/upcoming-plan.json"],
];

for (const [name, path] of reports) {
  if (report !== "all" && report !== name) continue;
  const value = JSON.parse(readFileSync(path, "utf8"));
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  const total = Math.max(1, Math.ceil(encoded.length / CHUNK));
  const start = part * PER_RUN;
  const end = Math.min(start + PER_RUN, total);
  for (let i = start; i < end; i++) {
    const chunk = encoded.slice(i * CHUNK, (i + 1) * CHUNK);
    console.log(`::notice title=readonly-${name}-${i}/${total}::${chunk}`);
  }
  if (start >= total) console.log(`::notice title=readonly-${name}-empty::${JSON.stringify({ part, total })}`);
}
