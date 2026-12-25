#!/usr/bin/env bash
# Окружение облачной сессии Claude Code (ADR-006): Node.js из .nvmrc, зависимости,
# .env, Postgres в Docker, миграции. Повторный запуск безопасен: готовые шаги пропускаются.
# После паузы сессии процессы остановлены — запустить скрипт ещё раз.
set -euo pipefail

if [[ "${CLAUDE_CODE_REMOTE:-}" != "true" ]]; then
  echo "cloud-setup: только для облачной сессии; локально — README.md" >&2
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Node.js. Образ облака содержит 22; ссылки в ~/.local/bin стоят в PATH раньше него
# и действуют во всех следующих командах сессии.
export NVM_DIR="${NVM_DIR:-/opt/nvm}"
version="$(cat .nvmrc)"
# nvm.sh не рассчитан на `set -eu`.
set +eu
. "$NVM_DIR/nvm.sh" --no-use
nvm install "$version" >/dev/null
node_path="$(nvm which "$version")"
set -eu
if [[ ! -x "$node_path" ]]; then
  echo "cloud-setup: Node.js $version не установлен" >&2
  exit 1
fi
mkdir -p "$HOME/.local/bin"
for tool in node npm npx; do
  ln -sfn "$(dirname "$node_path")/$tool" "$HOME/.local/bin/$tool"
done
export PATH="$HOME/.local/bin:$PATH"
hash -r

pnpm install --frozen-lockfile

# Секрет случайный и живёт только в этой машине. Существующий .env не меняется.
if [[ ! -f .env ]]; then
  (
    umask 077
    sed "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=$(openssl rand -base64 32)|" .env.example >.env
    # Браузер образа: cdn.playwright.dev закрыт сетевой политикой облака.
    printf '\n# Облачная сессия: Chromium образа для e2e\nE2E_CHROMIUM_PATH=/opt/pw-browsers/chromium\n' >>.env
  )
fi

if ! docker info >/dev/null 2>&1; then
  setsid nohup dockerd >/tmp/dockerd.log 2>&1 </dev/null &
  for _ in $(seq 30); do
    docker info >/dev/null 2>&1 && break
    sleep 1
  done
  docker info >/dev/null 2>&1 || {
    echo "cloud-setup: Docker не запустился, журнал — /tmp/dockerd.log" >&2
    exit 1
  }
fi

pnpm db:up
pnpm db:migrate

echo "cloud-setup: готово — Node.js $(node -v), pnpm $(pnpm -v), Postgres запущен"
