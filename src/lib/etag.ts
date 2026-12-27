import { createHash } from "crypto";

/** ETag из тела ответа (md5), в кавычках по RFC 7232. */
export function etagFor(body: string): string {
  return `"${createHash("md5").update(body).digest("hex")}"`;
}

/** Совпадает ли If-None-Match (список, слабый тег W/ или *) с нашим ETag. */
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .includes(etag);
}

/** Cache-Control по статусу события: live — коротко, finished — долго. */
export function eventCacheControl(state: string): string {
  if (state === "in") return "public, s-maxage=15, stale-while-revalidate=30";
  if (state === "post") return "public, s-maxage=3600, stale-while-revalidate=86400";
  return "public, s-maxage=300, stale-while-revalidate=600";
}

/** TTL кэша event_snapshots по статусу (мс). */
export function eventSnapshotTtlMs(state: string): number {
  if (state === "in") return 15_000;
  if (state === "post") return 3_600_000;
  return 300_000;
}

/** Живые расчёты не должны скрываться HTTP/CDN-кэшем между polling. */
export const SNAPSHOT_CACHE_CONTROL = "no-store";
