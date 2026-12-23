import { LIQUIPEDIA_UA } from "@/lib/http";

const cache = new Map<string, { body: ArrayBuffer; type: string }>();

/** Логотипы Liquipedia: отдаём через себя с долгим кэшем, чтобы не нагружать источник. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams.get("p") ?? "";
  if (!/^\/commons\/images\/[\w./%()'-]+\.(png|svg|jpg)$/i.test(p) || p.includes("..")) return new Response(null, { status: 400 });
  let hit = cache.get(p);
  if (!hit) {
    const r = await fetch(`https://liquipedia.net${p}`, { headers: { "User-Agent": LIQUIPEDIA_UA }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r?.ok) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    hit = { body: await r.arrayBuffer(), type: r.headers.get("content-type") ?? "image/png" };
    if (cache.size > 800) cache.clear();
    cache.set(p, hit);
  }
  return new Response(hit.body, { headers: { "Content-Type": hit.type, "Cache-Control": "public, max-age=2592000, immutable" } });
}
