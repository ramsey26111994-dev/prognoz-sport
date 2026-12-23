import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EventAnalytics } from "@/components/EventAnalytics";
import { getMatch } from "@/lib/engine";

type P = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const m = await getMatch(decodeURIComponent((await params).id), 0);
  return { title: m ? `${m.ev.home} — ${m.ev.away}` : "Матч не найден" };
}

export default async function Page({ params }: P) {
  const id = decodeURIComponent((await params).id);
  const m = await getMatch(id, 450);
  if (!m) notFound();
  return <EventAnalytics key={id} id={id} initial={m} />;
}
