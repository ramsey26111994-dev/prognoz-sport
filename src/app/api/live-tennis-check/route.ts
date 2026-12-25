import { checkLiveTennisApi } from "@/lib/livetennisapi";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Protected, key-safe health check used by the LiveTennisAPI GitHub workflow. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const result = await checkLiveTennisApi();
  const status = result.ok ? 200 : result.configured ? 502 : 503;
  return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
}
