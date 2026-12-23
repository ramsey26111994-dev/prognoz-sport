import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;

export const hasDb = Boolean(databaseUrl);

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool: Pool | null = databaseUrl
  ? (globalForDb.__arenaNextJsPostgresqlPool ??
    new Pool({
      connectionString: databaseUrl,
      max: 5,
      // Мёртвая БД не должна вешать функцию до таймаута Vercel: падаем за 5 с
      // и переходим на память (см. boot() в engine.ts).
      // Neon может просыпаться дольше 5 с: даём 8 с, дальше работаем в памяти
      connectionTimeoutMillis: 8000,
      idleTimeoutMillis: 10_000,
    }))
  : null;

// Neon закрывает простаивающие соединения; без обработчика это роняет весь процесс
if (pool && !pool.listenerCount("error")) pool.on("error", (e) => console.error("[прогноз] соединение с БД:", e.message));

if (pool && process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = (pool ? drizzle(pool) : null) as unknown as NodePgDatabase;
