-- READ-ONLY input для scripts/plan-upcoming-recalculation.mjs.
-- Единственный SELECT; bank, predictions, expresses и events_cache не изменяются.
-- В результате только технические поля, без имён команд/лиг и bank data.
-- Expresses отдаются с day и legs[key]; planner защищает только текущий МСК-день.
--
--   psql "$DATABASE_URL_READONLY" -X -qAt \
--     -f scripts/extract-upcoming-recalculation.sql > upcoming-extract.json
--   node scripts/plan-upcoming-recalculation.mjs \
--     --input=upcoming-extract.json --out=diag/upcoming-plan.json

SELECT jsonb_build_object(
  'predictions',
  COALESCE(
    (
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.event_key)
      FROM (
        SELECT
          event_key,
          status,
          retro,
          commence,
          created_at,
          market,
          probability::float8 AS probability,
          odds::float8 AS odds,
          published,
          jsonb_build_object(
            'fixedAt', pick->>'fixedAt',
            'modelVer', pick->>'modelVer',
            'rulesRev', pick->>'rulesRev',
            'sel', pick->>'sel',
            'label', pick->>'label',
            'line', pick->>'line',
            'unit', pick->>'unit',
            'published', pick->>'published',
            'lowConf', pick->>'lowConf'
          ) AS pick
        FROM public.predictions
        WHERE status = 'pending'
      ) AS p
    ),
    '[]'::jsonb
  ),
  'events',
  COALESCE(
    (
      SELECT jsonb_agg(to_jsonb(e) ORDER BY e.key)
      FROM (
        SELECT
          ec.key,
          ec.payload->>'state' AS state,
          (ec.payload->>'ts')::float8 AS ts
        FROM public.events_cache AS ec
        WHERE ec.key IN (SELECT event_key FROM public.predictions WHERE status = 'pending')
      ) AS e
    ),
    '[]'::jsonb
  ),
  'expresses',
  COALESCE(
    (
      SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)
      FROM (
        SELECT
          x.id,
          x.day,
          COALESCE(
            (
              SELECT jsonb_agg(leg->>'key')
              FROM jsonb_array_elements(COALESCE(x.payload->'legs', '[]'::jsonb)) AS leg
              WHERE leg->>'key' IS NOT NULL
            ),
            '[]'::jsonb
          ) AS legs
        FROM public.expresses AS x
      ) AS e
    ),
    '[]'::jsonb
  ) AS extract
);
