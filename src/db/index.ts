import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

// Unpooled-эндпоинт Neon ходит напрямую в Postgres, а не через PgBouncer:
// пул Neon + подготовленные запросы node-postgres даёт ошибки соединения.
// Интеграция Vercel кладёт обе переменные, поэтому для Neon предпочитаем unpooled;
// для других провайдеров (Supabase и т.п.) берём DATABASE_URL.
const unpooled = process.env.DATABASE_URL_UNPOOLED;
const databaseUrl =
  (unpooled && /neon\.tech/i.test(unpooled) ? unpooled : undefined) ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL;
// В serverless-рантайме sslmode=require трактуется как verify-full и падает
// на проверке сертификата Neon. Для удалённой БД явно разрешаем TLS без жёсткой
// проверки сертификата (шифрование остаётся включённым).
const useSsl = databaseUrl ? /neon\.tech|sslmode=/i.test(databaseUrl) : false;

export const hasDb = Boolean(databaseUrl);

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool: Pool | null = databaseUrl
  ? (globalForDb.__arenaNextJsPostgresqlPool ??
    new Pool({
      connectionString: databaseUrl,
      // Session pooler Supabase/Neon: всего ~15 клиентов на проект.
      // Пул 5 (и даже 2) на каждый экземпляр serverless быстро исчерпывает лимит (EMAXCONNSESSION),
      // поэтому на экземпляр максимум 1 соединение.
      max: 1,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      // Мёртвая БД не должна вешать функцию до таймаута Vercel: падаем
      // и переходим на память (см. boot() в engine.ts).
      // Neon может просыпаться дольше 8 с: даём 15 с
      connectionTimeoutMillis: 15_000,
      // Долгий запрос не должен держать единственное соединение пула: падаем за 10 с
      query_timeout: 10_000,
      // Освобождаем простаивающие соединения быстро, чтобы не держать слоты пула
      idleTimeoutMillis: 3_000,
    }))
  : null;

// Neon закрывает простаивающие соединения; без обработчика это роняет весь процесс
if (pool && !pool.listenerCount("error")) pool.on("error", (e) => console.error("[прогноз] соединение с БД:", e.message));

if (pool && process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = (pool ? drizzle(pool) : null) as unknown as NodePgDatabase;
