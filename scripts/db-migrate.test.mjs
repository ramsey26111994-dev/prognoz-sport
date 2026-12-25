#!/usr/bin/env node
// Тест scripts/db-migrate.mjs на двух настоящих Postgres, поднятых прямо здесь:
// копия структуры приложения + данные → перенос → сверка. Никуда в сеть не ходит.
//   node scripts/db-migrate.test.mjs            (нужен npm i embedded-postgres, необязательная зависимость)
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const load = async (name) => {
  const candidates = [
    new URL(`./node_modules/${name}/dist/index.js`, import.meta.url),
    new URL(`../node_modules/${name}/dist/index.js`, import.meta.url),
    ...String(process.env.MIGRATE_TEST_NODE_PATH ?? "")
      .split(":")
      .filter(Boolean)
      .map((d) => pathToFileURL(`${d}/${name}/dist/index.js`)),
  ];
  for (const c of candidates) {
    try {
      return (await import(c.href)).default;
    } catch {
      // пробуем следующий путь
    }
  }
  throw new Error(`не найден пакет ${name}: npm i --no-save embedded-postgres`);
};
const EmbeddedPostgres = await load("embedded-postgres");
const pg = (await import("pg")).default;
const PORT = { a: 55460, b: 55461, c: 55462 };
const { migrate, sync, counts, parseUrl, assertSafe, schemaDiff, introspect, TABLES, ident, safeUrlLine, passwordHints, passwordVariants, reportLines } = await import("./db-migrate.mjs");

let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e?.message ?? e).split("\n").join("\n     ")}`);
  }
};

// ---------- разбор строк подключения ----------

await test("пароль в квадратных скобках не ломает разбор URL", () => {
  const u = parseUrl("postgresql://postgres.ref:[abc123XYZ@aws-1-eu-west-1.pooler.supabase.com:5432/postgres");
  assert.deepEqual([u.user, u.password, u.host, u.port, u.database], ["postgres.ref", "[abc123XYZ", "aws-1-eu-west-1.pooler.supabase.com", 5432, "postgres"]);
});
await test("обычная строка Aiven", () => {
  const u = parseUrl("postgres://avnadmin:[AVNS_x@prognoz-1.a.aivencloud.com:22862/defaultdb?sslmode=require");
  assert.deepEqual([u.user, u.password, u.host, u.port, u.database, u.sslmode], ["avnadmin", "[AVNS_x", "prognoz-1.a.aivencloud.com", 22862, "defaultdb", "require"]);
});
await test("спецсимволы, %XX, закодированный @ в пароле, порт в параметрах", () => {
  const u = parseUrl("postgresql://avnadmin:p%40ss%2Fw%3Ard@db.example.org/defaultdb?sslmode=require&port=26257");
  assert.deepEqual([u.password, u.host, u.port], ["p@ss/w:rd", "db.example.org", 26257]);
  const v = parseUrl("postgres://u:a@b@c.d.e:5432/x");
  assert.deepEqual([v.password, v.host], ["a@b", "c.d.e"]);
});
await test("защиты: Supabase как цель, 6543 в источнике и в цели, одна база", () => {
  const a = "postgres://u:p@a.example.org:5432/db";
  assert.throws(() => assertSafe(a, "postgresql://postgres.x:p@aws-1-eu-west-1.pooler.supabase.com:5432/postgres"), /Supabase/);
  assert.throws(() => assertSafe(a, "postgres://u:p@db.x.supabase.co:5432/postgres"), /Supabase/);
  assert.throws(() => assertSafe("postgres://u:p@x.example.org:6543/db", a), /6543/);
  assert.throws(() => assertSafe(a, "postgres://u:p@y.example.org:6543/db"), /6543/);
  assert.throws(() => assertSafe(a, "postgres://other:q@a.example.org:5432/db"), /одна и та же/);
  assert.doesNotThrow(() => assertSafe(a, "postgres://other:q@a.example.org:5432/other_db"));
  assert.doesNotThrow(() => assertSafe("postgres://u:p@aws-1-eu-west-1.pooler.supabase.com:5432/postgres", "postgres://u:p@pg-1.a.aivencloud.com:22862/defaultdb?sslmode=require"));
});

// ---------- строка подключения без пароля: то, что можно показать в открытом журнале ----------

await test("строка источника и приметы пароля: пароля в выводе нет", () => {
  const supa = "postgresql://postgres.abcdefghij1234567890:[s3cr3t]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require";
  assert.equal(safeUrlLine(supa), "хост aws-1-eu-west-1.pooler.supabase.com, порт 5432, база postgres, пользователь postgres.<номер проекта>, sslmode require");
  assert.equal(safeUrlLine("postgres://postgres:s3cr3t@db.example.org:5432/postgres"), "хост не распознан (14 символов), порт 5432, база postgres, пользователь postgres (без номера проекта), sslmode не указан");
  const brackets = passwordHints("[s3cr3t]");
  assert.ok(brackets.some((h) => /квадратные скобки/.test(h)), brackets.join("; "));
  assert.ok(passwordHints("[YOUR-PASSWORD]").some((h) => /заглушк/.test(h)));
  assert.ok(!passwordHints("пароль1").some((h) => /заглушк/.test(h)), "настоящий пароль не должен считаться заглушкой");
  assert.ok(passwordHints("ab cd").some((h) => /пробел/.test(h)));
  assert.ok(passwordHints("").some((h) => /пустой/.test(h)));
  assert.deepEqual(passwordHints("обычныйПароль1"), ["скобок, пробелов и заглушек в пароле нет"]);
  const shown = [safeUrlLine(supa), safeUrlLine("postgres://s3cr3t:s3cr3t@password-host.example.com:5432/s3cr3t"), ...brackets, ...passwordHints("s3cr3t%41")].join("\n");
  assert.ok(!shown.includes("s3cr3t"), `пароль в выводе:\n${shown}`);
});

await test("пароль можно прочесть из строки и иначе: скобки [ ], пробелы, %-последовательности", () => {
  assert.deepEqual(passwordVariants("postgres://u:[pw]@h:5432/db").map((v) => v.password), ["[pw]", "pw"]);
  assert.deepEqual(passwordVariants("postgres://u:p%41w@h:5432/db").map((v) => v.password), ["pAw", "p%41w"]);
  assert.equal(passwordVariants("postgres://u:pw@h:5432/db").length, 1);
  assert.equal(passwordVariants("postgres://u: pw @h:5432/db").map((v) => v.password).join("|"), " pw |pw");
});

// ---------- два настоящих Postgres ----------

const base = mkdtempSync(join(tmpdir(), "migrate-test-"));
const servers = [];
const quiet = { onLog: () => {}, onError: () => {} };
const start = async (dir, port, extra = {}) => {
  const s = new EmbeddedPostgres({ ...quiet, databaseDir: join(base, dir), user: "postgres", password: "localpw", port, persistent: false, initdbFlags: ["--locale=C.UTF-8"], ...extra });
  await s.initialise();
  await s.start();
  servers.push(s);
  return s;
};
const url = (port, db) => `postgres://postgres:localpw@127.0.0.1:${port}/${db}?sslmode=disable`;
const urlPw = (port, db, password) => `postgres://postgres:${password}@127.0.0.1:${port}/${db}?sslmode=disable`;
const connect = async (port, db) => {
  const c = new pg.Client({ connectionString: url(port, db) });
  await c.connect();
  return c;
};

