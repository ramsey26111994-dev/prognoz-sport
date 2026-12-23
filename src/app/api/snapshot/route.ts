import { after } from "next/server";
import { SERVERLESS, backgroundPass, getSnapshot, refreshLive } from "@/lib/engine";

export const dynamic = "force-dynamic";
/** Ответ уходит сразу, остаток времени нужен фоновому проходу в after(). */
export const maxDuration = 90;
let lastForce = 0;

export async function GET(req: Request) {
  if (SERVERLESS) after(() => backgroundPass());
  if (new URL(req.url).searchParams.has("fresh") && Date.now() - lastForce > 20_000) {
    lastForce = Date.now();
    await Promise.race([refreshLive().catch(() => {}), new Promise((r) => setTimeout(r, 12_000))]);
  }
  return Response.json(await getSnapshot(), { headers: { "Cache-Control": "no-store" } });
}
