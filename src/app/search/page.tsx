import type { Metadata } from "next";
import { SearchFeed } from "@/components/SearchFeed";

export const metadata: Metadata = {
  title: "Поиск матчей",
  description: "Поиск событий по командам, лигам и турнирам на сайте ПРОГНОЗ.",
};

type PageProps = {
  searchParams: Promise<{ q?: string | string[] }>;
};

export default async function Page({ searchParams }: PageProps) {
  const params = await searchParams;
  const value = Array.isArray(params.q) ? params.q[0] : params.q;
  const query = (value ?? "").trim().slice(0, 80);
  return <SearchFeed key={query} initialQuery={query} />;
}
