import { runDailyExpressGeneration, type DailyExpressTarget } from "@/lib/engine";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

function respond(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function generate(req: Request, scheduled: boolean): Promise<Response> {
  if (!authorized(req)) return respond({ ok: false, error: "unauthorized" }, 401);

  let dryRun = false;
  let target: DailyExpressTarget = "tomorrow";
  let force = false;
  if (!scheduled) {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return respond({ ok: false, error: "invalid JSON" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return respond({ ok: false, error: "JSON object required" }, 400);
    }
    const input = body as Record<string, unknown>;
    const dryRunInput = input.dryRun === undefined ? true : input.dryRun;
    const forceInput = input.force === undefined ? false : input.force;
    if (typeof dryRunInput !== "boolean" || typeof forceInput !== "boolean") {
      return respond({ ok: false, error: "dryRun and force must be boolean" }, 400);
    }
    dryRun = dryRunInput;
    force = forceInput;
    target = input.target === undefined ? "tomorrow" : input.target as DailyExpressTarget;
    if (target !== "today" && target !== "tomorrow") {
      return respond({ ok: false, error: "target must be today or tomorrow" }, 400);
    }
  }

  try {
    // GET is used only by Vercel cron: it always applies tomorrow's batch in
    // the daily window. Manual POST can inspect either day before applying.
    const result = await runDailyExpressGeneration(dryRun, undefined, target, force);
    return respond(result, !dryRun && !result.ok ? 409 : 200);
  } catch (error) {
    return respond({ ok: false, error: String(error).slice(0, 300) }, 500);
  }
}

export async function GET(req: Request): Promise<Response> {
  return generate(req, true);
}

export async function POST(req: Request): Promise<Response> {
  return generate(req, false);
}
