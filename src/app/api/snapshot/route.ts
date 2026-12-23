import { unstable_cache } from "next/cache";
import { after } from "next/server";
import { SERVERLESS, backgroundPass, getSnapshot, refreshLive } from "@/lib/engine";
import { SNAPSHOT_CACHE_CONTROL, etagFor, ifNoneMatchMatches } from "@/lib/etag";

export const dynamic = "force-dynamic";
/** Ответ уходит сразу, остаток времени нужен фоновому проходу в after(). */
export const maxDuration = 90;
let lastForce = 0;

// Снапшот кэшируется на 60 с: база и внешние источники не опрашиваются на каждый запрос.
const cachedSnapshot = unstable_cache(() => getSnapshot(), ["prognoz-snapshot"], {
  revalidate: 60,
  tags: ["prognoz-snapshot"],
});

function respond(body: string, etag: string, req: Request) {
  if (ifNoneMatchMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": SNAPSHOT_CACHE_CONTROL } });
  }
  return new Response(body, {
    headers: { "Content-Type": "application/json", ETag: etag, "Cache-Control": SNAPSHOT_CACHE_CONTROL },
  });
}

export async function GET(req: Request) {
  if (SERVERLESS) after(() => backgroundPass());
  const fresh = new URL(req.url).searchParams.has("fresh");
  if (fresh && Date.now() - lastForce > 20_000) {
    lastForce = Date.now();
    await Promise.race([refreshLive().catch(() => {}), new Promise((r) => setTimeout(r, 12_000))]);
    const body = JSON.stringify(await getSnapshot());
    return respond(body, etagFor(body), req);
  }
  const body = JSON.stringify(await cachedSnapshot());
  return respond(body, etagFor(body), req);
}
