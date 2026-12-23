# ПРОГНОЗ. — Автономная аналитическая платформа спортивных прогнозов

Полноценное веб-приложение на **Next.js (App Router) + TypeScript + Tailwind CSS + Drizzle ORM (PostgreSQL)** с непрерывным конвейером прогнозов (`≥ 80` на сегодня и `≥ 80` на завтра), единым адаптивным шаблоном аналитики события `EventAnalytics` и виртуальным онлайн-банком `1 000 000 ₽` (±5 000 ₽).

## Ключевые возможности

- **Все виды спорта и киберспорт**: Футбол (*Dixon-Coles*), Хоккей (*Negative Binomial*), Баскетбол (*Dynamic Pace-Sigma*), Теннис (*ATP/WTA Rankings + покрытие*), Волейбол (*Markov Set-Chain*) и Киберспорт (*Dota 2, CS2, LoL, Valorant*).
- **Многоуровневые источники и fallback**:
  - Хоккей: `KHL.ru (webcaster)`, `NHL.com API`, `DailyFaceoff`, `ESPN NHL`, `Flashscore`.
  - Футбол / Баскетбол / Теннис / Волейбол: `ESPN Site API v2` (только для покрываемых лиг), `ATP/WTA Rankings`, `Flashscore Multi-Geo Odds` (`Betfair`, `bet365`, `Fonbet`, `1xBet`, `Winline`, `Betboom`, `Tipsport`) и опционально `The Odds API (Pinnacle)`.
- **Калибровка и контроль качества**: no-vig вероятности, `edge ≥ +3%`, `EV ≥ +3%`, `p_model ≥ 68%`, `кф ≥ 1.20`, out-of-sample калибровка **Platt scaling**, метрики **Brier Score**, **Log-Loss**, **CLV** и разбор промахов (`variance / model_error / external_shock`).
- **Автономная работа в проде**: все внешние запросы проксируются через серверные маршруты Next.js (`/api/snapshot`, `/api/match`, `/api/img`, `/api/cron`) без ошибок CORS. Работает как с PostgreSQL (Neon / Supabase), так и полностью без БД (serverless-кэш + `localStorage`).

---

## Ежечасный расчёт

Бесплатный тариф Vercel запускает `/api/cron` раз в сутки, поэтому каждый час его вызывает GitHub: `.github/workflows/hourly.yml`. Ключ `CRON_SECRET` должен совпадать в переменных Vercel и в секретах репозитория (*Settings → Secrets and variables → Actions*).

## Лимиты бесплатного тарифа и запасной режим

Текущая БД — Supabase Free. Лимиты: session pooler ~15 клиентов на проект, 500 МБ хранилища. Поэтому пул на экземпляр — максимум 1 соединение, таймауты запросов, а `prune()` удаляет события старше 8 дней.

Если база недоступна (квота, пауза проекта, сеть), сайт **не падает**: `boot()` работает в памяти и собирает данные заново, а `monitor.yml` каждые 30 минут проверяет `/api/health` и `/api/snapshot`, при пустом сайте сам запускает `/api/cron` и пишет результат в `diag/latest.txt`. Как только БД оживёт, архив и банк подгрузятся из неё автоматически. Ежечасный cron дополнительно не даёт проекту Supabase уснуть от бездействия.

## Быстрый публичный деплой (без плашки песочницы)

### Вариант 1: Vercel (рекомендуется — бесплатный домен `*.vercel.app`)
1. Экспортируйте проект в свой GitHub-репозиторий.
2. Зайдите на [vercel.com/new](https://vercel.com/new) и импортируйте репозиторий.
3. (Рекомендуется для вечного общего архива банка) Подключите бесплатную БД **Neon Postgres** во вкладке *Storage* — переменная `DATABASE_URL` добавится автоматически. Таблицы создаются сами при первом запуске (`ensureSchema`).
4. При желании задайте `ODDS_API_KEY` и `CRON_SECRET` по образцу из `.env.example`.
5. Нажмите **Deploy** — через ~60 секунд сайт откроется по чистому публичному адресу `https://<ваш-проект>.vercel.app`. Планировщик из `vercel.json` (`/api/cron`) и клиентский таймер (90 сек) будут обновлять матчи и рассчитывать банк автоматически.

### Вариант 2: Netlify (`*.netlify.app`)
1. Импортируйте GitHub-репозиторий в [app.netlify.com](https://app.netlify.com).
2. Конфигурация сборки (`npm run build`) уже прописана в `netlify.toml`.
3. Добавьте `DATABASE_URL` (например из бесплатного [neon.tech](https://neon.tech) или [supabase.com](https://supabase.com)) в *Site configuration → Environment variables* и нажмите **Deploy site**.

### Локальная проверка и сборка
```bash
npm install
cp .env.example .env # укажите DATABASE_URL при наличии локального/облачного Postgres
npm run build
npm run start
```
