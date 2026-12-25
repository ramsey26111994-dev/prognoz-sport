# Замена Supabase на Aiven Free — подготовка (прод не трогаем)

Почему Aiven, а не «50 ГБ»: у нас база весит ~0,06 ГБ, а лимит Supabase Free
сгорает по **egress 5 ГБ/мес**. У Aiven Free:
- 1 GB storage, 1 CPU, 1 GB RAM, dedicated VM, без карты, без срока [1](https://aiven.io/free-postgresql-database)
- networking costs включены в бесплатный тариф (egress не ограничен как на Supabase) [1](https://aiven.io/free-postgresql-database)
- бэкапы включены, есть pg_restore-совместимый managed PostgreSQL

Минусы: нет connection pooling, `max_connections = 20`, сервис может
отключаться при долгой неактивности (у нас polling постоянный — неактивности нет).

Код приложения менять НЕ нужно: `src/db/index.ts` берёт `DATABASE_URL`,
а `sslmode=require` в строке Aiven сам включает TLS (см. `useSsl`).
Пул `max: 1` на экземпляр — 20 соединений хватает (Vercel Hobby ≤ 10 параллельных).

## Вариант А — миграция одной кнопкой (без компьютера)

1. Создать аккаунт Aiven (email, без карты) → New Service → PostgreSQL → Free plan.
   Записать connection string (URI) из Service Details.
2. В GitHub (Settings → Secrets → Actions) добавить два секрета:
   - `SUPABASE_DIRECT_URL` — Supabase Dashboard → Connect → Direct connection (порт **5432**).
   - `AIVEN_DATABASE_URL` — connection string из Aiven.
3. Actions → «Миграция Supabase → Aiven» → Run workflow → в поле `confirm`
   ввести `migrate-aiven`. Workflow сам сделает дамп, восстановление и проверку
   счётчиков таблиц. Дамп сохранится как артефакт на 3 дня.
4. Дальше — шаги 4–5 ниже (смена `DATABASE_URL` в Vercel).

## Вариант Б — вручную (нужен компьютер с psql)

1. Создать аккаунт Aiven (email, без карты) → New Service → PostgreSQL → Free plan.
   Записать connection string (URI) и пароль из Service Details.
2. Дамп Supabase (прямой порт 5432, НЕ pooler 6543) — скрипт уже есть:

   ```bash
   SOURCE_DATABASE_URL='postgresql://postgres:***@db-xxx.supabase.co:5432/postgres?sslmode=require' \
     ./scripts/oracle-dump.sh
   ```

3. Восстановить в Aiven (цель пересоздаётся; Supabase не трогается):

   ```bash
   CONFIRM=oracle-restore \
   TARGET_DATABASE_URL='<connection string Aiven, sslmode=require>' \
     ./scripts/oracle-restore.sh backup/prognoz-YYYYMMDD-HHMMSS.dump
   ```

   > Скрипт назван oracle-*, но работает с любыми Postgres-URL: только SOURCE/TARGET.

4. Проверить на staging: временно задать `DATABASE_URL` (Aiven) в Vercel Preview
   проекта, открыть предпросмотр, проверить `/api/health` → `db: ok`, банк, счётчики.
5. Cutover: заменить `DATABASE_URL` (Production + Preview) в Vercel на строку Aiven.
   Supabase оставить как резерв ≥ 1 недели. Откат — вернуть старый `DATABASE_URL`.

## Что НЕ делать

- Не удалять Supabase и не менять `DATABASE_URL` в Production до проверки шага 4.
- Не восстанавливать дамп в Supabase (там и так живые данные).
