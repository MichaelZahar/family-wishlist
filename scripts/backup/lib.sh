# shellcheck shell=bash disable=SC2034
# Общие функции backup.sh и restore.sh (ADR-013). Подключается через source.

readonly DUMP_NAME=wishlist.dump
# Имя одно для всех запусков: у каждого контейнера Railway свой hostname.
readonly BACKUP_HOST=family-wishlist
readonly VERIFIED_TAG=verified

log() { echo "backup — $*"; }

fail() {
  echo "backup — ошибка: $*" >&2
  exit 1
}

# Без предела restic повторяет запросы к недоступному хранилищу, а Railway пропускает
# следующие запуски, пока не завершён текущий.
restic() { timeout 300 /usr/local/bin/restic "$@"; }

require_env() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || fail "не задана переменная $name"
  done
}

# Приватная сеть Railway поднимается не сразу после старта контейнера.
wait_for_database() {
  local url=$1 attempt
  for ((attempt = 0; attempt < 30; attempt++)); do
    pg_isready --quiet --dbname="$url" && return
    sleep 2
  done
  fail 'база не отвечает 60 с'
}

# Подробности ошибки (DETAIL, CONTEXT, текст команды) содержат строки таблиц: в журнал
# попадает только первая строка каждой ошибки (N-PRV-03).
restore_dump() {
  local url=$1 dump=$2 errors
  errors=$(mktemp -p "$WORK_DIR")
  if ! pg_restore --dbname="$url" --no-owner --no-acl --exit-on-error --single-transaction \
    "$dump" 2>"$errors"; then
    grep '^pg_restore: error:' "$errors" >&2 || true
    fail 'pg_restore не восстановил копию'
  fi
}

query() {
  psql "$1" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 \
    --set=VERBOSITY=terse --command="$2"
}

count_tables() {
  query "$1" "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
}
