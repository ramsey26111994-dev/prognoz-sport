import { sql } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { visits } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY = 86_400_000;

/** Посетители за последние 7 дней (МСК): уникальные IP и просмотры. */
export async function GET() {
  if (!hasDb) return Response.json({ days: [], today: { unique: 0, views: 0 } });
  const today = Math.floor((Date.now() + 3 * 3_600_000) / DAY);
  const rows = await db
    .select({
      day: visits.day,
      unique: sql<number>`count(*)::int`,
      views: sql<number>`coalesce(sum(${visits.views}), 0)::int`,
    })
    .from(visits)
    .where(sql`${visits.day} >= ${today - 6}`)
    .groupBy(visits.day)
    .orderBy(visits.day)
    .catch(() => []);
  const days = rows.map((r) => ({
    day: r.day,
    date: new Date(r.day * DAY - 3 * 3_600_000).toISOString().slice(0, 10),
    unique: r.unique,
    views: r.views,
  }));
  const t = days.find((d) => d.day === today) ?? { unique: 0, views: 0 };
  return Response.json({ days, today: { unique: t.unique, views: t.views } });
}
