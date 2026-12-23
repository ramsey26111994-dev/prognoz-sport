import { eq, inArray, lt } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { sourceCache } from "@/db/schema";
import type { CheckStatus, SourceCheck } from "./types";

/**
 * Кэш ответов внешних источников. Успешный ответ живёт в БД и доступен всем экземплярам функции,
 * отказ (403, 404, лимит) тоже запоминается, чтобы не стучаться в закрытую дверь при каждом обновлении.
 */
type Entry = { until: number; v?: unknown; err?: CheckStatus };

const g = globalThis as typeof globalThis & { __prognozSrc?: { mem: Map<string, Entry>; jobs: Map<string, Promise<Entry>> } };
const C = (g.__prognozSrc ??= { mem: new Map(), jobs: new Map() });
const MEM_LIMIT = 4000;

export class SourceError extends Error {
  constructor(public status: CheckStatus) {
    super(`источник недоступен: ${status}`);
  }
}

/** Приводит ошибку сети к статусу, который можно показать человеку. */
export function statusOf(e: unknown): CheckStatus {
  if (e instanceof SourceError) return e.status;
  const code = String(e).match(/HTTP (\d{3})/)?.[1];
  if (code === "429") return "rate";
  if (code === "403" || code === "401" || code === "202") return "403";
  if (code === "404") return "404";
  return "error";
}

function remember(key: string, e: Entry) {
  if (C.mem.size > MEM_LIMIT) for (const k of [...C.mem.keys()].slice(0, MEM_LIMIT / 4)) C.mem.delete(k);
  C.mem.set(key, e);
  return e;
}

async function load(key: string): Promise<Entry | null> {
  const hit = C.mem.get(key);
  if (hit) return hit.until > Date.now() ? hit : null;
  if (!hasDb) return null;
  const row = (await db.select().from(sourceCache).where(eq(sourceCache.key, key)).limit(1).catch(() => []))[0];
  if (!row || +row.expires < Date.now()) return null;
  return remember(key, { until: +row.expires, ...(row.value as object) });
}

/** Одним запросом поднимает из БД сразу пачку ключей, чтобы не ходить туда за каждым матчем отдельно. */
export async function warm(keys: string[]) {
  const need = keys.filter((k) => !C.mem.has(k));
  if (!hasDb || !need.length) return;
  const rows = await db.select().from(sourceCache).where(inArray(sourceCache.key, need)).catch(() => []);
  for (const r of rows) if (+r.expires > Date.now()) remember(r.key, { until: +r.expires, ...(r.value as object) });
}

/** Возвращает значение из кэша либо запрашивает его. ttl может зависеть от самого ответа. */
export async function persisted<T>(key: string, ttl: number | ((v: T) => number), fn: () => Promise<T>, failTtl = 30 * 60_000): Promise<T> {
  let e = await load(key);
  if (!e) {
    let job = C.jobs.get(key);
    if (!job) {
      job = (async (): Promise<Entry> => {
        let next: Entry;
        try {
          const v = await fn();
          next = { until: Date.now() + (typeof ttl === "function" ? ttl(v) : ttl), v };
        } catch (err) {
          next = { until: Date.now() + failTtl, err: statusOf(err) };
        }
        remember(key, next);
        if (hasDb) {
          const value = next.err ? { err: next.err } : { v: next.v ?? null };
          const expires = new Date(next.until);
          await db
            .insert(sourceCache)
            .values({ key, value, expires })
            .onConflictDoUpdate({ target: sourceCache.key, set: { value, expires } })
            .catch(() => {});
        }
        return next;
      })().finally(() => C.jobs.delete(key));
      C.jobs.set(key, job);
    }
    e = await job;
  }
  if (!e) throw new SourceError("error");
  if (e.err) throw new SourceError(e.err);
  return e.v as T;
}

export async function pruneCache() {
  for (const [k, e] of C.mem) if (e.until < Date.now()) C.mem.delete(k);
  if (hasDb) await db.delete(sourceCache).where(lt(sourceCache.expires, new Date())).catch(() => {});
}

/** Обращается к источнику и записывает, чем это закончилось. */
export async function check<T>(list: SourceCheck[], name: string, fn: () => Promise<T | null>, has: (v: T) => boolean = Boolean): Promise<T | null> {
  try {
    const v = await fn();
    const ok = v != null && has(v);
    list.push({ name, status: ok ? "ok" : "empty" });
    return ok ? v : null;
  } catch (e) {
    list.push({ name, status: statusOf(e) });
    return null;
  }
}
