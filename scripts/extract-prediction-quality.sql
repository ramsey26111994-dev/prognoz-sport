-- READ-ONLY extract для scripts/analyze-prediction-quality.mjs.
-- Это единственный SELECT: скрипт не содержит INSERT/UPDATE/DELETE/DDL.
-- Выполнять следует от read-only роли/подключения. Имена команд, лиг и текстов
-- объяснений в результат не попадают.
--
-- Пример локального запуска (строку подключения не отправлять в чат):
--   psql "$DATABASE_URL_READONLY" -X -qAt \
--     -f scripts/extract-prediction-quality.sql > extract.json
--   node scripts/analyze-prediction-quality.mjs \
--     --input=extract.json --out=diag/quality.json

SELECT jsonb_build_object(
  'rows',
  COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.id), '[]'::jsonb)
  ) AS extract
FROM (
  SELECT
    id,
    sport,
    cat,
    commence,
    created_at,
    status,
    retro,
    market,
    probability::float8 AS probability,
    odds::float8 AS odds,
    published,
    jsonb_build_object(
      'fixedAt', pick->>'fixedAt',
      'lowConf', pick->>'lowConf',
      'published', pick->>'published',
      'modelVer', pick->>'modelVer',
      'rulesRev', pick->>'rulesRev'
    ) AS pick
  FROM public.predictions
  WHERE status IN ('won', 'lost')
  ORDER BY id
) AS q;
