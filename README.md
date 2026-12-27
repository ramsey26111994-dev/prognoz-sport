# ПРОГНОЗ. — Автономная аналитическая платформа спортивных прогнозов

Полноценное веб-приложение на **Next.js (App Router) + TypeScript + Tailwind CSS + Drizzle ORM (PostgreSQL)** с непрерывным конвейером прогнозов (`≥ 80` на сегодня и `≥ 80` на завтра), единым адаптивным шаблоном аналитики события `EventAnalytics` и виртуальным онлайн-банком `1 000 000 ₽` (±5 000 ₽).

## Ключевые возможности

- **Все виды спорта и киберспорт**: Футбол (*Dixon-Coles*), Хоккей (*Negative Binomial*), Баскетбол (*Dynamic Pace-Sigma*), Теннис (*ATP/WTA Rankings + покрытие*), Волейбол (*Markov Set-Chain*) и Киберспорт (*Dota 2, CS2, LoL, Valorant*).
- **Многоуровневые источники и fallback**:
  - Хоккей: `KHL.ru (webcaster)`, `NHL.com API`, `DailyFaceoff`, `ESPN NHL`, `Flashscore`.
  - Футбол / Баскетбол / Теннис / Волейбол: `ESPN Site API v2` (только для покрываемых лиг), `ATP/WTA Rankings`, `Flashscore Multi-Geo Odds` (`Betfair`, `bet365`, `Fonbet`, `1xBet`, `Winline`, `Betboom`, `Tipsport`) и опционально `The Odds API (Pinnacle)`.
  - Теннис: опционально `LiveTennisAPI FREE` — запасной список live/upcoming-матчей и текущий счёт; без ключа источник не вызывается.
  - Теннис и киберспорт: опционально `MoviOdds FREE` — предматчевые коэффициенты **только bet365** для тенниса, CS2, Dota 2, LoL и других покрытых дисциплин; без `MOVIODDS_API_KEY` источник не вызывается.
- **Калибровка и контроль качества**: no-vig вероятности, `edge ≥ +3%`, `EV ≥ +3%`, `p_model ≥ 68%`, `кф ≥ 1.20`, out-of-sample калибровка **Platt scaling**, метрики **Brier Score**, **Log-Loss**, **CLV** и разбор промахов (`variance / model_error / external_shock`).
- **Автономная работа в проде**: все внешние запросы проксируются через серверные маршруты Next.js (`/api/snapshot`, `/api/match`, `/api/img`, `/api/cron`) без ошибок CORS. Работает как с PostgreSQL (Neon / Supabase), так и полностью без БД (serverless-кэш + `localStorage`).

---

## Ежечасный расчёт

Бесплатный тариф Vercel запускает `/api/cron` раз в сутки, поэтому каждый час его вызывает GitHub: `.github/workflows/hourly.yml`. Ключ `CRON_SECRET` должен совпадать в переменных Vercel и в секретах репозитория (*Settings → Secrets and variables → Actions*).

## Лимиты бесплатного тарифа и запасной режим

Текущая БД — Supabase Free. Лимиты: session pooler ~15 клиентов на проект, 500 МБ хранилища. Поэтому пул на экземпляр — максимум 1 соединение, таймауты запросов, а `prune()` удаляет события старше 8 дней.

Если база недоступна (квота, пауза проекта, сеть), сайт **не падает**: `boot()` работает в памяти и собирает данные заново, а `monitor.yml` каждые 30 минут проверяет `/api/health` и `/api/snapshot`, при пустом сайте сам запускает `/api/cron` и пишет результат в `diag/latest.txt`. Как только БД оживёт, архив и банк подгрузятся из неё автоматически. Ежечасный cron дополнительно не даёт проекту Supabase уснуть от бездействия.

## LiveTennisAPI для тенниса (опционально)

