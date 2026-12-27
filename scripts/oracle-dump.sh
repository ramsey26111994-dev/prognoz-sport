#!/usr/bin/env bash
# Дамп Supabase для переноса на Oracle. ТОЛЬКО чтение — прод не трогает.
#
# Использование:
#   SOURCE_DATABASE_URL='postgresql://postgres:***@db-xxx.supabase.co:5432/postgres?sslmode=require' \
#     ./scripts/oracle-dump.sh
#
# ВАЖНО: нужен прямой порт 5432 (Supabase Dashboard → Connect → Direct connection).
# Через Transaction pooler (порт 6543) pg_dump работать не будет.
# Если SOURCE_DATABASE_URL не задана, берём DATABASE_URL_UNPOOLED, иначе DATABASE_URL.
set -euo pipefail

SRC="${SOURCE_DATABASE_URL:-${DATABASE_URL_UNPOOLED:-${DATABASE_URL:-}}}"
if [ -z "$SRC" ]; then
  echo "Нет строки подключения: задайте SOURCE_DATABASE_URL (прямой порт 5432)." >&2
  exit 1
fi
if ! command -v pg_dump >/dev/null 2>&1; then
  echo "Нет pg_dump. Ubuntu/Debian: sudo apt-get install -y postgresql-client" >&2
  exit 1
fi
if [[ "$SRC" == *":6543/"* ]] || [[ "$SRC" == *":6543?"* ]]; then
  echo "ОШИБКА: в строке подключения порт 6543 (pooler). pg_dump требует прямой порт 5432." >&2
  echo "Supabase Dashboard → Connect → Direct connection." >&2
  exit 1
fi

# Маскируем пароль при выводе
MASKED="$(printf '%s' "$SRC" | sed -E 's#(://[^:]+:)[^@]+@#\1***@#')"
echo "Источник (только чтение): $MASKED"

mkdir -p backup
OUT="backup/prognoz-$(date -u +%Y%m%d-%H%M%S).dump"
pg_dump "$SRC" -Fc -Z 6 -f "$OUT"
[ -s "$OUT" ] || { echo "Дамп пустой: $OUT" >&2; exit 1; }
echo "Готово: $OUT ($(du -h "$OUT" | cut -f1))"
echo "Объектов в дампе: $(pg_restore -l "$OUT" 2>/dev/null | grep -cE 'TABLE|SEQUENCE' || true)"
