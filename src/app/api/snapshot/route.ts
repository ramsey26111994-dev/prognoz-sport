import { after } from "next/server";
import { SERVERLESS, backgroundPass, getSnapshot, refreshLive } from "@/lib/engine";
import { SNAPSHOT_CACHE_CONTROL, etagFor, ifNoneMatchMatches } from "@/lib/etag";

export const dynamic = "force-dynamic";
/** Ответ уходит сразу, остаток времени нужен фоновому проходу в after(). */
export const maxDuration = 90;
let lastForce = 0;

function respond(body: string, etag: string, req: Request, fresh = false) {
  const cacheControl = fresh ? "no-store" : SNAPSHOT_CACHE_CONTROL;
  // fresh — это явный запрос пользователя на пересчёт, а не условный опрос.
  if (!fresh && ifNoneMatchMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": cacheControl } });
  }
  return new Response(body, {
    headers: { "Content-Type": "application/json", ETag: etag, "Cache-Control": cacheControl },
  });
}

export async function GET(req: Request) {
  if (SERVERLESS) after(() => backgroundPass());
  const fresh = new URL(req.url).searchParams.has("fresh");
  if (fresh) {
    if (Date.now() - lastForce > 20_000) {
      lastForce = Date.now();
      await Promise.race([refreshLive().catch(() => {}), new Promise((r) => setTimeout(r, 12_000))]);
    }
    // Даже при троттлинге внешних запросов снапшот пересобираем: иначе кнопка
    // «Обновить» могла бы вернуть старый кэш и старые дневные счётчики.
    const body = JSON.stringify(await getSnapshot(false, true));
    return respond(body, etagFor(body), req, true);
  }
  // Внутренний кэш getSnapshot ограничивает частоту пересборки снимка;
  // внешний HTTP/CDN-кэш не должен скрывать новые результаты расчёта.
  const body = JSON.stringify(await getSnapshot());
  return respond(body, etagFor(body), req);
}