Получите бесплатный ключ на [livetennisapi.com/subscribe/free](https://livetennisapi.com/subscribe/free) и задайте `LIVETENNISAPI_KEY` в переменных Vercel/Netlify или в GitHub secrets для локального запуска. Ключ читается только серверным кодом и отправляется в `Authorization: Bearer …`; его не нужно и нельзя добавлять как `NEXT_PUBLIC_…`.

При наличии ключа проект дополняет теннисную ленту данными `GET /matches?status=live|upcoming`, включая текущий счёт. Для уже известных теннисных id также делается ограниченная сверка через бесплатный `GET /matches/{id}`: финиш принимается только при явном завершении и корректном финальном сете; отказ и неявка переводят ставку в возврат, а unresolved/abandoned/default не превращаются в выдуманный результат. Completed-history listing и поиск архива по именам не используются.

Flashscore остаётся основным источником: secondary score не перезаписывает его хороший счёт. API-only матчи не получают фиктивный Flashscore `ref`, поэтому не отправляют id LiveTennisAPI в H2H, odds или rankings.

Free tariff — **30 запросов в минуту и 100 в день**. Ответы кэшируются, live-лента обновляется не чаще раза в 20 минут, а фоновая сверка ограничена двумя известными id каждые 2 часа; открытие карточки может использовать кэшированный detail-ответ. Detail-сверки имеют отдельный бюджет, запросы не повторяются автоматически после 429. Небольшой локальный дневной бюджет защищает serverless-обновления; он не является глобальным счётчиком нескольких экземпляров. История/H2H, bookmaker prices, rankings listing, model probabilities/analysis и WebSocket в эту интеграцию не входят; модель и пороги прогнозов не меняются.

## MoviOdds для тенниса и киберспорта (опционально)

Бесплатный ключ создаётся на [moviodds.com/account](https://moviodds.com/account) и добавляется только как серверная переменная `MOVIODDS_API_KEY` в Vercel/Netlify или локальном `.env`. Не отправляйте ключ в чат и не добавляйте его как `NEXT_PUBLIC_…`.

Интеграция читает `GET /odds?sport=tennis` и `GET /odds?sport=esports` с заголовком `X-API-Key`, кэширует board на 15 минут и не использует WebSocket. На странице тарифа Free указано 5 000 запросов в месяц и 30 в минуту, но фактические лимиты и live-ответ ещё не проверялись. Источник отдаёт **исключительно bet365**, поэтому это дополнительная линия, а не независимый многобукмекерский агрегатор. Для сравнения сохраняются также линии Flashscore и The Odds API там, где они уже покрывают событие.

Матч принимается только при сопоставлении **обеих сторон и времени старта**; развернутые и сокращённые имена вроде `Sinner J.` / `Jannik Sinner` поддерживаются, а неоднозначные совпадения отбрасываются. Suspended, stale, in-play и period-qualified per-set/per-map quote не используются. Для киберспорта сейчас включен только upcoming-режим: live-расчёт не добавляется. Поддерживаются match winner, full-match total games/maps и game/map handicap там, где provider реально отдаёт обе стороны рынка. Одинаковые котировки именованного рынка и grid объединяются; если цены одной линии различаются, линия пропускается.

Наличие коэффициентов само по себе не создаёт прогноз: модель по-прежнему требует независимой формы, H2H или рейтинга. Если их нет, карточка показывает реальную линию и честно объясняет, почему главного прогноза пока нет. После добавления ключа нужно перезапустить расчёт `/api/cron`; живой ответ провайдера до этого не проверяется.

## OddsPapi для киберспорта (опционально, требует live-проверки)

OddsPapi v4 добавляется только серверной переменной `ODDSPAPI_KEY` (не `NEXT_PUBLIC_…` и не в чат). Адаптер поддерживает Dota 2, CS2, LoL и Valorant, но ID спортивных дисциплин берутся из `/v4/sports`, а market/outcome IDs — из `/v4/markets`; примеры ID из документации не hardcodeятся.

Для upcoming-матчей адаптер использует `/v4/fixtures` и `/v4/odds`, для settled fixtures — `/v4/historical-odds`. Сопоставление требует обеих сторон, совместимого турнира и близкого времени старта; неоднозначные матчи отбрасываются. Используются только активные whole-match winner рынки без exchanges, player props и period-qualified линий. Текущие ответы кэшируются на 5 минут, справочники — на 7 дней, история settled fixture — на 7 дней. Запросы к одному endpoint сериализуются с documented интервалами; автоматических tight retry нет.

Free tariff в документации: 250 запросов в месяц, current odds/reference calls расходуют квоту, historical odds не расходует квоту, но на Free работает только для `statusId=2` и требует не более трёх bookmakers. **Фактическая доступность четырёх дисциплин, bookmakers и истории конкретным ключом ещё не проверена.** Также перед публичным запуском нужно подтвердить право показа/распространения данных в [terms](https://oddspapi.io/us/legal/terms): standalone resale/repackaging/redistribution там ограничены. Исторический снимок не должен считаться официальной opening/closing линией без отдельной проверки.

Для безлимитной проверки аккаунта без вывода ключа задайте `ODDSPAPI_KEY` в server environment и запустите `npx tsx scripts/oddspapi-account.ts`. Скрипт печатает только sanitized subscription/sport/bookmaker/quota fields; raw account response и URL с `apiKey` не логируются.

## Быстрый публичный деплой (без плашки песочницы)

### Вариант 1: Vercel (рекомендуется — бесплатный домен `*.vercel.app`)
1. Экспортируйте проект в свой GitHub-репозиторий.
2. Зайдите на [vercel.com/new](https://vercel.com/new) и импортируйте репозиторий.
3. (Рекомендуется для вечного общего архива банка) Подключите бесплатную БД **Neon Postgres** во вкладке *Storage* — переменная `DATABASE_URL` добавится автоматически. Таблицы создаются сами при первом запуске (`ensureSchema`).
4. При желании задайте `ODDS_API_KEY`, `MOVIODDS_API_KEY`, `ODDSPAPI_KEY`, `LIVETENNISAPI_KEY` и `CRON_SECRET` по образцу из `.env.example` (только server environment, не `NEXT_PUBLIC_…`).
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
