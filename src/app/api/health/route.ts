import { db, hasDb } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  // Сайт отвечает даже без БД (память + источники), поэтому health = 200,
  // а состояние БД — отдельным полем, чтобы алерты не срабатывали зря.
  let dbState: "disabled" | "ok" | "unavailable" = "disabled";
  if (hasDb) {
    try {
      await db.execute(sql`select 1`);
      dbState = "ok";
    } catch {
      dbState = "unavailable";
    }
  }
  return Response.json({ ok: true, storage: hasDb ? "postgres" : "serverless-cache", db: dbState });
}
