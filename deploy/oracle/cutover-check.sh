#!/usr/bin/env bash
# Проверка готовности Oracle к cutover: сравнивает health и снапшот
# с продом на Vercel. Только чтение, ничего не меняет.
#
#   ORACLE_URL=http://<IP-VM>:3000 ./deploy/oracle/cutover-check.sh
#   (после подключения домена: ORACLE_URL=https://prognoz-sport.ru)
#
# Вердикт GO только если: health 200 на обоих, на Oracle есть события,
# а счётчики событий/банка близки к проду (допуск 5% по событиям,
# банк — в пределах одного шага банка 50 000).
set -euo pipefail

ORACLE_URL="${ORACLE_URL:-http://localhost:3000}"
PROD_URL="${PROD_URL:-https://prognoz-sport.vercel.app}"
ORACLE_URL="${ORACLE_URL%/}"; PROD_URL="${PROD_URL%/}"

command -v curl >/dev/null || { echo "Нет curl" >&2; exit 1; }
command -v python3 >/dev/null || { echo "Нет python3" >&2; exit 1; }

fetch() { # url -> json на stdout; при ошибке пустая строка
  curl -fsS --max-time 20 "$1" 2>/dev/null || true
}

python3 - "$ORACLE_URL" "$PROD_URL" <<'PY'
import json, subprocess, sys

def get(url):
    r = subprocess.run(["curl", "-fsS", "--max-time", "20", url],
                       capture_output=True, text=True)
    return json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else None

o_url, p_url = sys.argv[1], sys.argv[2]
print(f"Oracle: {o_url}\nПрод:   {p_url}\n")
o_health, p_health = get(f"{o_url}/api/health"), get(f"{p_url}/api/health")
o_snap, p_snap = get(f"{o_url}/api/snapshot"), get(f"{p_url}/api/snapshot")

def show(name, o, p):
    print(f"{name:14} Oracle: {o!r:>22}   Прод: {p!r}")

show("health", o_health, p_health)
if not o_snap or not p_snap:
    print("\nVERDICT=NO-GO — снапшот недоступен на одной из сторон (см. выше).")
    sys.exit(1)

o_ev, p_ev = len(o_snap.get("events", [])), len(p_snap.get("events", []))
o_bank, p_bank = (o_snap.get("stats", {}) or {}).get("bank", {}), (p_snap.get("stats", {}) or {}).get("bank", {})
o_b, p_b = o_bank.get("now"), p_bank.get("now")
show("событий", o_ev, p_ev)
show("банк", o_b, p_b)
show("todayPreds", (o_snap.get("quota") or {}).get("todayPreds"),
     (p_snap.get("quota") or {}).get("todayPreds"))

ok = (
    bool(o_health and o_health.get("ok"))
    and bool(p_health and p_health.get("ok"))
    and o_ev >= 20
    and abs(o_ev - p_ev) <= max(5, int(0.05 * max(p_ev, 1)))
    and (o_b is None or p_b is None or abs(o_b - p_b) <= 50000)
)
print("\nVERDICT=" + ("GO" if ok else "NO-GO"))
if not ok:
    print("Проверьте: docker compose logs -f app, restore дампа, DATABASE_URL в .env.")
PY
