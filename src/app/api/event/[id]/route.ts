import { unstable_cache } from "next/cache";
import { eq } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { eventSnapshots } from "@/db/schema";
import { getMatch } from "@/lib/engine";
import { eventCacheControl, eventSnapshotTtlMs, etagFor, ifNoneMatchMatches } from "@/lib/etag";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

// Тяжёлые блоки карточки (H2H, таблица, лидеры, травмы) кэшируются отдельно
// по статусу: live — 15 с, upcoming — 300 с, finished — 3600 с.
const cachedLive = unstable_cache((id: string) => getMatch(id, 15_000), ["event-detail-live"], { revalidate: 15 });
const cachedUpcoming = unstable_cache((id: string) => getMatch(id, 15_000), ["event-detail-upcoming"], { revalidate: 300 });
const cachedFinished = unstable_cache((id: string) => getMatch(id, 15_000), ["event-detail-finished"], { revalidate: 3600 });

type MatchPayload = Awaited<ReturnType<typeof getMatch>>;

function respond(m: MatchPayload, req: Request) {
  const body = JSON.stringify(m);
  const etag = etagFor(body);
  const cc = eventCacheControl(m?.ev.state ?? "pre");
  if (m && ifNoneMatchMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": cc } });
  }
  return new Response(body, { headers: { "Content-Type": "application/json", ETag: etag, "Cache-Control": cc } });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);

  // Сначала — одна строка event_snapshots, если она ещё свежая по статусу.
  if (hasDb) {
    const row = (await db.select().from(eventSnapshots).where(eq(eventSnapshots.eventId, id)).limit(1).catch(() => []))[0];
    if (row && Date.now() - +row.updatedAt < eventSnapshotTtlMs(row.status)) {
      return respond(row.payload as MatchPayload, req);
    }
    // Свежая строка есть, но устарела — берём через кэш по статусу.
    const cached = row?.status === "in" ? cachedLive : row?.status === "post" ? cachedFinished : cachedUpcoming;
    const m = await cached(id).catch(() => null);
    if (m) {
      await db
        .insert(eventSnapshots)
        .values({ eventId: id, status: m.ev.state, payload: m, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: eventSnapshots.eventId,
          set: { status: m.ev.state, payload: m, updatedAt: new Date() },
        })
        .catch(() => {});
      return respond(m, req);
    }
  }

  const m = await getMatch(id, 15_000);
  if (!m) return Response.json({ error: "not found" }, { status: 404 });
  if (hasDb) {
    await db
      .insert(eventSnapshots)
      .values({ eventId: id, status: m.ev.state, payload: m, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: eventSnapshots.eventId,
        set: { status: m.ev.state, payload: m, updatedAt: new Date() },
      })
      .catch(() => {});
  }
  return respond(m, req);
}
