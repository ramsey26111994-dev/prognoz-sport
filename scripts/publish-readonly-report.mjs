#!/usr/bin/env node
/**
 * Publishes the two generated reports as bounded workflow annotations.
 * Artifact blob downloads are not required. Base64 chunks contain only the
 * already redacted technical reports; no connection string or bank data is read.
 */
import { readFileSync } from "node:fs";

const reports = [
  ["quality-report", "readonly/quality-report.json"],
  ["upcoming-plan", "readonly/upcoming-plan.json"],
];
const CHUNK = 6000;

for (const [title, path] of reports) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  const parts = Math.max(1, Math.ceil(encoded.length / CHUNK));
  for (let i = 0; i < parts; i++) {
    const chunk = encoded.slice(i * CHUNK, (i + 1) * CHUNK);
    console.log(`::notice title=${title} part ${i + 1}/${parts}::${chunk}`);
  }
}