// Структура ровно такая, какой её создаёт приложение (ensureSchema в src/lib/engine.ts)
const APP_SCHEMA = `
    CREATE TABLE IF NOT EXISTS predictions (
      id serial PRIMARY KEY, event_key text NOT NULL CONSTRAINT predictions_event_key_unique UNIQUE, kind text NOT NULL, cat text NOT NULL, sport text NOT NULL,
      league text NOT NULL, home text NOT NULL, away text NOT NULL, home_logo text, away_logo text, commence timestamptz NOT NULL, pick jsonb NOT NULL,
      market text NOT NULL, probability real NOT NULL, odds real, close_odds real, published boolean NOT NULL, retro boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'pending', score_home integer, score_away integer, settled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE predictions ADD COLUMN IF NOT EXISTS close_odds real;
    CREATE TABLE IF NOT EXISTS adjustments (
      id serial PRIMARY KEY, event_key text NOT NULL, label text NOT NULL, score text NOT NULL, component text NOT NULL, old_value real NOT NULL,
      new_value real NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS events_cache (
      key text PRIMARY KEY, commence timestamptz NOT NULL, payload jsonb NOT NULL, enrich jsonb, detail jsonb, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS events_cache_commence_idx ON events_cache (commence);
    CREATE INDEX IF NOT EXISTS predictions_commence_idx ON predictions (commence);
    CREATE INDEX IF NOT EXISTS adjustments_created_at_idx ON adjustments (created_at);
    CREATE TABLE IF NOT EXISTS expresses (
      id text PRIMARY KEY, day integer NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS source_cache (key text PRIMARY KEY, value jsonb NOT NULL, expires timestamptz NOT NULL);
    CREATE TABLE IF NOT EXISTS event_snapshots (event_id text PRIMARY KEY, status text NOT NULL, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS visits (
      day integer NOT NULL, ip_hash text NOT NULL, views integer NOT NULL DEFAULT 1,
      first_seen timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (day, ip_hash));
    CREATE INDEX IF NOT EXISTS visits_day_idx ON visits (day);
`;
// Как в проекте Supabase: лишнее расширение, свой тип и своё представление в public
const SUPABASE_NOISE = `
  create extension if not exists pgcrypto;
  create type public.supa_auth_factor_type as enum ('totp','webauthn');
  create view public.everything as select 'view' as kind union all select 'seq' union all select 'table';
`;

const PORT_A = PORT.a;
const PORT_B = PORT.b;
let A;
let B;
let C;
try {
  A = await start("a", PORT_A);
  B = await start("b", PORT_B);
  C = await start("c", PORT.c);
} catch (e) {
  console.log(`FAIL не удалось поднять локальный Postgres: ${String(e?.message ?? e).split("\n")[0]}`);
  process.exit(1);
}

