import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { visits } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const BOT_UA = /bot|crawler|spider|preview|headless|lighthouse|facebookexternalhit|twitterbot/i;

/** Запись визита: один хеш IP на день, просмотры наращиваются. Сырой IP не хранится. */
export async function POST(req: Request) {
  try {
    if (!hasDb) return new Response(null, { status: 204 });
    const ua = req.headers.get("user-agent") ?? "";
    if (!ua || BOT_UA.test(ua)) return new Response(null, { status: 204 });
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "";
    if (!ip) return new Response(null, { status: 204 });
    const day = Math.floor((Date.now() + 3 * HOUR) / DAY);
    const ipHash = createHash("sha256").update(`prognoz-visits-v1:${ip}`).digest("hex");
    await db
      .insert(visits)
      .values({ day, ipHash, views: 1 })
      .onConflictDoUpdate({ target: [visits.day, visits.ipHash], set: { views: sql`${visits.views} + 1` } })
      .catch(() => {});
  } catch {
    // Beacon не должен падать заметно: молча отдаём 204
  }
  return new Response(null, { status: 204 });
}
