#!/usr/bin/env bash
# Автоустановка на свежей Ubuntu 24.04 (Oracle Always Free).
# Идемпотентна: повторный запуск безопасен (не перезаписывает существующий .env).
#
#   curl -fsSL https://raw.githubusercontent.com/ramsey26111994-dev/prognoz-sport/main/deploy/oracle/install.sh | bash
# или из клона:
#   ./deploy/oracle/install.sh
#
# После установки: открыть deploy/oracle/.env, вписать CRON_SECRET/ODDS_API_KEY
# (если нужны), затем: docker compose up -d --build
set -euo pipefail

REPO="${REPO:-https://github.com/ramsey26111994-dev/prognoz-sport.git}"
DIR="${INSTALL_DIR:-$HOME/prognoz-sport}"

log() { echo "[install] $*"; }

# 1) Пакеты (только Ubuntu/Debian)
if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq git curl ca-certificates openssl postgresql-client >/dev/null
  if ! command -v docker >/dev/null 2>&1; then
    sudo apt-get install -y -qq docker.io docker-compose-plugin >/dev/null
    sudo usermod -aG docker "$USER" || true
    log "Docker установлен. Если 'docker' ругается на права — выполните: newgrp docker"
  fi
else
  log "apt-get не найден: установите git, docker, docker-compose-plugin, postgresql-client вручную."
fi
command -v docker >/dev/null || { log "docker не найден, остановился."; exit 1; }
command -v docker compose >/dev/null 2>&1 || { log "docker compose plugin не найден, остановился."; exit 1; }

# 2) Репозиторий
if [ -d "$DIR/.git" ]; then
  log "Обновляю $DIR"
  git -C "$DIR" pull --ff-only || log "pull не удался — продолжаю с локальной копией"
else
  log "Клонирую в $DIR"
  git clone "$REPO" "$DIR"
fi

# 3) .env сгенерированными секретами (существующий не трогаем)
cd "$DIR/deploy/oracle"
if [ ! -f .env ]; then
  cp .env.example .env
  # Генерируем только если значения ещё дефолтные/пустые
  if grep -q '^POSTGRES_PASSWORD=change-me' .env; then
    sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
  fi
  if grep -q '^CRON_SECRET=$' .env; then
    sed -i "s|^CRON_SECRET=$|CRON_SECRET=$(openssl rand -hex 24)|" .env
  fi
  log "Создан .env со сгенерированными секретами. Проверьте/впишите ODDS_API_KEY при необходимости."
fi

# 4) Сборка и запуск (первый старт может занять несколько минут)
docker compose up -d --build

# 5) Ожидание health
log "Жду /api/health (до 5 минут)…"
for i in $(seq 1 60); do
  if curl -fsS --max-time 5 http://localhost:3000/api/health >/dev/null 2>&1; then
    log "OK: http://localhost:3000 отвечает"
    break
  fi
  sleep 5
  [ "$i" = 60 ] && { log "health не поднялся — смотрите: docker compose logs -f app"; exit 1; }
done

log "Готово. Следующий шаг — перенос данных: см. deploy/oracle/README.md (разделы 3–4)."
