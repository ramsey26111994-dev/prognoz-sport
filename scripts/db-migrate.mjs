#!/usr/bin/env node
// Перенос всех данных из одного Postgres в другой без pg_dump.
//
//   SOURCE_URL='...' TARGET_URL='...' CONFIRM=yes node scripts/db-migrate.mjs
//
// Источник открывается ТОЛЬКО на чтение (одна транзакция READ ONLY REPEATABLE READ:
// все таблицы читаются на одном и том же снимке данных). Целевая база до заполнения
// должна быть пустой: скрипт отказывается работать, если в ней уже есть таблицы,
// последовательности или типы. Пароли и строки подключения никогда не печатаются —
// только хост, порт и имя базы.
import { appendFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const TABLES = [
  "predictions",
  "adjustments",
  "meta",
  "events_cache",
  "expresses",
  "event_snapshots",
  "source_cache",
  "visits",
];

// Расширения, которые ставит Supabase в каждый проект и которые приложению не нужны.
// Остальные расширения считаются обязательными: если их нет в целевой базе — стоп.
export const IGNORED_EXTENSIONS = ["pg_stat_statements", "pgcrypto", "uuid-ossp", "pgjwt", "pg_graphql", "supabase_vault", "pgsodium", "pg_net"];

export const sha = (b) => createHash("sha256").update(b).digest("hex");

// ---------- строка подключения ----------

/**
 * Разбирает postgres://USER:PASSWORD@HOST:PORT/DB?PARAMS.
 * Пароль с [ ] (так его показывают некоторые интерфейсы) понимается как обычный
 * пароль: стандартный разбор URL принял бы «[host]» за IPv6-адрес и упал.
 */
export function parseUrl(raw) {
  const s = String(raw ?? "").trim().replace(/^["']|["']$/g, "");
  const bad = (why) => new Error(`строка подключения не похожа на postgres://USER:PASSWORD@HOST:PORT/DB?...(${why})`);
  const scheme = /^(postgres(?:ql)?):\/\//.exec(s);
  if (!scheme) throw bad("нужна схема postgres:// или postgresql://");
  const rest = s.slice(scheme[0].length);
  const at = rest.lastIndexOf("@");
  if (at < 0) throw bad("нет @ между паролем и адресом сервера");
  const userinfo = rest.slice(0, at);
  const slash = rest.indexOf("/", at);
  const authority = rest.slice(at + 1, slash < 0 ? rest.length : slash);
  const tail = slash < 0 ? "" : rest.slice(slash + 1);
  const q = tail.indexOf("?");
  const dbRaw = q < 0 ? tail : tail.slice(0, q);
  const query = q < 0 ? "" : tail.slice(q + 1);
  const colon = userinfo.indexOf(":");
  if (colon <= 0) throw bad("нет USER:PASSWORD");
  const user = decodeURIComponent(userinfo.slice(0, colon));
  if (!user) throw bad("пустое имя пользователя");
  let password = userinfo.slice(colon + 1);
  try {
    password = decodeURIComponent(password);
  } catch {
    // не закодированный пароль — берём как есть
  }
  let host = authority;
  let port = 5432;
  let portText;
  // IPv6 в квадратных скобках, иначе host:port (порт может быть любым текстом — проверим ниже)
  const hp = /^\[(.*)\](?::(.*))?$/.exec(host) || /^([^:]+)(?::(.*))?$/.exec(host);
  if (hp) {
    host = hp[1];
    portText = hp[2];
  }
  if (!host || /[/?#@\s]/.test(host)) throw bad("непонятный адрес сервера");
  let database;
  try {
    database = decodeURIComponent(dbRaw);
  } catch {
    throw bad("непонятное имя базы");
  }
  if (!database) throw bad("не указано имя базы (…/defaultdb?sslmode=require)");
  const params = Object.fromEntries(new URLSearchParams(query));
  // битая %-последовательность в параметрах (не в пароле — там это допустимо) — отказ
  try {
    decodeURIComponent(query);
  } catch {
    throw bad("непонятные параметры после ? (битая %-последовательность)");
  }
  if (params.port) portText = params.port;
  if (portText !== undefined) port = /^\d+$/.test(portText) ? Number(portText) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad("порт должен быть числом от 1 до 65535");
  return { user, password, host, port, database, params, sslmode: (params.sslmode ?? "").toLowerCase() };
}

export function describeUrl(raw) {
  const u = parseUrl(raw);
  return { host: u.host, port: u.port, database: u.database, user: u.user, sslmode: u.sslmode || "(нет)" };
}

const HOST_PUBLIC = /^[a-z0-9][a-z0-9.-]*\.(supabase\.(co|com)|aivencloud\.com|neon\.tech|amazonaws\.com|azure\.com)$/i;
// Имя базы называем, только если оно из обычных: при неудачной вставке пароль мог оказаться и на её месте.
const DB_PUBLIC = /^(postgres|defaultdb|template1|main|app|prognoz|test)$/i;

/**
 * Строка подключения без пароля и без содержимого полей: её можно показывать даже в открытом
 * журнале GitHub Actions (репозиторий открытый). Имя пользователя и имя базы называются,
 * только если они безобидны; иначе — «другое имя, N символов».
 */
export function safeUrlLine(raw) {
  let u;
  try {
    u = parseUrl(raw);
  } catch (e) {
    return `строка не разбирается (${e.message})`;
  }
  const host = HOST_PUBLIC.test(u.host) || /^(localhost|127\.0\.0\.1)$/i.test(u.host) ? u.host : `не распознан (${u.host.length} символов)`;
  const user = /^postgres\.[a-z0-9]{10,}$/i.test(u.user)
    ? "postgres.<номер проекта>"
    : u.user === "postgres"
      ? "postgres (без номера проекта)"
      : `другое имя (${u.user.length} символов)`;
  const database = DB_PUBLIC.test(u.database) ? u.database : `другое имя (${u.database.length} символов)`;
  return `хост ${host}, порт ${u.port}, база ${database}, пользователь ${user}, sslmode ${u.sslmode || "не указан"}`;
}

/** Приметы пароля: что в нём не так. Сам пароль никогда не возвращается — только приметы. */
export function passwordHints(password) {
  const p = String(password ?? "");
  const hints = [];
  if (!p) return ["пароль пустой"];
  if (/^\[[\s\S]*\]$/.test(p)) hints.push("весь пароль взят в квадратные скобки [ ] — так Supabase показывает заглушку, скобки нужно убрать");
  else if (/[[\]]/.test(p)) hints.push("в пароле есть квадратные скобки [ ]");
  if (/^[\[(<]?\s*(your[-_ ]?password|ваш[-_ ]?пароль|пароль|password)\s*[\])>]?$/i.test(p)) hints.push("пароль совпадает с заглушкой, а не с настоящим паролем");
  if (/\s/.test(p)) hints.push("в пароле есть пробел или перенос строки");
  if (/%(?![0-9a-f]{2})/i.test(p)) hints.push("в пароле есть одиночный знак %");
  else if (/%[0-9a-f]{2}/i.test(p)) hints.push("в пароле есть %-последовательности");
  return hints.length ? hints : ["скобок, пробелов и заглушек в пароле нет"];
}

/** Пароль из строки как есть, без раскодирования %-последовательностей (null, если не достать). */
export function rawPassword(raw) {
  const s = String(raw ?? "").trim().replace(/^["']|["']$/g, "");
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(s);
  if (!scheme) return null;
  const rest = s.slice(scheme[0].length);
  const at = rest.lastIndexOf("@");
  if (at < 0) return null;
  const userinfo = rest.slice(0, at);
  const colon = userinfo.indexOf(":");
  return colon < 0 ? null : userinfo.slice(colon + 1);
}

/**
 * Как ещё можно прочесть пароль из той же строки: интерфейсы часто показывают его в [скобках],
 * а пароль со знаком % в строке бывает закодирован. Перебираются только попытки входа
 * в источник (ничего не пишется), и берётся первая, которую сервер принял.
 */
export function passwordVariants(raw) {
  const given = parseUrl(raw).password;
  const out = [{ label: "как записан в секрете", password: given }];
  const push = (label, password) => {
    if (password && !out.some((v) => v.password === password)) out.push({ label, password });
  };
  const br = /^\[([\s\S]*)\]$/.exec(given);
  if (br) push("без квадратных скобок [ ] вокруг пароля", br[1]);
  push("без пробелов и переносов строки по краям", given.trim());
  const rawPw = rawPassword(raw);
  if (rawPw) push("без раскодирования %-последовательностей", rawPw);
  return out;
}

const isSupabaseHost = (h) => /(^|\.)supabase\.(co|com)$/i.test(h);

/** Проверки до единого соединения: опечатка не должна привести к записи не туда. */
export function assertSafe(srcRaw, dstRaw) {
  const src = parseUrl(srcRaw);
  const dst = parseUrl(dstRaw);
  const where = (u) => `${u.host}:${u.port}/${u.database}`;
  const sameHost = src.host.toLowerCase() === dst.host.toLowerCase() && src.port === dst.port;
  if (sameHost && src.database === dst.database) throw new Error("источник и цель — одна и та же база, перенос отменён");
  // Через Transaction pooler (6543) серверные настройки и сессионная транзакция ненадёжны: источником его не берём.
  if (src.port === 6543) throw new Error("источник: порт 6543 — это Transaction pooler, нужен Session pooler с портом 5432 (Supabase → Connect → Session pooler)");
  if (dst.port === 6543) throw new Error("цель: порт 6543 — это pooler, нужна прямая строка Aiven");
  if (isSupabaseHost(dst.host)) throw new Error(`ОШИБКА: целевая база ${where(dst)} похожа на Supabase — перенос отменён`);
  return { src, dst };
}

export function clientFor(raw, application_name, password) {
  const u = parseUrl(raw);
  return new pg.Client({
    host: u.host,
    port: u.port,
    user: u.user,
    password: password === undefined ? u.password : password,
    database: u.database || "postgres",
    // Шифрование включено всегда; сертификат проверяем по sslmode=verify-*
    ssl: u.sslmode === "disable" ? false : { rejectUnauthorized: u.sslmode === "verify-full" || u.sslmode === "verify-ca" },
    application_name,
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
  });
}

/**
 * Вход в источник. Сама строка не меняется, но если сервер отверг пароль, пробуем прочесть
 * тот же пароль иначе (скобки [ ] вокруг, пробелы по краям, %-последовательности): источник
 * при этом по-прежнему только читается, а в цель ничего не пишется до успешного входа.
 */
export async function connectSource(srcRaw, application_name, log = () => {}) {
  const variants = passwordVariants(srcRaw);
  let last;
  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    const client = clientFor(srcRaw, application_name, v.password);
    client.on("error", () => {});
    try {
      await client.connect();
      if (i > 0) log(`Источник принял вход, если пароль прочесть ${v.label}. Перенос продолжается.`);
      return client;
    } catch (e) {
      last = e;
      await client.end().catch(() => {});
      const refused = ["28P01", "28000"].includes(String(e?.code ?? "")) || /authentication failed/i.test(String(e?.message ?? ""));
      if (!refused || i === variants.length - 1) throw e;
      log(`Источник отверг вход, когда пароль прочитан ${v.label}; пробую прочесть его иначе.`);
    }
  }
  throw last;
}

// ---------- структура базы ----------

const Q = String.fromCharCode(34);
export const ident = (s) => Q + String(s).split(Q).join(Q + Q) + Q;
const lit = (s) => "'" + String(s).split("'").join("''") + "'";
export const fq = (schema, name) => `${ident(schema)}.${ident(name)}`;

// Типы, которые ставит Supabase в схему public в каждом проекте. Приложение ими не пользуется;
// в целевой базе их может не быть, и это единственное допустимое отличие структуры.
export const SUPABASE_EXTRA_TYPES = new Set([
  "graphql",
  "graphql_id",
  "graphql_type",
  "graphql_field",
  "__FieldSet",
  "supa_auth_factor_type",
  "supa_auth_factor_status",
  "action",
  "equality_op",
  "one_time_token_type",
]);

const Q_TABLES = `
  select c.oid, n.nspname as table_schema, c.relname as table_name, c.relkind::text as relkind, c.relpersistence::text as relpersistence, c.reloptions
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','S','f','c')
  order by c.relkind, c.relname`;
const Q_COLUMNS = `
  select a.attrelid as oid, a.attnum, a.attname::text as attname, a.atttypid, a.atttypmod, a.attnotnull, a.attidentity::text as attidentity,
         a.attgenerated::text as attgenerated, pg_get_expr(d.adbin, d.adrelid) as default_expr
  from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attnum > 0 and not a.attisdropped and a.attrelid = any($1::oid[])
  order by a.attrelid, a.attnum`;
const Q_TYPES = `
  select t.oid, n.nspname::text as schema, t.typname::text as typname, t.typtype::text as typtype, t.typcategory::text as typcategory, t.typrelid,
         tn.nspname::text as elem_schema, et.typname::text as elem_name
  from pg_type t join pg_namespace n on n.oid = t.typnamespace
  left join pg_type et on et.oid = t.typelem left join pg_namespace tn on tn.oid = et.typnamespace`;
const Q_CONSTRAINTS = `
  select con.oid, con.conrelid as oid_table, con.conname::text as conname, con.contype::text as contype,
         pg_get_constraintdef(con.oid) as def, con.conrelid <> 0 as on_table
  from pg_constraint con join pg_namespace n on n.oid = con.connamespace
  where n.nspname = 'public' and con.contype in ('p','u','c','f','x')
  order by con.contype, con.conname`;
const Q_INDEXES = `
  select i.indrelid as oid, c.relname::text as index_name, i.indisunique, i.indisvalid, am.amname::text as method,
         pg_get_expr(i.indpred, i.indrelid) as pred,
         (select array_agg(pg_get_indexdef(i.indexrelid, k::int, true) order by k) from generate_series(1, i.indnkeyatts) as k) as key_defs,
         (select array_agg(coalesce(a.attname::text, '') order by k.ord) from unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
            left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where k.ord > i.indnkeyatts) as incl_cols
  from pg_index i join pg_class c on c.oid = i.indexrelid join pg_am am on am.oid = c.relam join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not exists (select 1 from pg_constraint con where con.conindid = i.indexrelid)
  order by c.relname`;
const Q_SEQUENCES = `
  select c.oid, c.relname::text as seq_name, n.nspname::text as seq_schema, s.seqtypid::regtype::text as data_type, s.seqstart::text as seqstart,
         s.seqincrement::text as seqincrement, s.seqmax::text as seqmax, s.seqmin::text as seqmin, s.seqcache::text as seqcache, s.seqcycle,
         d.deptype::text as deptype
  from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_sequence s on s.seqrelid = c.oid
  left join pg_depend d on d.objid = c.oid and d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype in ('a','i')
  where c.relkind = 'S' and n.nspname = 'public'
  order by c.relname`;
const Q_SEQ_OWNER = `
  select n.nspname::text as table_schema, c.relname::text as table_name, a.attname::text as col_name
  from pg_depend d join pg_class c on c.oid = d.refobjid join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
  where d.objid = $1::oid and d.deptype = 'a'`;
const Q_FUNCTIONS = `
  select p.oid, p.proname::text as proname, pg_get_functiondef(p.oid) as def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
  where n.nspname = 'public' and p.prokind in ('f','p') and l.lanname in ('plpgsql','sql')
  order by p.proname, p.oid`;
const Q_TRIGGERS = `
  select t.tgname::text as tgname, c.relname::text as table_name, pg_get_triggerdef(t.oid) as def
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where not t.tgisinternal and n.nspname = 'public' order by c.relname, t.tgname`;
const Q_ENUMS = `
  select t.oid, t.typname::text as typname, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
  from pg_type t join pg_namespace n on n.oid = t.typnamespace left join pg_enum e on e.enumtypid = t.oid
  where n.nspname = 'public' and t.typtype = 'e' group by t.oid, t.typname order by t.typname`;
// Всё, что может лежать в целевой базе: таблицы, представления, последовательности, сторонние типы.
const Q_BUSY = `
        select 'таблица ' || n.nspname || '.' || c.relname as what from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg\\_%' and c.relkind in ('r','p','v','m','S','f','c')
        union all
        select 'тип public.' || t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
          where n.nspname = 'public' and t.typtype in ('e','d','c','r','m') and not exists (select 1 from pg_class c where c.reltype = t.oid)`;

const Q_EXTENSIONS = `select extname::text as extname from pg_extension order by extname`;

const isTable = (c) => c.relkind === "r" || c.relkind === "p";

/** Снимок структуры: схема public целиком, остальное Postgres переносить не нужно. */
export async function introspect(db) {
  const q = async (text, params) => (await db.query(text, params)).rows;
  const classes = await q(Q_TABLES);
  const tableOids = classes.filter(isTable).map((c) => c.oid);
  const columns = tableOids.length ? await q(Q_COLUMNS, [tableOids]) : [];
  const types = await q(Q_TYPES);
  const constraints = await q(Q_CONSTRAINTS);
  const indexes = await q(Q_INDEXES);
  const sequences = await q(Q_SEQUENCES);
  const triggers = await q(Q_TRIGGERS);
  const enums = await q(Q_ENUMS);
  const functions = await q(Q_FUNCTIONS);
  const extensions = (await q(Q_EXTENSIONS)).map((r) => r.extname);
  const definitions = new Map();
  for (const c of classes.filter((x) => x.relkind === "v" || x.relkind === "m"))
    definitions.set(c.oid, (await q(`select pg_get_viewdef($1::oid, true) as def`, [c.oid]))[0].def);
  for (const s of sequences) {
    s.used_by = s.deptype === "a" ? ((await q(Q_SEQ_OWNER, [s.oid]))[0] ?? null) : null;
    s.state = (await q(`select last_value::text as last_value, is_called from public.${ident(s.seq_name)}`))[0];
  }
  return { classes, columns, types, constraints, indexes, sequences, triggers, enums, functions, extensions, definitions };
}

/** Имя типа так, как его поймёт другая база: pg_catalog без схемы, public явно, остальные со схемой. */
export function typeName(typeMap, oid, typmod, tablesByName) {
  const t = typeMap.get(oid);
  if (!t) throw new Error(`неизвестный тип ${oid}`);
  const simple = (schema, name) => {
    if (schema === "pg_catalog") return ident(name);
    if (schema === "public") {
      // для каждой таблицы Postgres создаёт одноимённый составной тип; на целевой базе он появится вместе с таблицей
      if (tablesByName.has(name)) return `public.${ident(name)}`;
      return `public.${ident(name)}`;
    }
    return fq(schema, name);
  };
  if (t.typcategory === "A") return `${simple(t.elem_schema, t.elem_name)}[]`;
  let name = simple(t.schema, t.typname);
  if (t.typname === "bpchar") name = "character";
  if (typmod >= 0) {
    if (t.typname === "varchar" || t.typname === "bpchar") name += `(${typmod - 4})`;
    else if (t.typname === "numeric") name += `(${(typmod - 4) >> 16},${(typmod - 4) & 0xffff})`;
    else if (["time", "timetz", "timestamp", "timestamptz", "interval"].includes(t.typname)) name += `(${typmod})`;
  }
  return name;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stripPublic = (d) => String(d).split("public.").join("");

/** Отличия структуры цели от структуры источника, человекочитаемым списком. */
export function schemaDiff(src, dst) {
  const out = [];
  const names = (s, pred, key) => s.filter(pred).map(key).sort();
  const cmp = (label, a, b) => {
    for (const x of a) if (!b.includes(x)) out.push(`${label}: нет в цели — ${x}`);
    for (const x of b) if (!a.includes(x)) out.push(`${label}: лишнее в цели — ${x}`);
  };
  cmp("таблица", names(src.classes, isTable, (c) => c.table_name), names(dst.classes, isTable, (c) => c.table_name));
  cmp("представление", names(src.classes, (c) => c.relkind === "v" || c.relkind === "m", (c) => c.table_name), names(dst.classes, (c) => c.relkind === "v" || c.relkind === "m", (c) => c.table_name));
  cmp("последовательность", names(src.sequences, () => true, (s) => s.seq_name), names(dst.sequences, () => true, (s) => s.seq_name));
  cmp("триггер", names(src.triggers, () => true, (t) => `${t.table_name}.${t.tgname}`), names(dst.triggers, () => true, (t) => `${t.table_name}.${t.tgname}`));
  cmp("функция", names(src.functions, () => true, (f) => f.proname), names(dst.functions, () => true, (f) => f.proname));
  cmp(
    "тип-перечисление",
    names(src.enums, (e) => !SUPABASE_EXTRA_TYPES.has(e.typname), (e) => e.typname),
    names(dst.enums, (e) => !SUPABASE_EXTRA_TYPES.has(e.typname), (e) => e.typname),
  );
  const colsOf = (s) => {
    const byOid = new Map(s.classes.map((c) => [c.oid, c]));
    const types = new Map(s.types.map((t) => [t.oid, t]));
    const tablesByName = new Set(s.classes.filter(isTable).map((c) => c.table_name));
    const m = new Map();
    for (const c of s.columns) {
      const t = byOid.get(c.oid);
      if (!t || !isTable(t)) continue;
      m.set(`${t.table_name}.${c.attname}`, {
        type: typeName(types, c.atttypid, c.atttypmod, tablesByName),
        notnull: c.attnotnull,
        identity: c.attidentity,
        generated: c.attgenerated,
        default: c.default_expr ?? null,
      });
    }
    return m;
  };
  const ca = colsOf(src);
  const cb = colsOf(dst);
  for (const [k, v] of ca) {
    const w = cb.get(k);
    if (!w) {
      out.push(`столбец ${k}: нет в цели`);
      continue;
    }
    for (const f of ["type", "notnull", "identity", "generated"]) if (!same(v[f], w[f])) out.push(`столбец ${k}: ${f} ${v[f]} → в цели ${w[f]}`);
    // умолчание может отличаться только записью nextval('public.x'::regclass) / nextval('x'::regclass)
    if (stripPublic(v.default) !== stripPublic(w.default)) out.push(`столбец ${k}: значение по умолчанию ${v.default} → в цели ${w.default}`);
  }
  for (const k of cb.keys()) if (!ca.has(k)) out.push(`столбец ${k}: лишний в цели`);
  const conOf = (s) => s.constraints.filter((c) => c.on_table).map((c) => `${c.contype}:${c.conname}:${stripPublic(c.def)}`).sort();
  cmp("ограничение", conOf(src), conOf(dst));
  const idxOf = (s) => s.indexes.map((i) => `${i.index_name}|${i.indisunique}|${i.method}|${i.key_defs.map(stripPublic).join(",")}|${stripPublic(i.pred ?? "")}`).sort();
  cmp("индекс", idxOf(src), idxOf(dst));
  return out;
}

// ---------- таблицы и строки ----------

function colsOfTable(schema, table, tableNames) {
  const typeMap = new Map(schema.types.map((t) => [t.oid, t]));
  return schema.columns
    .filter((c) => c.oid === table.oid)
    .map((c) => {
      const t = typeMap.get(c.atttypid);
      return {
        attname: c.attname,
        type: typeName(typeMap, c.atttypid, c.atttypmod, tableNames),
        identity: c.attidentity,
        generated: c.attgenerated,
        notnull: c.attnotnull,
        default_expr: c.default_expr,
        isArray: t?.typcategory === "A",
        json: t?.typname === "json" || t?.typname === "jsonb",
        quoteCast: t?.schema === "public" && t?.typcategory !== "A",
      };
    });
}

function pkeyColsOf(schema, table) {
  const con = schema.constraints.find((c) => c.oid_table === table.oid && c.contype === "p");
  if (!con) return [];
  const def = con.def.replace(new RegExp(`^PRIMARY KEY \\((.*)\\)$`, "s"), "$1");
  return def.split(",").map((s) => {
    const x = s.trim().split(" ")[0];
    if (x.startsWith(Q) && x.endsWith(Q)) return x.slice(1, -1).split(Q + Q).join(Q);
    return x;
  });
}

const CHUNK = 400;

// Код типа "public"."имя": Postgres ищет незакавыченное имя в текущем search_path,
// а в целевой базе search_path может отличаться, поэтому уточняем явно.
const castType = (c) => (c.quoteCast ? `public.${ident(c.type.replace(new RegExp("^public\\." + Q + "([^" + Q + "]*)" + Q + "$"), "$1"))}` : c.type);

async function fetchRows(db, schema, table, cols, pkey) {
  const t = fq(table.table_schema, table.table_name);
  const select = cols.map((c) => `${ident(c.attname)}::text as ${ident(c.attname)}`).join(", ");
  const order = (pkey.length ? pkey.map(ident) : cols.map((c) => ident(c.attname))).join(", ");
  const rows = [];
  for (let from = 0; ; from += CHUNK) {
    const res = await db.query(`select ${select} from ${t} order by ${order} limit ${CHUNK} offset ${from}`);
    for (const r of res.rows) rows.push(cols.map((c) => r[c.attname]));
    if (res.rows.length < CHUNK) return rows;
  }
}

function bindValue(c, v) {
  if (v === null || v === undefined) return null;
  if (c.json) return v;
  return v;
}

async function insertRows(db, table, cols, rows) {
  const t = fq(table.table_schema, table.table_name);
  const colSql = cols.map((c) => ident(c.attname)).join(", ");
  const casts = cols.map((c) => (c.isArray || c.json ? "" : `::${castType(c)}`));
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    const params = [];
    const tuples = part.map((r) => `(${cols.map((c, j) => {
      params.push(bindValue(c, r[j]));
      return `$${params.length}${casts[j]}`;
    }).join(", ")})`);
    await db.query(`insert into ${t} (${colSql}) values ${tuples.join(", ")}`, params);
  }
}

/** Контрольная сумма таблицы: один и тот же запрос в источнике и в цели даёт одну и ту же строку. */
export async function fingerprint(db, table, cols, pkey) {
  const t = fq(table.table_schema, table.table_name);
  const key = (pkey.length ? pkey.map(ident) : cols.map((c) => ident(c.attname))).join(", ");
  const parts = cols.map((c) => `coalesce(${ident(c.attname)}::text, '<NULL>')`).join(", ");
  const h = createHash("sha256");
  let n = 0;
  for (let from = 0; ; from += CHUNK) {
    const res = await db.query(
      `select md5(concat_ws('|', ${parts})) as h from ${t} order by ${key} limit ${CHUNK} offset ${from}`,
    );
    if (!res.rows.length) return { count: n, hash: h.digest("hex") };
    for (const r of res.rows) h.update(r.h).update("\n");
    n += res.rows.length;
  }
}

async function sequenceState(db, schema) {
  const m = new Map();
  for (const s of schema.sequences) {
    const r = (await db.query(`select last_value::text as last_value, is_called from public.${ident(s.seq_name)}`)).rows[0];
    m.set(s.seq_name, r);
  }
  return m;
}

// ---------- перенос ----------

const serverAddress = async (c) => (await c.query("select inet_server_addr()::text as a, inet_server_port() as p, current_database()::text as d")).rows[0];

export async function migrate({ srcRaw, dstRaw, log = console.log, applicationName = "prognoz-migrate" }) {
  // Отчёт возвращается и при отказе: в нём видно, на каком шаге остановились и что уже успело произойти.
  const report = { ok: false, step: "проверка строк подключения", targetStarted: false, tables: {}, sequences: {}, schemaDiff: [] };
  let src;
  let dst;
  try {
    await transfer();
    return report;
  } catch (e) {
    report.error = maskSecrets(describeError(e));
    report.errorCode = e?.code ?? e?.cause?.code ?? null;
    // Отказ на входе в источник: показываем, как понята строка и что не так с паролем (без самого пароля).
    if (report.step === "соединение с источником") {
      try {
        report.sourceShape = safeUrlLine(srcRaw);
        report.sourcePassword = passwordHints(parseUrl(srcRaw).password);
      } catch {
        // строка не разобралась — об этом уже сказано в тексте ошибки
      }
    }
    e.report = report;
    throw e;
  } finally {
    await src?.end().catch(() => {});
    await dst?.end().catch(() => {});
  }

  async function transfer() {
    const { src: srcU, dst: dstU } = assertSafe(srcRaw, dstRaw);
    const sameAddress = srcU.host.toLowerCase() === dstU.host.toLowerCase() && srcU.port === dstU.port;
    log(`Источник: ${srcU.host}:${srcU.port}/${srcU.database} (только чтение)`);
    log(`Цель:     ${dstU.host}:${dstU.port}/${dstU.database} (должна быть пустой)`);

    src = null;
    dst = clientFor(dstRaw, `${applicationName}-dst`);
    // Оборванное соединение не должно ронять процесс необработанной ошибкой: текущий запрос упадёт сам,
    // и перенос завершится отказом на текущем шаге.
    dst.on("error", (e) => log(`Цель: соединение прервано (${maskSecrets(e?.message ?? e)})`));
    report.step = "соединение с источником";
    src = await connectSource(srcRaw, `${applicationName}-src`, log);
    src.on("error", (e) => log(`Источник: соединение прервано (${maskSecrets(e?.message ?? e)})`));
    report.step = "соединение с целевой базой";
    await dst.connect();
    // localhost, 127.0.0.1 и имя хоста могут вести на один и тот же сервер, а пулер — на тот же Postgres
    const [a, b] = [await serverAddress(src), await serverAddress(dst)];
    if (a.d === b.d && ((a.a && a.a === b.a && a.p === b.p) || (sameAddress && (!a.a || !b.a))))
      throw new Error("источник и цель — одна и та же база (после соединения), перенос отменён");
    await run();
  }

  async function run() {
    // 1. Цель пустая?
    report.step = "проверка, что целевая база пустая";
    const busy = (await dst.query(Q_BUSY)).rows.map((r) => r.what);
    if (busy.length) throw new Error(`целевая база не пустая (${busy.slice(0, 8).join(", ")}) — перенос отменён, ничего не изменено`);

    // 2. Источник: одна транзакция только на чтение — все таблицы на одном снимке
    report.step = "транзакция только на чтение в источнике";
    await src.query("begin transaction isolation level repeatable read read only");
    const sv = Number((await src.query("select current_setting('server_version_num')::int / 10000 as v")).rows[0].v);
    const dv = Number((await dst.query("select current_setting('server_version_num')::int / 10000 as v")).rows[0].v);
    log(`Postgres: источник ${sv}, цель ${dv}`);
    if (dv < 12) throw new Error(`цель: Postgres ${dv} слишком старый`);
    if (dv < sv) log(`ВНИМАНИЕ: в цели Postgres старше, чем в источнике (${dv} < ${sv})`);

    report.step = "чтение структуры источника";
    const srcSchema = await introspect(src);
    const dstExt = (await dst.query(Q_EXTENSIONS)).rows.map((r) => r.extname);
    const skippedExt = srcSchema.extensions.filter((e) => IGNORED_EXTENSIONS.includes(e));
    const missingExt = srcSchema.extensions.filter((e) => e !== "plpgsql" && !IGNORED_EXTENSIONS.includes(e) && !dstExt.includes(e));
    if (skippedExt.length) log(`Расширения источника, которые не переносим (приложению не нужны): ${skippedExt.join(", ")}`);
    if (missingExt.length) throw new Error(`в целевой базе нет расширений: ${missingExt.join(", ")} — включите их в Aiven (сервис → Databases → Extensions) и повторите`);

    const tableClasses = srcSchema.classes.filter(isTable);
    const otherTables = tableClasses.filter((c) => !TABLES.includes(c.table_name)).map((c) => c.table_name);
    if (otherTables.length) throw new Error(`в источнике есть таблицы вне списка TABLES: ${otherTables.join(", ")} — добавьте их в scripts/db-migrate.mjs и повторите`);
    const missingTables = TABLES.filter((t) => !tableClasses.some((c) => c.table_name === t));
    if (missingTables.length) log(`Таблиц нет в источнике (пропущу, приложение создаст их само): ${missingTables.join(", ")}`);

    const unwanted = srcSchema.constraints.filter((c) => c.contype === "f" || c.contype === "x");
    if (unwanted.length) throw new Error(`в источнике есть ограничения, которые скрипт не переносит: ${unwanted.map((c) => c.conname).join(", ")}`);

    const tableNames = new Set(tableClasses.map((c) => c.table_name));
    const tables = tableClasses.map((c) => {
      if (c.relkind === "p") throw new Error(`таблица ${c.table_name} секционирована, скрипт её не переносит`);
      const cols = colsOfTable(srcSchema, c, tableNames);
      const computed = cols.filter((x) => x.generated);
      if (computed.length) throw new Error(`в таблице ${c.table_name} есть вычисляемые столбцы (${computed.map((x) => x.attname).join(", ")}), скрипт их не переносит`);
      return { ...c, cols, writable: cols, pkey: pkeyColsOf(srcSchema, c) };
    });

    // Данные читаются целиком до первой записи в цель
    const data = new Map();
    report.step = "чтение данных источника";
    for (const t of tables) {
      const rows = await fetchRows(src, srcSchema, t, t.writable, t.pkey);
      data.set(t.table_name, rows);
      log(`  прочитано ${t.table_name}: ${rows.length}`);
    }

    // 3. Цель: структура и данные в одной транзакции — при любой ошибке цель остаётся пустой
    report.targetStarted = true;
    report.step = "запись в целевую базу";
    await dst.query("begin");
    try {
      await buildSchema(dst, srcSchema, tables);
      for (const t of tables) {
        await insertRows(dst, t, t.writable, data.get(t.table_name));
        log(`  записано ${t.table_name}: ${data.get(t.table_name).length}`);
      }
      await setSequences(dst, srcSchema);
      await dst.query("commit");
    } catch (e) {
      await dst.query("rollback").catch(() => {});
      { const x = new Error(`запись в цель не удалась, цель оставлена пустой: ${e.message}`); x.cause = e; throw x; }
    }

    // 4. Проверка: те же строки, те же контрольные суммы, те же последовательности и структура
    report.step = "сверка источника и цели";
    const dstSchema = await introspect(dst);
    let ok = true;
    for (const t of tables) {
      const a = await fingerprint(src, t, t.writable, t.pkey);
      const b = await fingerprint(dst, t, t.writable, t.pkey);
      const eq = a.count === b.count && a.hash === b.hash;
      if (!eq) ok = false;
      report.tables[t.table_name] = { source: a.count, target: b.count, same: eq };
      log(`  ${t.table_name}: источник ${a.count}, цель ${b.count} — ${eq ? "совпадает" : "РАСХОДИТСЯ"}`);
    }
    const seqSrc = await sequenceState(src, srcSchema);
    const seqDst = await sequenceState(dst, dstSchema);
    for (const [name, s] of seqSrc) {
      const d = seqDst.get(name);
      // Последовательности не входят в снимок транзакции: пока идёт перенос, живой источник успевает
      // выдать новые номера, и его значение оказывается больше. Для цели важно другое — чтобы её
      // собственный счётчик не отставал от её собственных данных, иначе новые строки упрутся в занятый id.
      const used = s.used_by;
      let dataMax = null;
      if (used?.table_name && used?.col_name) {
        const r = await dst.query(`select max(${ident(used.col_name)})::text as m from public.${ident(used.table_name)}`);
        dataMax = r.rows[0].m;
      }
      const next = d && d.last_value !== null && d.last_value !== undefined ? (d.is_called ? BigInt(d.last_value) + BigInt(s.seqincrement ?? 1) : BigInt(d.last_value)) : null;
      const eq = Boolean(d) && next !== null && (dataMax === null || next > BigInt(dataMax));
      if (!eq) ok = false;
      report.sequences[name] = { source: s.last_value, target: d?.last_value ?? null, same: eq };
      const tail = eq
        ? dataMax !== null
          ? `не отстаёт от данных цели (наибольшее значение в данных ${dataMax})`
          : "не отстаёт от данных цели (данных нет)"
        : `ОТСТАЁТ от данных цели (наибольшее значение в данных ${dataMax})`;
      log(`  последовательность ${name}: источник ${s.last_value}${s.is_called ? "" : " (не использовалась)"}, цель ${d ? d.last_value : "нет"} — ${tail}`);
    }
    report.schemaDiff = schemaDiff(srcSchema, dstSchema);
    for (const d of report.schemaDiff) log(`  отличие структуры: ${d}`);
    if (report.schemaDiff.length) ok = false;
    report.ok = ok;
    report.step = ok ? "готово" : "сверка нашла расхождения";
    return report;
  }
}

async function buildSchema(dst, srcSchema, tables) {
  for (const e of srcSchema.enums) await dst.query(`create type public.${ident(e.typname)} as enum (${e.labels.map(lit).join(", ")})`);
  // Последовательности создаются отдельно, чтобы шаг, границы и начальное значение совпали.
  // Последовательности identity создаются вместе со столбцом.
  for (const s of srcSchema.sequences) {
    if (s.deptype === "i") continue;
    await dst.query(
      `create sequence public.${ident(s.seq_name)} as ${s.data_type} increment by ${s.seqincrement} minvalue ${s.seqmin} maxvalue ${s.seqmax} start with ${s.seqstart} cache ${s.seqcache}${s.seqcycle ? " cycle" : ""}`,
    );
  }
  for (const t of tables) {
    const defs = t.cols.map((c) => {
      let def = `${ident(c.attname)} ${c.type}`;
      if (c.identity === "a") def += " generated always as identity";
      else if (c.identity === "d") def += " generated by default as identity";
      else if (c.default_expr !== null && c.default_expr !== undefined) def += ` default ${c.default_expr}`;
      if (c.notnull) def += " not null";
      return def;
    });
    for (const c of srcSchema.constraints.filter((x) => x.oid_table === t.oid && (x.contype === "p" || x.contype === "u" || x.contype === "c")))
      defs.push(`constraint ${ident(c.conname)} ${c.def}`);
    await dst.query(`create${t.relpersistence === "u" ? " unlogged" : ""} table public.${ident(t.table_name)} (${defs.join(", ")})`);
    if (t.reloptions?.length) await dst.query(`alter table public.${ident(t.table_name)} set (${t.reloptions.join(", ")})`);
  }
  for (const s of srcSchema.sequences) {
    if (s.deptype === "a" && s.used_by && s.used_by.table_schema === "public")
      await dst.query(`alter sequence public.${ident(s.seq_name)} owned by public.${ident(s.used_by.table_name)}.${ident(s.used_by.col_name)}`);
  }
  const byOid = new Map(srcSchema.classes.map((c) => [c.oid, c]));
  for (const i of srcSchema.indexes) {
    const t = byOid.get(i.oid);
    if (!t || !isTable(t)) continue;
    const incl = i.incl_cols?.length ? ` include (${i.incl_cols.map(ident).join(", ")})` : "";
    const where = i.pred ? ` where ${i.pred}` : "";
    await dst.query(`create ${i.indisunique ? "unique " : ""}index ${ident(i.index_name)} on public.${ident(t.table_name)} using ${i.method} (${i.key_defs.join(", ")})${incl}${where}`);
  }
  for (const c of srcSchema.classes.filter((x) => x.relkind === "v")) await dst.query(`create view public.${ident(c.table_name)} as ${srcSchema.definitions.get(c.oid)}`);
  for (const c of srcSchema.classes.filter((x) => x.relkind === "m")) await dst.query(`create materialized view public.${ident(c.table_name)} as ${srcSchema.definitions.get(c.oid)}`);
  for (const f of srcSchema.functions) await dst.query(f.def);
  for (const tr of srcSchema.triggers) await dst.query(tr.def);
}

/** last_value и is_called переносятся как есть: следующий вызов nextval выдаст то же число в обеих базах. */
async function setSequences(dst, srcSchema) {
  for (const s of srcSchema.sequences) {
    if (s.deptype === "i") continue;
    await dst.query(`select setval($1, $2::bigint, $3)`, [`public.${ident(s.seq_name)}`, String(s.state.last_value), s.state.is_called]);
  }
}

// ---------- запуск как команды ----------

export const maskSecrets = (s) => String(s).replace(new RegExp("(://[^:@/\\s]+:)[^@\\s]*@", "g"), "$1***@");

/**
 * Пустая ли целевая база. Тот же запрос, что и в migrate(), но отдельно и только на чтение:
 * он отвечает и после отказа, чтобы было видно, начиналась ли запись в цель.
 */
export async function targetState(dstRaw, applicationName = "prognoz-migrate-check") {
  const dst = clientFor(dstRaw, applicationName);
  dst.on("error", () => {});
  try {
    await dst.connect();
    const busy = (await dst.query(Q_BUSY)).rows.map((r) => r.what);
    return { empty: busy.length === 0, objects: busy, version: (await dst.query("select current_setting('server_version')::text as v")).rows[0].v };
  } finally {
    await dst.end().catch(() => {});
  }
}

/** Текст для журнала: ошибка, её причина и код Postgres — без строк подключения и паролей. */
export function describeError(e) {
  const parts = [];
  for (let x = e, depth = 0; x && depth < 4; x = x.cause, depth++) {
    if (x.message) parts.push(String(x.message));
    if (x.code && !parts.some((p) => p.includes(String(x.code)))) parts.push(`код ${x.code}`);
  }
  return maskSecrets(parts.join(" <- "));
}

/** Отчёт для сводки запуска GitHub Actions (GITHUB_STEP_SUMMARY): результат виден без скачивания журнала. */
export function summaryMarkdown(r) {
  const lines = [];
  lines.push(
    r.kind === "sync"
      ? r.ok
        ? "### Досинхронизация выполнена: в цели теперь не меньше строк, чем в источнике"
        : "### Досинхронизация НЕ выполнена"
      : r.ok
        ? "### Перенос выполнен: данные перенесены и совпали"
        : "### Перенос НЕ выполнен",
  );
  lines.push("", `Последний шаг: ${r.step}`);
  if (r.error) lines.push(`Ошибка: ${String(r.error).split("\n").join(" ")}${r.errorCode ? ` (код ${r.errorCode})` : ""}`);
  if (r.kind === "sync") {
    // у досинхронизации цель уже заполнена, отдельной строки про пустую цель не нужно
  } else if (!r.targetStarted) lines.push("Запись в целевую базу не начиналась: в ней ничего не изменено.");
  else if (!r.ok && !Object.keys(r.tables).length) lines.push("Запись в целевую базу не завершилась и откатилась: она осталась пустой.");
  const names = Object.keys(r.tables);
  if (names.length) {
    lines.push("", "| Таблица | Источник | Цель | Совпадает |", "|---|---|---|---|");
    for (const n of names) lines.push(`| ${n} | ${r.tables[n].source} | ${r.tables[n].target} | ${r.tables[n].same ? "да" : "НЕТ"} |`);
  }
  const seqs = Object.keys(r.sequences);
  if (seqs.length) {
    lines.push("", "| Последовательность | Источник | Цель | Совпадает |", "|---|---|---|---|");
    for (const n of seqs) lines.push(`| ${n} | ${r.sequences[n].source} | ${r.sequences[n].target} | ${r.sequences[n].same ? "да" : "НЕТ"} |`);
  }
  for (const d of r.schemaDiff ?? []) lines.push(`- отличие структуры: ${d}`);
  return maskSecrets(lines.join("\n") + "\n");
}

/** Отчёт простыми строками без разметки: из него workflow делает по одной пометке GitHub Actions на строку. */
export function reportLines(r) {
  const one = (x) => maskSecrets(String(x)).split("\n").join(" ");
  const lines = [];
  lines.push(r.kind === "sync" ? (r.ok ? "Досинхронизация выполнена: в цели теперь не меньше строк, чем в источнике." : "Досинхронизация НЕ выполнена.") : r.ok ? "Перенос выполнен: данные перенесены и совпали." : "Перенос НЕ выполнен.");
  lines.push(`Последний шаг: ${one(r.step)}`);
  if (r.error) lines.push(`Ошибка: ${one(r.error)}${r.errorCode ? ` (код ${one(r.errorCode)})` : ""}`);
  if (r.sourceShape) lines.push(`Строка источника в секрете, без пароля: ${one(r.sourceShape)}`);
  for (const h of r.sourcePassword ?? []) lines.push(`Пароль в строке источника: ${one(h)}`);
  if (!r.ok && /соединение с источником/.test(String(r.step ?? "")) && ["28P01", "28000"].includes(String(r.errorCode ?? "")))
    lines.push(
      "Что делать: Supabase → Connect → Session pooler → скопируйте строку целиком, подставьте вместо [YOUR-PASSWORD] настоящий пароль базы БЕЗ квадратных скобок и запишите всю строку в секрет SUPABASE_DIRECT_URL.",
    );
  if (r.targetCheck) {
    const t = r.targetCheck;
    if (t.error) lines.push(`Целевая база после запуска: проверить не удалось (${one(t.error)})`);
    else if (t.empty) lines.push(`Целевая база после запуска: пустая (Postgres ${one(t.version)})`);
    else lines.push(`Целевая база после запуска: не пустая, объектов: ${t.objects.length} (${one(t.objects.slice(0, 6).join(", "))})`);
  } else if (!r.targetStarted) lines.push("Запись в целевую базу не начиналась: в ней ничего не изменено.");
  const names = Object.keys(r.tables ?? {});
  if (names.length) lines.push(`Таблицы: ${names.map((n) => `${n} ${r.tables[n].source}/${r.tables[n].target}${r.tables[n].same ? "" : " РАСХОДИТСЯ"}`).join(", ")}`);
  const seqs = Object.keys(r.sequences ?? {});
  if (seqs.length)
    lines.push(`Последовательности: ${seqs.map((n) => `${n} источник ${r.sequences[n].source}, цель ${r.sequences[n].target}${r.sequences[n].same ? "" : " — ОТСТАЁТ ОТ ДАННЫХ ЦЕЛИ"}`).join(", ")}`);
  for (const d of r.schemaDiff ?? []) lines.push(`Отличие структуры: ${one(d)}`);
  return lines;
}

/** Кусок строки подключения без пароля: только чтобы понять, что за строка лежит в секрете. */
export function urlShape(raw) {
  const s = String(raw ?? "").trim().replace(/^["']|["']$/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  let tail = "";
  const rest = scheme ? s.slice(scheme[0].length) : s;
  const at = rest.lastIndexOf("@");
  if (at >= 0) {
    const after = rest.slice(at + 1);
    const q = after.indexOf("?");
    tail = q < 0 ? "без параметров" : `параметры: ${after.slice(q + 1).split("&").map((p) => p.split("=")[0]).join(",")}`;
  }
  const out = {
    length: s.length,
    lineBreaks: /[\r\n]/.test(String(raw ?? "")),
    spaces: /\s/.test(s),
    quotes: /^["']|["']$/.test(String(raw ?? "").trim()),
    scheme: scheme ? scheme[1].toLowerCase() : "(нет)",
    hasUser: at > 0 && rest.slice(0, at).includes(":"),
    hasPassword: at > 0 && rest.slice(0, at).includes(":") && rest.slice(rest.indexOf(":") + 1, at).length > 0,
    host: "?",
    port: null,
    database: "?",
    tail,
    parsed: "не разобрана",
  };
  if (scheme) {
    try {
      const u = parseUrl(s);
      out.host = u.host;
      out.port = u.port;
      out.database = u.database;
      out.parsed = "да";
    } catch (e) {
      out.parsed = `нет (${e.message})`;
    }
  }
  return out;
}

/**
 * Только чтение: сколько строк в каждой таблице и что со счётчиками. Нужно, чтобы видеть,
 * насколько источник и цель разошлись после переноса (источник живой и продолжает меняться).
 */
export async function counts(raw, applicationName = "prognoz-migrate-counts") {
  // Вход тот же, что и при переносе: пароль в [скобках] читается так же, иначе Supabase снова отвергнет вход.
  const db = await connectSource(raw, applicationName);
  db.on("error", () => {});
  try {
    const out = { tables: {}, status: {}, sequences: {}, maxId: null };
    for (const t of TABLES) {
      try {
        out.tables[t] = (await db.query(`select count(*)::int as n from public.${ident(t)}`)).rows[0].n;
      } catch (e) {
        out.tables[t] = `нет (${e?.code ?? "ошибка"})`;
      }
    }
    try {
      for (const r of (await db.query("select status, count(*)::int as n from public.predictions group by status order by status")).rows) out.status[r.status] = r.n;
      out.maxId = (await db.query("select coalesce(max(id), 0)::text as m from public.predictions")).rows[0].m;
    } catch {
      // таблицы прогнозов нет — считать нечего
    }
    try {
      for (const r of (await db.query("select sequencename, last_value from pg_sequences where schemaname = 'public'")).rows) out.sequences[r.sequencename] = r.last_value;
    } catch {
      // последовательностей нет или нет прав на них
    }
    try {
      out.connections = (await db.query(
        "select count(*)::int as total, count(*) filter (where state = 'idle')::int as idle, count(*) filter (where state = 'active')::int as active, current_setting('max_connections')::int as max_conn, coalesce((select string_agg(distinct coalesce(nullif(application_name, ''), 'без имени') || ':' || coalesce(state, '?'), ', ') from pg_stat_activity where datname = current_database()), '—') as who from pg_stat_activity where datname = current_database()",
      )).rows[0];
    } catch {
      // нет прав на pg_stat_activity
    }
    return out;
  } finally {
    await db.end().catch(() => {});
  }
}

/** Копия insertRows, но с обновлением уже существующих строк: повторный запуск ничего не портит. */
async function upsertRows(db, table, cols, rows) {
  if (!rows.length) return;
  const t = fq(table.table_schema, table.table_name);
  const colSql = cols.map((c) => ident(c.attname)).join(", ");
  const casts = cols.map((c) => (c.isArray || c.json ? "" : `::${castType(c)}`));
  const key = table.pkey.map((name) => ident(String(name)));
  const rest = cols.filter((c) => !table.pkey.includes(c.attname)).map((c) => `${ident(c.attname)} = excluded.${ident(c.attname)}`);
  if (!key.length) throw new Error(`в таблице ${table.table_name} нет первичного ключа, досинхронизировать её нельзя`);
  const conflict = rest.length ? `on conflict (${key.join(", ")}) do update set ${rest.join(", ")}` : `on conflict (${key.join(", ")}) do nothing`;
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    const params = [];
    const tuples = part
      .map((r) => `(${cols.map((c, j) => {
        params.push(bindValue(c, r[j]));
        return `$${params.length}${casts[j]}`;
      }).join(", ")})`)
      .join(", ");
    await db.query(`insert into ${t} (${colSql}) values ${tuples} ${conflict}`, params);
  }
}

/**
 * Досинхронизация: свежие строки источника дописываются в уже заполненную цель, существующие
 * обновляются, ничего не удаляется и не стирается. Нужна перед переключением сайта, чтобы
 * в цели оказались самые свежие данные (источник всё это время живёт и меняется).
 * Источник открывается только на чтение; в цель всё пишется одной транзакцией.
 */
export async function sync({ srcRaw, dstRaw, log = console.log, applicationName = "prognoz-migrate" }) {
  const { src: srcU, dst: dstU } = assertSafe(srcRaw, dstRaw);
  if (srcU.host.toLowerCase() === dstU.host.toLowerCase() && srcU.port === dstU.port && srcU.database === dstU.database)
    throw new Error("источник и цель — одна и та же база, досинхронизация отменена");
  const report = { ok: false, kind: "sync", step: "проверка строк подключения", tables: {}, sequences: {}, schemaDiff: [] };
  let src;
  let dst;
  try {
    report.step = "соединение с источником";
    src = await connectSource(srcRaw, `${applicationName}-src`, log);
    src.on("error", (e) => log(`Источник: соединение прервано (${maskSecrets(e?.message ?? e)})`));
    report.step = "соединение с целевой базой";
    dst = clientFor(dstRaw, `${applicationName}-dst`);
    dst.on("error", (e) => log(`Цель: соединение прервано (${maskSecrets(e?.message ?? e)})`));
    await dst.connect();

    report.step = "чтение структуры";
    await src.query("begin transaction isolation level repeatable read read only");
    const srcSchema = await introspect(src);
    const dstSchema = await introspect(dst);
    const srcTables = srcSchema.classes.filter(isTable).filter((c) => TABLES.includes(c.table_name));
    const dstTables = dstSchema.classes.filter(isTable);
    const missing = srcTables.filter((c) => !dstTables.some((d) => d.table_name === c.table_name)).map((c) => c.table_name);
    if (missing.length) throw new Error(`в целевой базе нет таблиц: ${missing.join(", ")} — сначала нужен обычный перенос в пустую базу`);

    report.step = "чтение данных источника";
    const tableNames = new Set(srcTables.map((c) => c.table_name));
    const tables = srcTables.map((c) => ({ ...c, cols: colsOfTable(srcSchema, c, tableNames), pkey: pkeyColsOf(srcSchema, c) }));
    const data = new Map();
    for (const t of tables) data.set(t.table_name, await fetchRows(src, srcSchema, t, t.cols, t.pkey));

    report.step = "запись в целевую базу";
    await dst.query("begin");
    try {
      for (const t of tables) {
        const rows = data.get(t.table_name);
        await upsertRows(dst, t, t.cols, rows);
        const total = (await dst.query(`select count(*)::int as n from public.${ident(t.table_name)}`)).rows[0].n;
        report.tables[t.table_name] = { source: rows.length, target: total, same: total >= rows.length };
        log(`  ${t.table_name}: в источнике ${rows.length}, в цели теперь ${total}`);
      }
      // Счётчик в цели должен быть не меньше, чем в источнике, и не меньше её собственных данных
      const seqSrc = await sequenceState(src, srcSchema);
      const seqDst = await sequenceState(dst, dstSchema);
      for (const s of srcSchema.sequences) {
        if (s.deptype === "i") continue;
        const fromSrc = seqSrc.get(s.seq_name);
        const fromDst = seqDst.get(s.seq_name);
        const used = s.used_by;
        let dataMax = null;
        if (used?.table_name && used?.col_name) {
          const r = await dst.query(`select max(${ident(used.col_name)})::text as m from public.${ident(used.table_name)}`);
          dataMax = r.rows[0].m;
        }
        const nums = [fromSrc?.last_value, fromDst?.last_value, dataMax].filter((v) => v !== null && v !== undefined && /^-?\d+$/.test(String(v))).map((v) => BigInt(String(v)));
        const want = nums.length ? nums.reduce((a, b) => (a >= b ? a : b)) : null;
        if (want === null) continue;
        await dst.query(`select setval($1, $2::bigint, true)`, [`public.${ident(s.seq_name)}`, String(want)]);
        report.sequences[s.seq_name] = { source: fromSrc?.last_value ?? null, target: String(want), same: true };
        log(`  последовательность ${s.seq_name}: выставлена в цели на ${want}`);
      }
      await dst.query("commit");
    } catch (e) {
      await dst.query("rollback").catch(() => {});
      throw new Error(`досинхронизация не удалась, цель осталась прежней: ${e.message}`);
    }
    report.ok = Object.values(report.tables).every((t) => t.same);
    report.step = report.ok ? "готово" : "в цели строк меньше, чем в источнике";
    return report;
  } catch (e) {
    report.error = maskSecrets(describeError(e));
    report.errorCode = e?.code ?? e?.cause?.code ?? null;
    e.report = report;
    throw e;
  } finally {
    await src?.end().catch(() => {});
    await dst?.end().catch(() => {});
  }
}

/**
 * Убрать матч в архив: событию в целевой базе ставится состояние «off» (матч не состоялся /
 * источник замолчал). Событие уходит из ленты, а прогнозы по нему приложение само переводит
 * в «возврат» при ближайшем проходе (правило: состояние off и больше 3 часов после старта).
 * Источник эту правку не затрёт (состояние не откатывается назад), а настоящий результат
 * от источника — наоборот, вернёт матч и рассчитает его. Нужен --archive=k1,k2,...
 */
/**
 * Чистка коэффициентов ниже 1.20 в сохранённых прогнозах.
 *
 * В рекомендациях модели (pick.recs) рынки с кф ниже 1.20 убираем; главный прогноз
 * с кф ниже 1.20 заменяем на самый вероятный из оставшихся рынков с кф от 1.20
 * (для «Магнитка — Динамо СПб» это «Х2 · Динамо СПб не проиграет»). Подходящей замены
 * нет — прогноз не трогаем, о нём пишем в отчёт.
 *
 * Изменения сразу подхватывает работающее приложение: у затронутых событий
 * обновляется updated_at, и через ~25 секунд pullChanges() применяет новые строки.
 */
export async function fixLowCoef(dstRaw, { apply = false, only = [], applicationName = "prognoz-migrate-coef" } = {}) {
  const u = parseUrl(dstRaw);
  if (/(^|\.)supabase\.(co|com)$/i.test(u.host)) throw new Error("чистить можно только целевую базу (Aiven), это похоже на Supabase");
  const db = clientFor(dstRaw, applicationName);
  db.on("error", () => {});
  const MIN = 1.2;
  const shown = (o, f) => o ?? f ?? null;
  const ok = (o, f) => {
    const c = shown(o, f);
    return c != null && c >= MIN;
  };
  const out = [];
  try {
    await db.connect();
    const { rows } = only.length
      ? await db.query("select event_key, home, away, pick from public.predictions where event_key = any($1)", [only])
      : await db.query("select event_key, home, away, pick from public.predictions where status = 'pending' and commence > now() - interval '6 hours' order by commence");
    for (const r of rows) {
      const pick = r.pick && typeof r.pick === "object" ? r.pick : null;
      if (!pick) continue;
      const recsAll = Array.isArray(pick.recs) ? pick.recs : [];
      const recs = recsAll.filter((x) => ok(x?.odds, x?.fair));
      const mainOk = ok(pick.odds, pick.fair);
      const droppedRecs = recsAll.length - recs.length;
      const dump = `главный «${pick.label}» odds=${pick.odds ?? "null"} fair=${pick.fair ?? "null"} p=${pick.p} | рекомендаций ${recsAll.length}, с кф от 1.20 ${recs.length}`;
      if (mainOk && !droppedRecs) {
        if (process.env.DUMP_ALL && process.env.DUMP_ALL !== "false") out.push({ key: r.event_key, match: `${r.home} — ${r.away}`, action: "всё в порядке", dump });
        continue;
      }
      if (!mainOk && !recs.length) {
        out.push({ key: r.event_key, match: `${r.home} — ${r.away}`, action: "оставлен как есть", why: `главный «${pick.label}» с кф ${shown(pick.odds, pick.fair)} ниже 1.20, замены с кф от 1.20 нет`, dump });
        continue;
      }

      let next = { ...pick, recs };
      let action = droppedRecs ? `убрано рынков из рекомендаций: ${droppedRecs}` : "без изменений";
      if (!mainOk) {
        const best = [...recs].sort((a, b) => (b?.p ?? 0) - (a?.p ?? 0))[0];
        const rest = recs.filter((x) => x !== best);
        const factors = (Array.isArray(pick.factors) ? pick.factors : []).filter((f) => !/кф/i.test(String(f)));
        next = {
          ...next,
          market: best.market,
          sel: best.sel,
          label: best.label,
          line: best.line ?? null,
          unit: best.unit ?? null,
          p: best.p,
          noVigP: best.noVigP ?? null,
          odds: best.odds ?? null,
          book: best.book ?? null,
          fair: best.fair,
          edge: best.edge ?? null,
          ev: best.ev ?? null,
          published: Boolean(best.safe),
          lowConf: false,
          fixedAt: Date.now(),
          recs: rest,
          factors: [best.odds ? `${best.book}: кф ${Number(best.odds).toFixed(2)}` : `Модельный кф ${Number(best.fair).toFixed(2)}`, ...factors],
          why: `Главный прогноз заменён: у прежнего «${pick.label}» кф ${shown(pick.odds, pick.fair)} ниже 1.20`,
        };
        action = `главный прогноз «${pick.label}» (кф ${shown(pick.odds, pick.fair)}) заменён на «${best.label}» (${Math.round((best.p ?? 0) * 100)}%, кф ${Number(shown(best.odds, best.fair)).toFixed(2)})`;
      }
      out.push({ key: r.event_key, match: `${r.home} — ${r.away}`, action, before: pick.label, after: next.label, newPick: next, dump: `главный «${pick.label}» odds=${pick.odds ?? "null"} fair=${pick.fair ?? "null"} p=${pick.p} | рекомендаций ${recsAll.length}, из них с кф от 1.20 ${recs.length}` });
    }
    if (apply) {
      await db.query("begin");
      try {
        for (const c of out) {
          if (!c.newPick) continue;
          await db.query("update public.predictions set pick = $2::jsonb, market = $3, probability = $4, odds = $5 where event_key = $1 and status = 'pending'", [
            c.key,
            JSON.stringify(c.newPick),
            c.newPick.market ?? null,
            c.newPick.p ?? null,
            c.newPick.odds ?? null,
          ]);
          // updated_at события — сигнал работающему приложению подтянуть новый прогноз
          await db.query("update public.events_cache set updated_at = now() where key = $1", [c.key]);
        }
        await db.query("commit");
      } catch (e) {
        await db.query("rollback").catch(() => {});
        throw new Error(`чистка не удалась, ничего не изменено: ${e.message}`);
      }
    }
    return { checked: rows.length, found: out, applied: apply };
  } finally {
    await db.end().catch(() => {});
  }
}

/**
 * Назначить главный прогноз события по рынку из его собственных рекомендаций.
 *   pickMain(dstRaw, key, "dc", "X2") — сделать главным «X2 · … не проиграет».
 * Прежний главный прогноз уходит в рекомендации, если его кф не ниже 1.20.
 */
/** Вероятности из котировок без маржи — тот же степенной метод, что и в модели (lib/model.ts). */
const noVig = (...odds) => {
  const q = odds.map((o) => 1 / o);
  const sum = q.reduce((t, x) => t + x, 0);
  if (sum <= 1 || q.some((x) => x >= 1)) return q.map((x) => x / sum);
  let [lo, hi] = [1, 4];
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (q.reduce((t, x) => t + x ** k, 0) > 1) lo = k;
    else hi = k;
  }
  const out = q.map((x) => x ** hi);
  const s = out.reduce((t, x) => t + x, 0);
  return out.map((x) => x / s);
};

/**
 * Собираем рынок, которого нет в сохранённых рекомендациях.
 * Основа — линия букмекера самого события (без маржи), а если у модели уже посчитаны
 * шансы на победу (pick.winP), смешиваем их поровну: так же поступает сама модель.
 */
function buildFromLine(ev, market, sel, modelWinP = null) {
  const line = ev?.line;
  const names = { home: ev?.home ?? "хозяева", away: ev?.away ?? "гости" };
  const mp = modelWinP && modelWinP.h != null && modelWinP.a != null ? modelWinP : null;
  const hasLine = Boolean(line && line.h > 1 && line.a > 1);
  if (!hasLine && !mp) return null;
  // Вероятности линии без маржи: [хозяева, ничья?, гости]
  const nv = hasLine ? (line.d ? noVig(line.h, line.d, line.a) : noVig(line.h, line.a)) : null;
  const nv3 = nv && line.d ? nv : nv ? [nv[0], null, nv[1]] : null;
  const lineP = (k) => {
    if (!nv3) return null;
    if (k === "1") return nv3[0];
    if (k === "2") return nv3[2];
    if (k === "1X") return nv3[1] != null ? nv3[0] + nv3[1] : nv3[0];
    return nv3[1] != null ? nv3[1] + nv3[2] : nv3[2];
  };
  const modelP = (k) => {
    if (!mp) return null;
    const d = mp.d ?? null;
    if (k === "1") return mp.h;
    if (k === "2") return mp.a;
    if (k === "1X") return d != null ? mp.h + d : mp.h;
    return d != null ? d + mp.a : mp.a;
  };
  const blendP = (k) => {
    const a = lineP(k);
    const b = modelP(k);
    if (a == null && b == null) return null;
    if (a == null) return b;
    if (b == null) return a;
    return 0.5 * a + 0.5 * b;
  };
  const build = (k, label) => {
    const pS = blendP(k);
    if (pS == null) return null;
    return {
      market,
      sel,
      label,
      line: null,
      p: Math.round(pS * 10000) / 10000,
      noVigP: lineP(k) != null ? Math.round(lineP(k) * 10000) / 10000 : null,
      odds: null,
      fair: Math.round((1 / pS) * 100) / 100,
      book: null,
      edge: null,
      ev: null,
      safe: false,
    };
  };
  if (market === "dc" && sel === "X2") return build("X2", `X2 · ${names.away} не проиграет`);
  if (market === "dc" && sel === "1X") return build("1X", `1X · ${names.home} не проиграет`);
  if (market === "ml" && sel === "1") return build("1", `П1 · ${names.home}`);
  if (market === "ml" && sel === "2") return build("2", `П2 · ${names.away}`);
  return null;
}

export async function pickMain(dstRaw, key, market, sel, { applicationName = "prognoz-migrate-pick" } = {}) {
  const u = parseUrl(dstRaw);
  if (/(^|\.)supabase\.(co|com)$/i.test(u.host)) throw new Error("менять можно только целевую базу (Aiven), это похоже на Supabase");
  const db = clientFor(dstRaw, applicationName);
  db.on("error", () => {});
  const MIN = 1.2;
  const shown = (o, f) => o ?? f ?? null;
  const ok = (o, f) => {
    const c = shown(o, f);
    return c != null && c >= MIN;
  };
  try {
    await db.connect();
    const { rows } = await db.query("select event_key, home, away, pick from public.predictions where event_key = $1 and status = 'pending'", [key]);
    if (!rows.length) throw new Error(`нет ожидающего прогноза по событию ${key}`);
    const r = rows[0];
    const pick = r.pick && typeof r.pick === "object" ? r.pick : null;
    if (!pick) throw new Error(`у события ${key} нет прогноза`);
    const recsAll = Array.isArray(pick.recs) ? pick.recs : [];
    let want = recsAll.find((x) => x?.market === market && x?.sel === sel);
    let built = false;
    if (!want) {
      // Рынка нет в сохранённых рекомендациях — собираем его из линии 1X2 события.
      const evRows = (await db.query("select payload from public.events_cache where key = $1", [key])).rows;
      const ev = evRows[0]?.payload ?? null;
      want = buildFromLine(ev, market, sel, pick.winP ?? null);
      if (!want) throw new Error(`в рекомендациях события ${key} нет рынка ${market}:${sel} (${recsAll.map((x) => `${x?.market}:${x?.sel}`).join(", ") || "ничего"}), и собрать его из линии события не удалось`);
      built = true;
    }
    if (!ok(want.odds, want.fair)) throw new Error(`у рынка ${want.label} кф ${shown(want.odds, want.fair)} ниже 1.20 — такой главный прогноз не ставим`);
    const rest = recsAll.filter((x) => x !== want && ok(x?.odds, x?.fair));
    if (ok(pick.odds, pick.fair) && !rest.some((x) => x.market === pick.market && x.sel === pick.sel))
      rest.unshift({ market: pick.market, sel: pick.sel, label: pick.label, line: pick.line ?? null, unit: pick.unit ?? null, p: pick.p, noVigP: pick.noVigP ?? null, odds: pick.odds ?? null, fair: pick.fair, book: pick.book ?? null, edge: pick.edge ?? null, ev: pick.ev ?? null, safe: Boolean(pick.published) });
    const factors = (Array.isArray(pick.factors) ? pick.factors : []).filter((f) => !/кф/i.test(String(f)));
    const next = {
      ...pick,
      market: want.market,
      sel: want.sel,
      label: want.label,
      line: want.line ?? null,
      unit: want.unit ?? null,
      p: want.p,
      noVigP: want.noVigP ?? null,
      odds: want.odds ?? null,
      book: want.book ?? null,
      fair: want.fair,
      edge: want.edge ?? null,
      ev: want.ev ?? null,
      published: Boolean(want.safe),
      lowConf: false,
      fixedAt: Date.now(),
      recs: rest,
      factors: [want.odds ? `${want.book}: кф ${Number(want.odds).toFixed(2)}` : `Модельный кф ${Number(want.fair).toFixed(2)}`, ...factors],
      why: `Главный прогноз назначен вручную: «${want.label}»${built ? " (собран из линии букмекера события)" : ""}`,
    };
    await db.query("begin");
    try {
      await db.query("update public.predictions set pick = $2::jsonb, market = $3, probability = $4, odds = $5 where event_key = $1 and status = 'pending'", [
        key,
        JSON.stringify(next),
        next.market ?? null,
        next.p ?? null,
        next.odds ?? null,
      ]);
      await db.query("update public.events_cache set updated_at = now() where key = $1", [key]);
      await db.query("commit");
    } catch (e) {
      await db.query("rollback").catch(() => {});
      throw new Error(`назначение не удалось, ничего не изменено: ${e.message}`);
    }
    return { key, match: `${r.home} — ${r.away}`, before: pick.label, beforeCoef: shown(pick.odds, pick.fair), after: next.label, afterP: next.p, afterCoef: shown(next.odds, next.fair), recs: rest.length, built };
  } finally {
    await db.end().catch(() => {});
  }
}

export async function archiveEvents(dstRaw, keys, applicationName = "prognoz-migrate-archive") {
  const u = parseUrl(dstRaw);
  if (/(^|\.)supabase\.(co|com)$/i.test(u.host)) throw new Error("архивировать можно только целевую базу (Aiven), это похоже на Supabase");
  if (!keys.length) throw new Error("не указаны ключи событий: --archive=ключ1,ключ2");
  const db = clientFor(dstRaw, applicationName);
  db.on("error", () => {});
  const out = [];
  try {
    await db.connect();
    const found = (await db.query("select key, payload->>'state' as state, payload->>'status' as status, payload->>'hs' as hs, payload->>'as' as as, updated_at from public.events_cache where key = any($1)", [keys])).rows;
    const missing = keys.filter((k) => !found.some((f) => f.key === k));
    await db.query("begin");
    try {
      for (const k of keys) {
        const r = await db.query(
          "update public.events_cache set payload = jsonb_set(jsonb_set(payload, '{state}', '\"off\"'::jsonb), '{status}', '\"Не состоялся\"'::jsonb), updated_at = now() where key = $1 returning key",
          [k],
        );
        out.push({ key: k, changed: r.rowCount === 1 });
      }
      await db.query("commit");
    } catch (e) {
      await db.query("rollback").catch(() => {});
      throw new Error(`архивирование не удалось, ничего не изменено: ${e.message}`);
    }
    return { before: found, missing, changed: out };
  } finally {
    await db.end().catch(() => {});
  }
}

async function main() {
  const srcRaw = process.env.SOURCE_URL;
  const dstRaw = process.env.TARGET_URL;
  // Сводка и файл отчёта видны, даже если журнал запуска не скачивается; запись отчёта не должна помешать переносу.
  const finish = (code, report) => {
    if (report) {
      try {
        if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(report), "utf8");
      } catch (e) {
        console.error(`Не удалось записать сводку: ${e?.message ?? e}`);
      }
      try {
        if (process.env.MIGRATE_SUMMARY_FILE) appendFileSync(process.env.MIGRATE_SUMMARY_FILE, summaryMarkdown(report), "utf8");
      } catch (e) {
        console.error(`Не удалось записать сводку в файл: ${e?.message ?? e}`);
      }
      try {
        if (process.env.MIGRATE_REPORT_FILE) writeFileSync(process.env.MIGRATE_REPORT_FILE, reportLines(report).join("\n") + "\n", "utf8");
      } catch (e) {
        console.error(`Не удалось записать отчёт в файл: ${e?.message ?? e}`);
      }
    }
    process.exit(code);
  };
  if (process.env.CONFIRM !== "yes") {
    console.error("Защита от случайного запуска: задайте CONFIRM=yes. Целевая база должна быть пустой, из источника данные только читаются.");
    finish(2);
  }
  if (!srcRaw || !dstRaw) {
    console.error("Нужны переменные SOURCE_URL и TARGET_URL (строки подключения postgres://...).");
    finish(2);
  }
  // Строка в журнал, в сводку и в файл отчёта; в GitHub Actions ещё и пометкой запуска.
  const say = (line, annotate, title = "Разбор строки подключения") => {
    console.log(line);
    // Пометка запуска GitHub Actions видна через API без скачивания журнала; в ней нет ни пароля, ни содержимого полей.
    if (annotate && process.env.GITHUB_ACTIONS === "true")
      console.log(`::notice title=${title}::${line.replace(/%/g, "%25").replace(/[\r\n]+/g, " ")}`);
    try {
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`, "utf8");
      if (process.env.MIGRATE_REPORT_FILE) appendFileSync(process.env.MIGRATE_REPORT_FILE, line + "\n", "utf8");
    } catch {
      // отчёт не записался — не беда, строка уже в журнале
    }
  };
  // --check: только показать, как поняты строки подключения (без пароля), никуда не подключаться
  if (process.argv.includes("--check")) {
    for (const [name, raw] of [["SOURCE_URL", srcRaw], ["TARGET_URL", dstRaw]]) {
      const shape = urlShape(raw);
      const line = `${name}: длина ${shape.length}, схема ${shape.scheme}, хост ${shape.host}, порт ${shape.port}, база ${shape.database}, пользователь ${shape.hasUser ? "есть" : "НЕТ"}, пароль ${shape.hasPassword ? "есть" : "НЕТ"}, ${shape.tail}, перенос строки ${shape.lineBreaks ? "ЕСТЬ" : "нет"}, пробелы ${shape.spaces ? "ЕСТЬ" : "нет"}, кавычки ${shape.quotes ? "ЕСТЬ" : "нет"}, разбор: ${shape.parsed}`;
      say(line, false);
      say(`${name}, без пароля и содержимого полей: ${safeUrlLine(raw)}`, true);
      let hints = [];
      try {
        hints = passwordHints(parseUrl(raw).password);
      } catch {
        // строка не разбирается — приметы пароля не достать
      }
      for (const h of hints) say(`${name}, пароль: ${h}`, true);
    }
    process.exit(0);
  }
  // --counts: только чтение. Сколько строк в источнике и в цели — видно, насколько они разошлись.
  if (process.argv.includes("--counts")) {
    let bad = 0;
    for (const [name, raw] of [["Источник (Supabase)", srcRaw], ["Цель (Aiven)", dstRaw]]) {
      try {
        const c = await counts(raw);
        say(`${name}: ${safeUrlLine(raw)}`, true, "Что в базе сейчас");
        say(`${name}: строк по таблицам — ${Object.entries(c.tables).map(([k, v]) => `${k} ${v}`).join(", ")}`, true, "Что в базе сейчас");
        say(
          `${name}: прогнозы по состоянию — ${Object.keys(c.status).length ? Object.entries(c.status).map(([k, v]) => `${k} ${v}`).join(", ") : "нет таблицы"}, наибольший id ${c.maxId ?? "—"}, последовательности — ${Object.entries(c.sequences).map(([k, v]) => `${k} ${v ?? "не использовалась"}`).join(", ") || "нет"}`,
          true,
          "Что в базе сейчас",
        );
        if (c.connections) say(`${name}: соединений сейчас ${c.connections.total} из ${c.connections.max_conn} (активных ${c.connections.active}, свободных ${c.connections.idle}) — ${c.connections.who}`, true, "Что в базе сейчас");
      } catch (e) {
        bad++;
        say(`${name}: посчитать не удалось (${maskSecrets(describeError(e))})`, true, "Что в базе сейчас");
      }
    }
    process.exit(bad ? 1 : 0);
  }
  // --archive: убрать перечисленные матчи в архив (событию ставится состояние «off»)
  const archiveArg = process.argv.find((a) => a.startsWith("--archive="));
  if (archiveArg) {
    const keys = archiveArg.slice("--archive=".length).split(",").map((s) => s.trim()).filter(Boolean);
    let code = 1;
    try {
      const r = await archiveEvents(dstRaw, keys);
      for (const b of r.before) say(`БЫЛО ${b.key}: state=${b.state} счёт ${b.hs ?? "—"}:${b.as ?? "—"} статус «${b.status ?? ""}»`, true, "Архив матчей");
      for (const m of r.missing) say(`НЕ НАЙДЕН в целевой базе: ${m}`, true, "Архив матчей");
      for (const c of r.changed) say(`${c.changed ? "УБРАН В АРХИВ" : "НЕ ИЗМЕНЁН"} ${c.key}`, true, "Архив матчей");
      say("Готово: события ушли в архив. Приложение само переведёт прогнозы по ним в «возврат» в ближайшие минуты.", true, "Архив матчей");
      code = 0;
    } catch (e) {
      say(`Архивирование НЕ выполнено: ${maskSecrets(describeError(e))}`, true, "Архив матчей");
      code = 1;
    }
    process.exit(code);
  }
  // --coef: чистка коэффициентов ниже 1.20 в сохранённых прогнозах (--coef-apply применить)
  const coefArg = process.argv.find((a) => a.startsWith("--coef"));
  if (coefArg) {
    const apply = process.argv.includes("--coef-apply");
    const only = (process.argv.find((a) => a.startsWith("--coef-keys=")) ?? "").slice("--coef-keys=".length).split(",").map((s) => s.trim()).filter(Boolean);
    let code = 1;
    try {
      const r = await fixLowCoef(dstRaw, { apply, only });
      say(`Проверено ожидающих прогнозов: ${r.checked}. Затронуто: ${r.found.length}.`, true, "Коэффициенты 1.20");
      for (const c of r.found) say(`${c.key} | ${c.match}: ${c.action}${c.why ? ` — ${c.why}` : ""}${c.dump ? ` || ${c.dump}` : ""}`, true, "Коэффициенты 1.20");
      say(apply ? "Готово: изменения записаны, приложение подхватит их в течение минуты." : "Это была проверка без записи. Для записи нужен --coef-apply.", true, "Коэффициенты 1.20");
      code = 0;
    } catch (e) {
      say(`Чистка НЕ выполнена: ${maskSecrets(describeError(e))}`, true, "Коэффициенты 1.20");
      code = 1;
    }
    process.exit(code);
  }
  // --setpick=ключ:рынок:исход — назначить главный прогноз из рекомендаций события
  const setArg = process.argv.find((a) => a.startsWith("--setpick="));
  if (setArg) {
    const [key, market, sel] = setArg.slice("--setpick=".length).split(":").map((s) => s.trim());
    let code = 1;
    try {
      const r = await pickMain(dstRaw, key, market, sel);
      say(`НАЗНАЧЕН ${r.key} | ${r.match}: было «${r.before}» (кф ${r.beforeCoef ?? "—"}), стало «${r.after}» (${Math.round((r.afterP ?? 0) * 100)}%, кф ${r.afterCoef ?? "—"}), в рекомендациях осталось ${r.recs} рынков.${r.built ? " Рынок собран из линии букмекера события." : ""}`, true, "Главный прогноз");
      code = 0;
    } catch (e) {
      say(`НЕ НАЗНАЧЕН: ${maskSecrets(describeError(e))}`, true, "Главный прогноз");
      code = 1;
    }
    process.exit(code);
  }
  // --sync: дописать в цель свежие строки источника. Ничего не удаляет, источник только читается.
  if (process.argv.includes("--sync")) {
    let report;
    let code = 1;
    try {
      say("ВНИМАНИЕ: досинхронизацию делают ДО переключения сайта на Aiven. Если сайт уже работает на Aiven, запускать её нельзя — она перезапишет свежие данные старыми.", true, "Досинхронизация");
      report = await sync({ srcRaw, dstRaw, log: (s) => say(s, true, "Досинхронизация") });
      say("Досинхронизация выполнена: в цели теперь не меньше строк, чем в источнике.", true, "Досинхронизация");
      code = 0;
    } catch (e) {
      report = e?.report ?? { ok: false, step: "не начата", tables: {}, sequences: {}, schemaDiff: [] };
      say(`Досинхронизация НЕ выполнена. Последний шаг: ${report.step}. Причина: ${maskSecrets(describeError(e))}`, true, "Досинхронизация");
      code = 1;
    }
    for (const l of reportLines(report)) say(l, true, "Досинхронизация");
    finish(code, report);
  }
  let code = 1;
  let report;
  try {
    report = await migrate({ srcRaw, dstRaw });
    console.log(report.ok ? "ГОТОВО: данные перенесены и совпали." : "ПРОВЕРКА НЕ ПРОЙДЕНА: расхождения выше.");
    code = report.ok ? 0 : 1;
  } catch (e) {
    report = e?.report ?? { ok: false, step: "не начат", targetStarted: false, tables: {}, sequences: {}, schemaDiff: [] };
    console.error(`ОШИБКА: ${describeError(e)}`);
    console.error(`Последний шаг: ${report.step}`);
    code = 1;
  }
  // После отказа отдельно смотрим, что осталось в цели (только чтение)
  if (!report.ok) {
    try {
      report.targetCheck = await targetState(dstRaw);
      console.log(report.targetCheck.empty ? "Целевая база после запуска: пустая." : `Целевая база после запуска: не пустая, объектов: ${report.targetCheck.objects.length}.`);
    } catch (e) {
      report.targetCheck = { error: maskSecrets(describeError(e)) };
    }
  }
  finish(code, report);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
