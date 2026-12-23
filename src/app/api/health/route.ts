import { db, hasDb } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    if (hasDb) {
      await db.execute(sql`select 1`);
    }
    return Response.json({ ok: true, storage: hasDb ? "postgres" : "serverless-cache" });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
