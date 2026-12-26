import { runExpressReplacement } from "@/lib/engine";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Разовое исключение по запросу владельца; глобальный EXPRESS_MIN_P не меняется.
const ONE_TIME_MIN_LEG_P = 0.65;

export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const dryRun = body && typeof body === "object" && "dryRun" in body ? (body as { dryRun?: unknown }).dryRun : true;
  if (typeof dryRun !== "boolean") {
    return Response.json({ ok: false, error: "dryRun must be boolean" }, { status: 400 });
  }
  const minLegP = body && typeof body === "object" && "minLegP" in body ? (body as { minLegP?: unknown }).minLegP : undefined;
  if (minLegP !== ONE_TIME_MIN_LEG_P) {
    return Response.json({ ok: false, error: "This one-time operation requires minLegP=0.65" }, { status: 400 });
  }
  try {
    const result = await runExpressReplacement(dryRun, minLegP);
    return Response.json(result, { status: result.ok ? 200 : 409, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return Response.json({ ok: false, error: String(e).slice(0, 300) }, { status: 500 });
  }
}
