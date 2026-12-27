#!/usr/bin/env bash
# Восстановление дампа в Postgres на Oracle. НЕобратимо для целевой БД:
# целевая база пересоздаётся. Источник (Supabase) не трогается.
#
# Использование:
#   CONFIRM=oracle-restore \
#   TARGET_DATABASE_URL='postgres://prognoz:***@localhost:5432/prognoz' \
#     ./scripts/oracle-restore.sh backup/prognoz-20261224-220000.dump
#
# Если TARGET_DATABASE_URL не задана — используется локальный Postgres из
# docker compose (порт проброшен только на 127.0.0.1, если добавлен в compose).
set -euo pipefail

if [ "${CONFIRM:-}" != "oracle-restore" ]; then
  echo "Защита от случайного запуска: задайте CONFIRM=oracle-restore" >&2
  echo "  CONFIRM=oracle-restore TARGET_DATABASE_URL='...' ./scripts/oracle-restore.sh <дамп>" >&2
  exit 1
fi
DUMP="${1:-}"
[ -n "$DUMP" ] && [ -f "$DUMP" ] || { echo "Укажите существующий файл дампа." >&2; exit 1; }
for cmd in pg_restore psql createdb; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Нет $cmd. Ubuntu/Debian: sudo apt-get install -y postgresql-client" >&2; exit 1; }
done

TARGET="${TARGET_DATABASE_URL:-postgres://prognoz:change-me-strong-password@localhost:5432/prognoz}"
MASKED="$(printf '%s' "$TARGET" | sed -E 's#(://[^:]+:)[^@]+@#\1***@#')"
echo "Целевая БД (пересоздастся!): $MASKED"
echo "Дамп: $DUMP"

DBNAME="$(printf '%s' "$TARGET" | sed -E 's#.*/[a-zA-Z0-9_]+.*#\1#' | cut -d'?' -f1)"
# Админская строка: та же, но база postgres
ADMIN="$(printf '%s' "$TARGET" | sed -E "s#/([a-zA-Z0-9_]+)([?].*)?\$#/postgres\2#")"

psql "$ADMIN" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DBNAME\" WITH (FORCE);" -c "CREATE DATABASE \"$DBNAME\";"
pg_restore --no-owner --no-privileges --single-transaction "$TARGET" "$DUMP" || {
  echo "pg_restore завершился с ошибкой — проверьте лог выше (частые безвредные предупреждения: role/extension)." >&2
  exit 1
}

echo "Проверка содержимого:"
for t in predictions events_cache meta expresses adjustments visits event_snapshots source_cache; do
  n="$(psql "$TARGET" -tAc "SELECT count(*) FROM \"$t\";" 2>/dev/null || echo 'нет таблицы')"
  echo "  $t: $n"
done
