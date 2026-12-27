import { db, hasDb } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  // Сайт отвечает даже без БД (память + источники), поэтому health = 200,
  // а состояние БД — отдельным полем, чтобы алерты не срабатывали зря.
  let dbState: "disabled" | "ok" | "unavailable" = "disabled";
  let dbError: string | undefined;
  if (hasDb) {
    try {
      await db.execute(sql`select 1`);
      dbState = "ok";
    } catch (e) {
      // Причина ошибки (без секретов) — чтобы понять, что не так со строкой подключения.
      // Drizzle оборачивает ошибку pg, настоящая причина лежит в cause.
      dbState = "unavailable";
      const cause = (e as { cause?: unknown } | null)?.cause;
      dbError = String(cause instanceof Error ? cause.message : e).slice(0, 200);
    }
  }
  return Response.json({ ok: true, storage: hasDb ? "postgres" : "serverless-cache", db: dbState, ...(dbError ? { dbError } : {}) });
}