const seed = async (c) => {
  await c.query(APP_SCHEMA);
  await c.query(SUPABASE_NOISE);
  await c.query(`insert into predictions (event_key, kind, cat, sport, league, home, away, home_logo, away_logo, commence, pick, market, probability, odds, close_odds, published, retro, status, score_home, score_away, settled_at)
    select 'ev-' || g, 'main', (array['football','tennis','basketball'])[1 + g % 3], 's', 'Лига «№' || g || '»', 'Хозяева, ' || g, 'Гости "x" ' || g,
           case when g % 2 = 0 then 'https://l/' || g || '.png' end, null,
           timestamptz '2026-12-20 10:00:00+03' + g * interval '7 minutes',
           jsonb_build_object('sel', 'П1', 'p', 0.5 + g / 1000.0, 'score', jsonb_build_array(g % 3, (g + 1) % 3), 'why', 'строка с \\n и ''кавычкой'''),
           'win', 0.512345, case when g % 5 = 0 then null else 1.85 + g / 100.0 end, 1.8, g % 4 <> 0, g % 7 = 0,
           (array['pending','won','lost'])[1 + g % 3], case when g % 3 = 0 then null else g % 5 end, case when g % 3 = 0 then null else g % 2 end,
           case when g % 3 = 0 then null else now() end
    from generate_series(1, 1234) g`);
  await c.query(`select setval(pg_get_serial_sequence('predictions','id'), 1500, true)`);
  await c.query(`insert into adjustments (event_key, label, score, component, old_value, new_value, reason) select 'ev-' || g, 'L', 'S', 'c', 0.1, 0.2, 'причина ' || g from generate_series(1, 40) g`);
  await c.query(`insert into meta (key, value) values ('model_v6', '{"thr":0.65,"learned":{"trainedCount":203}}'), ('sync', '{"s":1,"e":2}')`);
  await c.query(`insert into events_cache (key, commence, payload, enrich, detail) select 'ev-' || g, now() + g * interval '1 hour', jsonb_build_object('hs', g % 4, 'state', 'pre'), case when g % 3 = 0 then null else '{"h2h":[]}'::jsonb end, null from generate_series(1, 900) g`);
  await c.query(`insert into expresses (id, day, payload, status) values ('e1', 207, '{"legs":[1,2,3]}', 'pending'), ('e2', 206, '{"legs":[]}', 'won')`);
  await c.query(`insert into event_snapshots (event_id, status, payload) select 'ev-' || g, 'pre', jsonb_build_object('ev', jsonb_build_object('id', g)) from generate_series(1, 50) g`);
  await c.query(`insert into source_cache (key, value, expires) values ('k1', '[1,2,3]', now() + interval '1 day')`);
  await c.query(`insert into visits (day, ip_hash, views) select 207, md5(g::text), g from generate_series(1, 70) g`);
  // пустая таблица (ещё не было ни одного посещения)
  await c.query(`delete from visits`);
  await c.query(`select setval(pg_get_serial_sequence('adjustments','id'), 40, true)`);
  // уникальный индекс (не ограничение) и повторяющееся значение в данных: вставить нельзя, индекс создаётся после загрузки
  await c.query(`create unique index predictions_league_home_uq on predictions (league, home) where cat = 'football' and home is not null and home <> ''`);
  // сирота: удалили последний прогноз, счётчик остался впереди; и последовательность, из которой ещё ни разу не брали значение
  await c.query(`create sequence public.visits_extra_seq as integer increment by 5 minvalue 5 start 5 cache 1`);
  await c.query(`alter sequence public.visits_extra_seq owned by public.visits.views`);
  await c.query(`select setval(pg_get_serial_sequence('predictions','id'), 1500, true)`);
};

const log = [];
const run = (srcRaw, dstRaw) => migrate({ srcRaw, dstRaw, log: (s) => log.push(s) });

let report;
const extras = [];
const srcC = await connect(PORT_A, "postgres");
await seed(srcC);

await test("перенос: все таблицы, суммы и последовательности совпали, структура без отличий", async () => {
  report = await run(url(PORT_A, "postgres"), url(PORT_B, "postgres"));
  assert.equal(report.ok, true, log.join("\n"));
  assert.deepEqual(Object.keys(report.tables).sort(), [...TABLES].sort());
  assert.deepEqual(report.tables.predictions, { source: 1234, target: 1234, same: true });
  assert.deepEqual(report.tables.visits, { source: 0, target: 0, same: true });
  assert.deepEqual(report.sequences.predictions_id_seq, { source: "1500", target: "1500", same: true });
  assert.equal(report.sequences.adjustments_id_seq.same, true);
  assert.deepEqual(report.sequences.visits_extra_seq, { source: "5", target: "5", same: true });
  assert.deepEqual(report.schemaDiff, []);
});

