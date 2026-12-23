import { runCronCycle } from "@/lib/engine";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${secret}`) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
  }
  const res = await runCronCycle();
  return Response.json(res, { headers: { "Cache-Control": "no-store" } });
}
