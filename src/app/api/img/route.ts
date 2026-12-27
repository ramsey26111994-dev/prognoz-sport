import { externalImageUrl, legacyLiquipediaPath } from "@/lib/image";
import { LIQUIPEDIA_UA, UA } from "@/lib/http";

const cache = new Map<string, { body: ArrayBuffer; type: string }>();
let cacheBytes = 0;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

function target(p: string): { url: URL; liquipedia: boolean } | null {
  if (p.startsWith("/") && !p.startsWith("//")) {
    // Старый контракт Liquipedia: только его публичные пути картинок.
    const path = legacyLiquipediaPath(p);
    if (!path) return null;
    return { url: new URL(`https://liquipedia.net${path}`), liquipedia: true };
  }
  const url = externalImageUrl(p);
  return url ? { url, liquipedia: url.hostname === "liquipedia.net" } : null;
}

/**
 * Не даём fetch silently следовать redirect на другой хост. Безопасный
 * same-host redirect допускаем, а cross-host/HTTP/credential redirect обрезаем.
 */
async function fetchImage(url: URL, headers: Record<string, string>): Promise<Response | null> {
  let current = url;
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await fetch(current, {
      headers,
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    }).catch(() => null);
    if (!response) return null;
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    if (!location) return null;
    try {
      const next = externalImageUrl(new URL(location, current).toString());
      // Даже redirect внутри allowlist не должен менять trusted host.
      if (!next || next.hostname !== current.hostname) return null;
      current = next;
    } catch {
      return null;
    }
  }
  return null;
}

/** Публичные логотипы/фото: долгий кэш, чтобы не нагружать источники. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams.get("p") ?? "";
  const destination = target(p);
  if (!destination) return new Response(null, { status: 400 });
  const { url, liquipedia } = destination;
  const key = url.toString();
  let hit = cache.get(key);
  if (!hit) {
    const headers: Record<string, string> = { "User-Agent": liquipedia ? LIQUIPEDIA_UA : UA };
    if (url.hostname === "static.flashscore.com") headers.Referer = "https://www.flashscorekz.com/";
    const r = await fetchImage(url, headers);
    if (!r?.ok) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    const type = (r.headers.get("content-type") ?? "").split(";", 1)[0].toLowerCase();
    if (!type.startsWith("image/")) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    const declaredSize = Number(r.headers.get("content-length") ?? 0);
    if (declaredSize > MAX_IMAGE_BYTES) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    let body: ArrayBuffer;
    try {
      body = await r.arrayBuffer();
    } catch {
      return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    }
    if (body.byteLength > MAX_IMAGE_BYTES) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
    hit = { body, type };
    if (cache.size >= 800 || cacheBytes + body.byteLength > MAX_CACHE_BYTES) {
      cache.clear();
      cacheBytes = 0;
    }
    cache.set(key, hit);
    cacheBytes += body.byteLength;
  }
  return new Response(hit.body, {
    headers: {
      "Content-Type": hit.type,
      "Cache-Control": "public, max-age=2592000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
