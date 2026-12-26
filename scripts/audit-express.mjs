#!/usr/bin/env node
// Read-only public snapshot audit. No database or credentials are used.
import { writeFile } from "node:fs/promises";

const base = process.env.SITE_URL ?? "https://prognoz-sport.vercel.app";
const response = await fetch(`${base}/api/snapshot`, {
  headers: { "cache-control": "no-store" },
  signal: AbortSignal.timeout(120_000),
});
if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
const snap = await response.json();
const now = snap.now ?? Date.now();
const events = Array.isArray(snap.events) ? snap.events : [];
const HOUR = 3_600_000;
const MIN = 60_000;
const usedByExpress = new Set(
  (snap.express ?? [])
    .filter((x) => x.status === "pending")
    .flatMap((x) => x.legs.filter((l) => l.status === "pending").map((l) => l.key)),
);

function rejection(e, p) {
  if (!p) return "no prediction";
  if (p.status !== "pending") return `status=${p.status}`;
  if (e.state !== "pre") return `event=${e.state}`;
  if (!(e.ts > now + 25 * MIN)) return "starts within 25 minutes";
  if (!(e.ts < now + 48 * HOUR)) return "outside 48h";
  if (p.retro) return "retro";
  if (e.cat === "hockey" && p.market === "total" && p.sel === "under") return "hockey under";
  if (!p.published || p.lowConf || p.uncertain || p.pStat == null) return "unconfirmed/low confidence";
  if (p.market === "hcp") return "handicap";
  if (p.odds == null || p.odds < 1.25 || p.noVigP == null) return "no bookmaker line";
  if (p.p < 0.82) return "p<0.82";
  if (p.pStat < 0.76) return "pStat<0.76";
  if (p.noVigP < 0.7) return "market<0.70";
  if (Math.abs(p.pStat - p.noVigP) > 0.15) return "source gap>0.15";
  if (p.edge == null || p.edge < 0.02 || p.ev == null || p.ev < 0.02) return "edge/EV<0.02";
  return null;
}

const upcoming = events.filter((e) => e?.pred && e.state === "pre" && e.ts > now + 25 * MIN && e.ts < now + 48 * HOUR);
const eligible = [];
const rejected = new Map();
const near = [];
for (const e of upcoming) {
  const p = e.pred;
  const why = rejection(e, p);
  if (!why) {
    eligible.push({
      key: e.key,
      cat: e.cat,
      league: e.league,
      home: e.home,
      away: e.away,
      ts: e.ts,
      label: p.label,
      market: p.market,
      sel: p.sel,
      p: p.p,
      pStat: p.pStat,
      noVigP: p.noVigP,
      odds: p.odds,
      edge: p.edge,
      ev: p.ev,
      usedByExpress: usedByExpress.has(e.key),
    });
  } else {
    rejected.set(why, (rejected.get(why) ?? 0) + 1);
    // Keep a small, useful sample of otherwise real, published lines.
    if (p.published && p.odds != null && !p.lowConf && !p.uncertain && near.length < 35) {
      near.push({ key: e.key, cat: e.cat, label: p.label, p: p.p, pStat: p.pStat, noVigP: p.noVigP, odds: p.odds, edge: p.edge, ev: p.ev, why });
    }
  }
}
eligible.sort((a, b) => b.p - a.p);
const homeResponse = await fetch(`${base}/`, {
  headers: { "cache-control": "no-store" },
  signal: AbortSignal.timeout(120_000),
});
const home = await homeResponse.text();
const visibleHome = home
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&quot;/g, "\"")
  .replace(/&amp;/g, "&")
  .replace(/&#x27;/g, "'")
  .replace(/&nbsp;/g, " ");
const homeAudit = {
  http: homeResponse.status,
  bytes: home.length,
  expressHeader: visibleHome.includes("Экспрессы дня"),
  expressToggle: visibleHome.includes("Открыть экспрессы дня") || visibleHome.includes("(нажми)"),
  currentExpressId: visibleHome.includes("20813-1"),
  currentExpressTeam: visibleHome.includes("Брора Рейнджерс") && visibleHome.includes("Монреаль"),
  staleExpressId: /\b2081[0-2]-\d+\b/.test(visibleHome),
  scheduleHeader: visibleHome.includes("Расписание и прогнозы"),
};
const report = {
  buildId: snap.buildId,
  now,
  syncedAt: snap.syncedAt,
  express: (snap.express ?? []).map((x) => ({ id: x.id, day: x.day, status: x.status, p: x.p, odds: x.odds, legs: x.legs.map((l) => ({ key: l.key, status: l.status, ts: l.ts, market: l.market, label: l.label })) })),
  eventCount: events.length,
  upcomingCount: upcoming.length,
  eligibleCount: eligible.length,
  eligible,
  rejected: Object.fromEntries([...rejected.entries()].sort((a, b) => b[1] - a[1])),
  near,
  home: homeAudit,
};
await writeFile("audit-express.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify({ buildId: report.buildId, now, syncedAt: report.syncedAt, eventCount: report.eventCount, upcomingCount: report.upcomingCount, eligibleCount: report.eligibleCount, rejected: report.rejected, home: homeAudit }, null, 2));
console.log("EXPRESS", JSON.stringify(report.express, null, 2));
console.log("ELIGIBLE", JSON.stringify(eligible, null, 2));
console.log("NEAR", JSON.stringify(near, null, 2));

if (process.env.FIND === "__express_browser_audit__") {
  const { execFileSync } = await import("node:child_process");
  execFileSync("npm", ["install", "--no-save", "--no-package-lock", "playwright"], { stdio: "inherit" });
  execFileSync("npx", ["playwright", "install", "chromium"], { stdio: "inherit" });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    const section = page.locator("section").filter({ hasText: "Экспрессы дня" }).first();
    await section.waitFor({ timeout: 30_000 });
    const header = section.getByRole("button").first();
    const before = await header.getAttribute("aria-expanded");
    if (before !== "true") await header.click();
    await page.waitForTimeout(2500);
    const text = await section.innerText();
    const cards = await section.locator("a[href^='/match/']").evaluateAll((links) => links.map((a) => ({ href: a.getAttribute("href"), text: a.textContent })));
    const result = { url: page.url(), expanded: await header.getAttribute("aria-expanded"), header: await header.innerText(), text, cards };
    await writeFile("browser-express-audit.json", JSON.stringify(result, null, 2));
    console.log("BROWSER", JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
}
