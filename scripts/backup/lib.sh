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
restic() { timeout -k 10 300 /usr/local/bin/restic "$@"; }

require_env() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || fail "не задана переменная $name"
  done
}

# Приватная сеть Railway поднимается не сразу после старта контейнера.
wait_for_database() {
  local url=$1 attempt code
  for ((attempt = 0; attempt < 30; attempt++)); do
    code=0
    # Ошибка разбора адреса содержит его часть, в том числе пароль: в журнал не идёт.
    pg_isready --quiet --dbname="$url" 2>/dev/null || code=$?
    case $code in
      0) return ;;
      3) fail 'адрес базы не разобран' ;;
    esac
    sleep 2
  done
  fail 'база не отвечает 60 с'
}

# Подробности ошибки (DETAIL, CONTEXT, текст команды) содержат строки таблиц: в журнал
# попадает только первая строка каждой ошибки, значения в кавычках скрыты (N-PRV-03).
restore_dump() {
  local url=$1 dump=$2 errors
  errors=$(mktemp -p "$WORK_DIR")
  if ! timeout -k 10 600 pg_restore --dbname="$url" --no-owner --no-acl --exit-on-error --single-transaction \
    "$dump" 2>"$errors"; then
    sed -n '/^pg_restore: error:/s/"[^"]*"/"…"/gp' "$errors" >&2
    fail 'pg_restore не восстановил копию'
  fi
}

query() {
  timeout -k 10 300 psql "$1" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 \
    --set=VERBOSITY=terse --command="$2"
}

count_tables() {
  query "$1" "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
}