await test("данные в цели дословно те же (json, кавычки, кириллица, NULL, время)", async () => {
  const dstC = await connect(PORT_B, "postgres");
  try {
    const q = async (c) => (await c.query(`select event_key, league, away_logo, commence, pick::text as pick, odds, score_home from predictions order by id`)).rows;
    assert.deepEqual(await q(dstC), await q(srcC));
    assert.equal((await dstC.query(`select count(*)::int as n from events_cache`)).rows[0].n, 900);
    // следующий id в цели такой же, каким был бы в источнике
    const a = (await srcC.query(`select nextval(pg_get_serial_sequence('predictions','id'))::int as n`)).rows[0].n;
    const b = (await dstC.query(`select nextval(pg_get_serial_sequence('predictions','id'))::int as n`)).rows[0].n;
    assert.equal(a, 1501);
    assert.equal(b, 1501);
    // приложение умеет работать с новой базой: те же запросы, что и в коде сайта
    await dstC.query(APP_SCHEMA);
    await dstC.query(`insert into visits (day, ip_hash, views) values (1, 'h', 1) on conflict (day, ip_hash) do update set views = visits.views + 1`);
    await dstC.query(`insert into visits (day, ip_hash, views) values (1, 'h', 1) on conflict (day, ip_hash) do update set views = visits.views + 1`);
    assert.equal((await dstC.query(`select views from visits`)).rows[0].views, 2);
    const ins = (await dstC.query(`insert into predictions (event_key, kind, cat, sport, league, home, away, commence, pick, market, probability, published) values ('new-1','main','football','s','l','h','a', now(), '{}', 'win', 0.6, true) returning id`)).rows[0];
    assert.equal(ins.id, 1502);
    await dstC.query(`insert into meta (key, value) values ('pass', '{}') on conflict (key) do update set value = excluded.value, updated_at = now()`);
    // контрольная сумма считает строку: изменённая строка меняет её
    const t = { table_schema: "public", table_name: "meta", pkey: ["key"] };
    const cols = [{ attname: "key" }, { attname: "value" }, { attname: "updated_at" }];
    const h1 = await (await import("./db-migrate.mjs")).fingerprint(dstC, t, cols, t.pkey);
    await dstC.query(`update meta set value = '{"x":1}' where key = 'pass'`);
    const h2 = await (await import("./db-migrate.mjs")).fingerprint(dstC, t, cols, t.pkey);
    assert.notEqual(h1.hash, h2.hash);
  } finally {
    await dstC.end();
  }
});

await test("цель не пустая → отказ, в цели ничего не изменилось", async () => {
  const dstC = await connect(PORT_B, "postgres");
  const before = (await dstC.query(`select count(*)::int as n from predictions`)).rows[0].n;
  await dstC.end();
  await assert.rejects(() => run(url(PORT_A, "postgres"), url(PORT_B, "postgres")), /не пустая/);
  const again = await connect(PORT_B, "postgres");
  assert.equal((await again.query(`select count(*)::int as n from predictions`)).rows[0].n, before);
  await again.end();
});

await test("источник за время переноса не изменился (только чтение)", async () => {
  assert.equal((await srcC.query(`select count(*)::int as n from predictions`)).rows[0].n, 1234);
  const r = (await srcC.query(`select last_value::int as l from predictions_id_seq`)).rows[0].l;
  assert.equal(r, 1501, "nextval в предыдущем тесте увеличил счётчик источника ровно на 1");
});

await test("в источнике неизвестная таблица → отказ до записи в цель", async () => {
  const dstC = await connect(PORT_B, "postgres");
  await dstC.query(`drop schema public cascade; create schema public`);
  await dstC.end();
  await srcC.query(`create table public.stray_table (id int)`);
  await assert.rejects(() => run(url(PORT_A, "postgres"), url(PORT_B, "postgres")), /вне списка TABLES: stray_table/);
  await srcC.query(`drop table public.stray_table`);
  const c = await connect(PORT_B, "postgres");
  assert.equal((await c.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`)).rows[0].n, 0);
  await c.end();
});

const countPublic = async (port) => {
  const c = await connect(port, "postgres");
  try {
    return (await c.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`)).rows[0].n;
  } finally {
    await c.end();
  }
};
const resetPublic = async (port, sql = `drop schema public cascade; create schema public`) => {
  const c = await connect(port, "postgres");
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
};
const emptySrc = await connect(PORT_A, "postgres");
await emptySrc.query(`create database empty_src`);
await emptySrc.end();

await test("ошибка при загрузке (строка не проходит проверку таблицы) → цель остаётся пустой (откат)", async () => {
  await resetPublic(PORT_B);
  // Таблица adjustments в источнике испорчена так, что её данные не проходят её же ограничение CHECK:
  // ограничение добавлено как NOT VALID, существующие строки ему не соответствуют. Цель создаётся с обычным
  // ограничением, и загрузка должна упасть на середине, после уже вставленных 1000 строк.
  // большая таблица: 1040 строк, последняя пачка содержит строку, не проходящую ограничение
  const t = await connect(PORT_A, "postgres");
  await t.query(`insert into public.adjustments (event_key, label, score, component, old_value, new_value, reason) select 'big-' || g, 'L', 'S', 'c', 0.1, 0.2, 'r' from generate_series(1, 1000) g`);
  await t.query(`update public.adjustments set new_value = -1 where event_key = 'big-1000'`);
  await t.query(`alter table public.adjustments add constraint adjustments_n_positive check (new_value > 0) not valid`);
  await t.end();
  assert.equal((await srcC.query(`select count(*)::int as n from adjustments`)).rows[0].n, 1040);
  let err;
  try {
    await run(url(PORT_A, "postgres"), url(PORT_B, "postgres"));
  } catch (e) {
    err = e;
  }
  assert.match(String(err?.message), /запись в цель не удалась/);
  assert.equal(err?.cause?.code, "23514", String(err?.cause?.message));
  assert.equal(await countPublic(PORT_B), 0, "после отката в цели не должно остаться ни таблиц, ни последовательностей");
  // источник возвращаем в исходный вид
  const u = await connect(PORT_A, "postgres");
  await u.query(`alter table public.adjustments drop constraint adjustments_n_positive`);
  await u.query(`delete from public.adjustments where event_key like 'big-%'`);
  await u.query(`select setval(pg_get_serial_sequence('adjustments','id'), 41, true)`);
  await u.end();
  assert.equal(await countPublic(PORT_B), 0);
});

