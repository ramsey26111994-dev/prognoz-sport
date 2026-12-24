# Перенос на Oracle Always Free — подготовка (прод не трогаем)

Всё в этой папке и `scripts/oracle-*.sh` — только подготовка. Пока не выполнены
шаги cutover ниже, сайт продолжает работать на **Vercel + Supabase** без изменений:
ни одна переменная окружения, ни DNS, ни `DATABASE_URL` не меняются.

## Почему перенос

- Vercel Hobby: лимит частоты сборок срабатывает при ~10 PR/день — деплой
  висит 10–30 мин на backoff. GitHub Actions для публичного репозитория
  без лимита минут (монитор + hourly ≈ 30 мин/сутки) — GitHub не проблема.
- Supabase Free: лимит — egress (5 ГБ/мес), а не размер БД; он уже был на 152%.
- Oracle Always Free: 2 OCPU / 12 GB / 200 GB, 10 ТБ egress в месяц — бесплатно,
  Postgres локально на той же VM → egress уходит в ноль.

## 1. Создать VM (один раз, вручную)

1. Oracle Cloud → Compute → Create instance → **Always Free eligible**:
   A1 Flex, 2 OCPU / 12 GB (или 1 OCPU / 6 GB — тоже хватит), Ubuntu 24.04,
   volume 200 GB. **Home region — Франкфурт или Париж** (выбор навсегда, менять нельзя).
2. В Network Security Group / Security List открыть входящие: **22, 80, 443**.
3. SSH на VM, установить Docker:

```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-plugin postgresql-client
sudo usermod -aG docker $USER && newgrp docker
```

## 2. Развернуть приложение (пока без cutover)

Быстрый путь на свежей VM — один скрипт (ставит Docker, клонирует, генерирует
секреты в `.env`, собирает и поднимает стек, ждёт `/api/health`):

```bash
curl -fsSL https://raw.githubusercontent.com/ramsey26111994-dev/prognoz-sport/main/deploy/oracle/install.sh | bash
```

Вручную (тот же результат):

```bash
git clone https://github.com/ramsey26111994-dev/prognoz-sport.git
cd prognoz-sport
cp deploy/oracle/.env.example deploy/oracle/.env
# заполнить .env: POSTGRES_PASSWORD (openssl rand -hex 24), CRON_SECRET (тот же, что в Vercel),
# ODDS_API_KEY, NEXT_PUBLIC_SITE_URL, DOMAIN=localhost пока
cd deploy/oracle
docker compose up -d --build
docker compose logs -f app        # первый старт: boot() + первый сбор
curl -s localhost:3000/api/health # {"ok":true,...}
```

**Важное отличие от Vercel:** `SERVERLESS_MODE` НЕ выставляем. На persistent-сервере
`loops()` в `src/lib/engine.ts` запускаются сами: лайв, мир, киберспорт, рейтинги,
экспрессы, конвейер аналитики (5 воркеров), flush каждые 15 с, уборка каждый час.

## 3. Перенести данные

```bash
cd ~/prognoz-sport
# 1) Дамп Supabase (прямой порт 5432, НЕ pooler 6543)
SOURCE_DATABASE_URL='postgresql://postgres:***@db-xxx.supabase.co:5432/postgres?sslmode=require' \
  ./scripts/oracle-dump.sh
# 2) Восстановить в локальный Postgres (цель пересоздаётся; Supabase не трогается)
CONFIRM=oracle-restore \
TARGET_DATABASE_URL='postgres://prognoz:<POSTGRES_PASSWORD>@localhost:5432/prognoz' \
  ./scripts/oracle-restore.sh backup/prognoz-YYYYMMDD-HHMMSS.dump
```

> Локальный Postgres в compose не проброшен наружу — для restore пробросить
> порт временно: добавить в сервис `db` строку `ports: ["127.0.0.1:5432:5432"]`,
> восстановить, затем убрать и `docker compose up -d` (безопасность прежде всего).
> Альтернатива: восстановить через `docker compose exec db pg_restore …`
> (нужен дамп внутри контейнера: `docker cp`).

Проверка после restore: `docker compose logs app` — «восстановлено событий: …,
прогнозов: …», `/api/health` отдаёт `db: ok`.

## 4. Фоновые задачи на Oracle

`loops()` покрывают почти всё. Дополнительно — cron для `/api/cron` (как hourly.yml):

```cron
17 * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron >/dev/null 2>&1
```

## 5. Cutover (только по вашему сигналу)

1. Убедиться: Oracle отдаёт актуальный снапшот, банк и «Задержка матча» на месте.
2. Подключить домен: `DOMAIN=prognoz-sport.ru` в `.env`, `NEXT_PUBLIC_SITE_URL`
   на тот же домен, `docker compose up -d`. Caddy сам выпустит HTTPS.
3. DNS: A-запись домена → публичный IP VM. Vercel и Supabase при этом
   **остаются нетронутыми** как резерв.
4. Отвалится ли что-то — откат: вернуть DNS на Vercel. Данные на Oracle
   после cutover синхронизируются только вперёд (Supabase остаётся бэкапом
   на момент последнего дампа).

## 6. Что НЕ делать

- Не запускать `oracle-restore.sh` с `TARGET_DATABASE_URL`, указывающим на Supabase.
- Не удалять Supabase и Vercel проект, пока Oracle не отработал ≥ 1 недели.
- Не коммитить `deploy/oracle/.env` (в `.gitignore` уже `*.env`-паттерны — проверить).
