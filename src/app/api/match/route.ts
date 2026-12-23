import { getMatch } from "@/lib/engine";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const m = await getMatch(id, 15_000);
  return m ? Response.json(m, { headers: { "Cache-Control": "no-store" } }) : Response.json({ error: "not found" }, { status: 404 });
}