await test("исчезнувшие и вернувшиеся таблицы: часть таблиц отсутствует в источнике", async () => {
  await resetPublic(PORT_B);
  await srcC.query(`drop table public.source_cache`);
  const r = await run(url(PORT_A, "postgres"), url(PORT_B, "postgres"));
  assert.equal(r.ok, true, log.join("\n"));
  assert.equal(Object.keys(r.tables).length, 7);
  assert.ok(log.some((l) => l.includes("Таблиц нет в источнике") && l.includes("source_cache")));
  await srcC.query(`create table public.source_cache (key text PRIMARY KEY, value jsonb NOT NULL, expires timestamptz NOT NULL)`);
});

await test("перенос, когда приложение уже создало пустые таблицы в цели (ensureSchema) → отказ, данные целы", async () => {
  // целью служит третья, пустая база: B в этот момент уже заполнена предыдущим тестом
  const s = await connect(PORT_A, "postgres");
  await s.query(`create database target_like_aiven`);
  await s.end();
  const t = new pg.Client({ connectionString: url(PORT_A, "target_like_aiven") });
  await t.connect();
  await t.query(APP_SCHEMA);
  await t.query(`insert into meta (key, value) values ('x', '{}')`);
  const before = (await t.query(`select count(*)::int as n from meta`)).rows[0].n;
  await t.end();
  await assert.rejects(() => run(url(PORT_A, "postgres"), url(PORT_A, "target_like_aiven")), /не пустая/);
  const t2 = new pg.Client({ connectionString: url(PORT_A, "target_like_aiven") });
  await t2.connect();
  assert.equal((await t2.query(`select count(*)::int as n from meta`)).rows[0].n, before);
  await t2.query(`drop schema public cascade; create schema public`);
  await t2.end();
});

await test("источник без таблиц приложения → в цели пусто, отказ не нужен, отчёт пустой", async () => {
  await resetPublic(PORT_B);
  const r = await run(url(PORT_A, "empty_src"), url(PORT_B, "postgres"));
  assert.equal(r.ok, true);
  assert.deepEqual(r.tables, {});
  assert.equal(await countPublic(PORT_B), 0);
});

await test("schemaDiff замечает отличие, нарисованное вручную", async () => {
  const dstC = await connect(PORT_B, "postgres");
  await dstC.query(APP_SCHEMA);
  await dstC.query(`alter table predictions alter column status drop default; create index extra_idx on predictions (cat)`);
  const d = schemaDiff(await introspect(srcC), await introspect(dstC));
  assert.ok(d.some((x) => x.startsWith("столбец predictions.status: значение по умолчанию")), d.join("\n"));
  assert.ok(d.some((x) => x.includes("индекс: лишнее в цели") && x.includes("extra_idx")), d.join("\n"));
  assert.ok(!d.some((x) => x.includes("supa_auth_factor_type")), d.join("\n"));
  await dstC.end();
});

