import { getSnapshot, refreshLive } from "@/lib/engine";

export const dynamic = "force-dynamic";
let lastForce = 0;

export async function GET(req: Request) {
  if (new URL(req.url).searchParams.has("fresh") && Date.now() - lastForce > 20_000) {
    lastForce = Date.now();
    await Promise.race([refreshLive().catch(() => {}), new Promise((r) => setTimeout(r, 12_000))]);
  }
  return Response.json(await getSnapshot(), { headers: { "Cache-Control": "no-store" } });
}