await test("пароль с [ ] и кавычкой, другой пользователь и другая база", async () => {
  await resetPublic(PORT_B);
  const pw = "[p@ss'w:rd 1";
  // пользователь с таким именем и база, которой он владеет, живут на отдельном сервере (PORT.c):
  // имя и пароль задаёт тест через параметры команды, поэтому в самом тесте нет ни одного ручного экранирования
  const srv = await connect(PORT.c, "postgres");
  const user = "u.ser";
  await srv.query(`drop database if exists pwd_check`);
  const has = await srv.query(`select 1 from pg_roles where rolname = $1`, [user]);
  if (has.rowCount) {
    await srv.query(`drop owned by "u.ser"`).catch(() => {});
    await srv.query(`drop role "u.ser"`);
  }
  const pwLiteral = "'" + pw.split("'").join("''") + "'";
  await srv.query(`create role "u.ser" login password ${pwLiteral}`);
  await srv.query(`create database pwd_check owner "u.ser"`);
  await srv.end();
  const ddl = { user };
  const raw = (password) => `postgres://${ddl.user}:${password}@127.0.0.1:${PORT.c}/pwd_check?sslmode=disable`;
  assert.equal(parseUrl(raw(pw)).password, pw);
  assert.equal(parseUrl(raw(encodeURIComponent(pw))).password, pw);
  assert.equal(parseUrl(raw(pw)).host, "127.0.0.1", "квадратная скобка в пароле не должна приниматься за IPv6-адрес");
  // символы # / ? : @ в не закодированном виде больше не ломают разбор: адрес и база находятся по последней @ и первому /
  const odd = parseUrl(`postgres://${ddl.user}:a#b/c?d:e@f@127.0.0.1:${PORT.c}/pwd_check?sslmode=disable`);
  assert.deepEqual([odd.password, odd.host, odd.port, odd.database, odd.sslmode], ["a#b/c?d:e@f", "127.0.0.1", PORT.c, "pwd_check", "disable"]);
  for (const bad of ["", "mysql://u:p@h:1/d", "postgres://u:p@h:1", "postgres://h:1/d", "postgres://:p@h:1/d", "postgres://u:p@/d", "postgres://u:p@h:1/", "postgres://u:p@h:1/?sslmode=require", "postgres://u:p@h:abc/d", "postgres://u:p@h:1/d?x=%E0%A4%A", "postgres://u:p@h:70000/d", "postgres://u:p@h:0/d"])
    assert.throws(() => parseUrl(bad), Error, `должна быть ошибка: ${bad}`);
  assert.equal(parseUrl("postgres://u:p@h:1/d?sslmode=require&application_name=x y").params.application_name, "x y");
  // так же работает и приложение сайта (src/db/index.ts передаёт строку в pg как connectionString)
  const app = new pg.Client({ connectionString: raw(pw), ssl: false });
  app.on("error", () => {});
  await app.connect();
  assert.equal((await app.query("select current_user as u")).rows[0].u, ddl.user);
  await app.end();
  for (const password of [pw, encodeURIComponent(pw)]) {
    const log = [];
    let r;
    try {
      r = await migrate({ srcRaw: url(PORT_A, "postgres"), dstRaw: raw(password), log: (x) => log.push(x) });
    } catch (e) {
      assert.fail(String(e?.message ?? e) + "\n" + log.join("\n"));
    }
    assert.equal(r.ok, true, log.join("\n"));
    assert.ok(!log.join("\n").includes("p@ss"), "пароль в журнале");
    const c = new pg.Client({ connectionString: raw(password), ssl: false });
    c.on("error", () => {});
    await c.connect();
    try {
      assert.equal((await c.query(`select count(*)::int as n from predictions`)).rows[0].n, 1234);
      assert.equal((await c.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`)).rows[0].n, 8, "все 8 таблиц в чужой схеме public");
      // и второй раз в уже заполненную базу — отказ
      await assert.rejects(() => migrate({ srcRaw: url(PORT_A, "postgres"), dstRaw: raw(password), log: () => {} }), /не пустая/);
    } finally {
      await c.query(`drop schema public cascade; create schema public`);
      await c.end();
    }
  }
});

await test("вывод командной строки: без CONFIRM, без переменных, неверная строка, пароль не попадает в вывод", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const script = fileURLToPath(new URL("./db-migrate.mjs", import.meta.url));
  const env = { PATH: process.env.PATH, NODE_PATH: String(process.env.NODE_PATH ?? "") };
  const summaryFile = `${base}/summary.md`;
  const reportFile = `${base}/report.md`;
  const plainFile = `${base}/plain.txt`;
  const runCli = (extra, args = []) => spawnSync(process.execPath, [script, ...args], { env: { ...env, GITHUB_STEP_SUMMARY: summaryFile, MIGRATE_SUMMARY_FILE: reportFile, MIGRATE_REPORT_FILE: plainFile, ...extra }, encoding: "utf8", timeout: 60_000 });
  const plain = () => (existsSync(plainFile) ? readFileSync(plainFile, "utf8") : "");
  const summary = () => (existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "");
  const reportText = () => (existsSync(reportFile) ? readFileSync(reportFile, "utf8") : "");
  const fresh = () => { for (const f of [summaryFile, reportFile, plainFile]) rmSync(f, { force: true }); };
  let r = runCli({});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /CONFIRM/);
  r = runCli({ CONFIRM: "yes" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /SOURCE_URL и TARGET_URL/);
  const secret = "SECRET-pw-987654";
  r = runCli({ CONFIRM: "yes", SOURCE_URL: `postgres://postgres:${secret}@127.0.0.1:${PORT_A}/postgres?sslmode=disable`, TARGET_URL: `postgres://postgres:${secret}@db.abcdefgh.supabase.co:5432/postgres` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Supabase/);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(secret), "пароль в выводе");
  r = runCli({ CONFIRM: "yes", SOURCE_URL: `postgres://postgres:${secret}@127.0.0.1:1/postgres?sslmode=disable`, TARGET_URL: `postgres://postgres:${secret}@127.0.0.1:2/postgres?sslmode=disable` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ОШИБКА/);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(secret), "пароль в выводе");
  // настоящий запуск командой: цель пустая → код 0, строка ГОТОВО и сводка для GitHub Actions
  await resetPublic(PORT_B);
  fresh();
  r = runCli({ CONFIRM: "yes", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: url(PORT_B, "postgres") });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /ГОТОВО/);
  assert.ok(!`${r.stdout}${r.stderr}`.includes("localpw"), "пароль в выводе");
  assert.match(summary(), /Перенос выполнен/);
  assert.match(summary(), /\| predictions \| 1234 \| 1234 \| да \|/);
  assert.equal(reportText(), summary(), "отчёт в файле тот же, что в сводке");
  assert.match(plain(), /^Перенос выполнен: данные перенесены и совпали\.$/m);
  assert.match(plain(), /^Последний шаг: готово$/m);
  assert.match(plain(), /^Таблицы: .*predictions 1234\/1234.*visits 0\/0/m);
  assert.ok(!plain().includes("localpw"), "пароль в отчёте");
  assert.ok(!summary().includes("localpw") && !reportText().includes("localpw"), "пароль в сводке");
  // повторный запуск в уже заполненную цель: код 1, шаг и причина названы, в сводке видно, что цель не тронута
  fresh();
  r = runCli({ CONFIRM: "yes", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: url(PORT_B, "postgres") });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ОШИБКА: .*не пустая/);
  assert.match(r.stderr, /Последний шаг: проверка, что целевая база пустая/);
  assert.match(summary(), /Перенос НЕ выполнен/);
  assert.match(summary(), /не начиналась/);
  assert.match(reportText(), /Последний шаг: проверка, что целевая база пустая/);
  assert.match(plain(), /^Перенос НЕ выполнен\.$/m);
  assert.match(plain(), /^Последний шаг: проверка, что целевая база пустая$/m);
  assert.match(plain(), /^Ошибка: .*не пустая/m);
  assert.match(plain(), /^Целевая база после запуска: не пустая/m);
  assert.ok(!`${summary()}${reportText()}${plain()}`.includes("localpw"), "пароль в сводке");
  // недоступная цель: причина и шаг названы, цель не тронута, пароль не напечатан
  fresh();
  r = runCli({ CONFIRM: "yes", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: `postgres://postgres:${secret}@127.0.0.1:2/postgres?sslmode=disable` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Последний шаг: соединение с целевой базой/);
  assert.match(r.stderr, /ECONNREFUSED/);
  assert.match(summary(), /Последний шаг: соединение с целевой базой/);
  assert.match(reportText(), /Последний шаг: соединение с целевой базой/);
  assert.match(plain(), /^Последний шаг: соединение с целевой базой$/m);
  assert.match(plain(), /^Ошибка: .*ECONNREFUSED/m);
  assert.match(plain(), /^Целевая база после запуска: проверить не удалось/m);
  assert.ok(!`${r.stdout}${r.stderr}${summary()}${reportText()}${plain()}`.includes(secret), "пароль в выводе");
  // --check: показывает, как поняты строки подключения, и не подключается никуда
  fresh();
  r = runCli({ CONFIRM: "yes", SOURCE_URL: `postgresql://u.ser:${secret}[x]@db-abcdefgh.supabase.co:5432/postgres?sslmode=require`, TARGET_URL: `postgres://avnadmin:${secret}@prognoz-x.a.aivencloud.com:22862/defaultdb?sslmode=require` }, ["--check"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SOURCE_URL: длина \d+, схема postgresql, хост db-abcdefgh\.supabase\.co, порт 5432, база postgres, пользователь есть, пароль есть, параметры: sslmode, перенос строки нет, пробелы нет, кавычки нет, разбор: да/);
  assert.match(r.stdout, /TARGET_URL: длина \d+, схема postgres, хост prognoz-x\.a\.aivencloud\.com, порт 22862, база defaultdb/);
  assert.match(plain(), /TARGET_URL: длина/);
  assert.ok(!`${r.stdout}${r.stderr}${summary()}${plain()}`.includes(secret), "пароль в выводе --check");
  // в GitHub Actions разбор строки дополнительно становится пометкой запуска — её видно через API
  fresh();
  r = runCli({ CONFIRM: "yes", GITHUB_ACTIONS: "true", SOURCE_URL: `postgresql://postgres.abcdefghij1234567890:[${secret}]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`, TARGET_URL: `postgres://avnadmin:${secret}@prognoz-x.a.aivencloud.com:22862/defaultdb?sslmode=require` }, ["--check"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^::notice title=Разбор строки подключения::SOURCE_URL, без пароля и содержимого полей: хост aws-1-eu-west-1\.pooler\.supabase\.com, порт 5432, база postgres, пользователь postgres\.<номер проекта>, sslmode require$/m);
  assert.match(r.stdout, /^::notice title=Разбор строки подключения::SOURCE_URL, пароль: весь пароль взят в квадратные скобки/m);
  assert.ok(!`${r.stdout}${r.stderr}${summary()}${plain()}`.includes(secret), "пароль в пометке запуска");
  fresh();
  r = runCli({ CONFIRM: "yes", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: url(PORT_B, "postgres") }, ["--check"]);
  assert.ok(!/::notice/.test(r.stdout), "вне GitHub Actions пометок быть не должно");
  // --counts: только чтение, показывает, сколько строк в источнике и в цели
  fresh();
  r = runCli({ CONFIRM: "yes", GITHUB_ACTIONS: "true", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: url(PORT_B, "postgres") }, ["--counts"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^::notice title=Что в базе сейчас::Источник \(Supabase\): строк по таблицам — predictions \d+/m);
  assert.match(r.stdout, /^::notice title=Что в базе сейчас::Цель \(Aiven\): прогнозы по состоянию — /m);
  assert.ok(!`${r.stdout}${r.stderr}${summary()}${plain()}`.includes("localpw"), "пароль в выводе --counts");
  // --sync: дописывает свежие строки источника и отчитывается об этом
  fresh();
  r = runCli({ CONFIRM: "yes", GITHUB_ACTIONS: "true", SOURCE_URL: url(PORT_A, "postgres"), TARGET_URL: url(PORT_B, "postgres") }, ["--sync"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(plain(), /^Досинхронизация выполнена: в цели теперь не меньше строк, чем в источнике\.$/m);
  assert.match(r.stdout, /^::notice title=Досинхронизация::/m);
  assert.ok(!`${r.stdout}${r.stderr}${summary()}${plain()}`.includes("localpw"), "пароль в выводе --sync");
});

await test("в секрете пароль в [скобках]: вход всё равно принимается, перенос идёт", async () => {
  await resetPublic(PORT_B);
  const before = log.length;
  const r = await migrate({ srcRaw: urlPw(PORT_A, "postgres", "[localpw]"), dstRaw: url(PORT_B, "postgres"), log: (s) => log.push(s) });
  assert.equal(r.ok, true, log.slice(before).join("\n"));
  assert.ok(log.slice(before).some((s) => /без квадратных скобок/.test(s)), log.slice(before).join("\n"));
  assert.deepEqual(r.tables.predictions, { source: 1234, target: 1234, same: true });
  assert.ok(!log.slice(before).join("\n").includes("localpw"), "пароль в журнале");
});

await test("неверный пароль источника: в отчёте приметы и подсказка, самого пароля нет", async () => {
  const secret = "NE-TOT-PAROL-1";
  const inTarget = await countPublic(PORT_B);
  let r;
  try {
    r = await migrate({ srcRaw: urlPw(PORT_A, "postgres", `[${secret}]`), dstRaw: url(PORT_B, "postgres"), log: () => {} });
    assert.fail("перенос с неверным паролем источника должен был отказать");
  } catch (e) {
    r = e.report;
  }
  assert.equal(r.ok, false);
  assert.equal(r.step, "соединение с источником");
  assert.equal(r.errorCode, "28P01");
  assert.match(String(r.sourceShape), /хост 127\.0\.0\.1, порт 55460, база postgres, пользователь postgres/);
  assert.ok((r.sourcePassword ?? []).some((h) => /квадратные скобки/.test(h)), (r.sourcePassword ?? []).join("; "));
  const lines = reportLines(r).join("\n");
  assert.match(lines, /Строка источника в секрете, без пароля: /);
  assert.match(lines, /Что делать: Supabase → Connect → Session pooler/);
  assert.ok(!`${lines}${r.error}`.includes(secret), `пароль в отчёте:\n${lines}`);
  assert.equal(await countPublic(PORT_B), inTarget, "в цель ничего не писали");
});

await test("досинхронизация: свежие строки источника дописаны в цель, счётчик цели не отстаёт", async () => {
  // источник всё это время живёт: в нём появляются новые строки
  await srcC.query(`insert into adjustments (event_key, label, score, component, old_value, new_value, reason) select 'new-' || g, 'L', 'S', 'c', 0.1, 0.2, 'новая строка ' || g from generate_series(1, 7) g`);
  const before = (await srcC.query(`select count(*)::int as n from public.adjustments`)).rows[0].n;
  const r = await sync({ srcRaw: url(PORT_A, "postgres"), dstRaw: url(PORT_B, "postgres"), log: (s) => log.push(s) });
  assert.equal(r.ok, true, JSON.stringify(r) + "\n" + log.slice(-20).join("\n"));
  assert.deepEqual(r.tables.adjustments, { source: before, target: before, same: true });
  assert.equal(r.tables.predictions.target, 1234);
  const dstC = await connect(PORT_B, "postgres");
  try {
    const seq = (await dstC.query("select last_value, is_called from public.adjustments_id_seq")).rows[0];
    const max = (await dstC.query("select max(id)::text as m from public.adjustments")).rows[0].m;
    assert.ok(BigInt(seq.last_value) >= BigInt(max), `счётчик цели ${seq.last_value} отстаёт от данных ${max}`);
    // повторный запуск ничего не портит
    const again = await sync({ srcRaw: url(PORT_A, "postgres"), dstRaw: url(PORT_B, "postgres"), log: () => {} });
    assert.equal(again.ok, true);
    assert.equal((await dstC.query("select count(*)::int as n from public.adjustments")).rows[0].n, before);
  } finally {
    await dstC.end();
  }
  assert.equal((await srcC.query(`select count(*)::int as n from public.adjustments`)).rows[0].n, before, "источник не изменился");
});

await test("досинхронизация отказывается, если в цели нет таблиц приложения", async () => {
  await resetPublic(PORT.c);
  await assert.rejects(
    () => sync({ srcRaw: url(PORT_A, "postgres"), dstRaw: url(PORT.c, "postgres"), log: () => {} }),
    /сначала нужен обычный перенос/,
  );
  assert.equal(await countPublic(PORT.c), 0, "в пустую цель ничего не записано");
});

await test("подсчёт строк понимает пароль в [скобках] так же, как перенос", async () => {
  const c = await counts(urlPw(PORT_A, "postgres", "[localpw]"));
  assert.equal(c.tables.predictions, 1234);
  assert.equal(c.maxId, "1234");
  assert.equal(Object.values(c.status).reduce((a, b) => a + b, 0), 1234);
});

await test("перенос в базу на другом сервере, и обратно из перенесённой базы", async () => {
  await resetPublic(PORT.c);
  const before = log.length;
  const r = await migrate({ srcRaw: url(PORT_A, "postgres"), dstRaw: url(PORT.c, "postgres"), log: (x) => log.push(x) });
  assert.equal(r.ok, true, log.slice(before).join("\n"));
  assert.deepEqual(Object.keys(r.tables).sort(), [...TABLES].sort());
  assert.equal(r.tables.predictions.source, r.tables.predictions.target);
  // в обратную сторону: перенесённая база служит источником (к этому моменту в исходной уже переименован один столбец,
  // поэтому сравниваем с тем, что ушло на третий сервер, а не с исходной)
  await resetPublic(PORT_B);
  const back = await migrate({ srcRaw: url(PORT.c, "postgres"), dstRaw: url(PORT_B, "postgres"), log: () => {} });
  assert.equal(back.ok, true);
  assert.deepEqual(back.tables, r.tables);
  assert.deepEqual(back.sequences, r.sequences);
  assert.deepEqual(back.schemaDiff, []);
});

for (const c of [srcC, ...extras]) await c.end().catch(() => {});
for (const s of servers) await s.stop().catch(() => {});
void A; void B; void EmbeddedPostgres;
rmSync(base, { recursive: true, force: true });
console.log(failed ? `\n${failed} тест(ов) не прошли` : "\nвсе тесты прошли");
process.exit(failed ? 1 : 0);
