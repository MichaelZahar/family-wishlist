#!/usr/bin/env bash
# Ежедневный бэкап продовой БД (N-BAK-01, N-BAK-02; ADR-013). Запускает Cron сервиса Railway.
# Порядок: pg_dump → restic (шифрование, отправка) → скачивание копии и восстановление во
# временный PostgreSQL → удаление копий старше 14 дней. Копии удаляются только после успешной
# проверки: испорченная или пустая база не вытесняет прежние копии.
# Инструкция — docs/backups.md.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly RETENTION=14d
# Расписание для Sentry. То же значение ДОЛЖНО стоять в Cron Schedule сервиса Railway.
readonly SCHEDULE='30 1 * * *'
readonly SENTRY_MONITOR=db-backup

WORK_DIR=$(mktemp -d)
CHECK_IN_ID=$(cat /proc/sys/kernel/random/uuid)

# Сигнал в Sentry Crons: приходит письмо, если запуск упал или не состоялся.
# Недоступный Sentry бэкап не останавливает.
check_in() {
  local status=$1 body
  if [[ -z "${SENTRY_DSN:-}" ]]; then
    log 'SENTRY_DSN не задана: о сбое никто не узнает' >&2
    return 0
  fi
  if [[ ! "$SENTRY_DSN" =~ ^(https?)://([^@:/]+)@([^/]+)/([0-9]+)$ ]]; then
    log 'SENTRY_DSN не разобран, сигнал не отправлен' >&2
    return 0
  fi
  local url="${BASH_REMATCH[1]}://${BASH_REMATCH[3]}/api/${BASH_REMATCH[4]}/cron/$SENTRY_MONITOR/${BASH_REMATCH[2]}/"
  body=$(printf '{"status":"%s","check_in_id":"%s","monitor_config":{"schedule":{"type":"crontab","value":"%s"},"checkin_margin":60,"max_runtime":60,"timezone":"UTC"}}' \
    "$status" "$CHECK_IN_ID" "$SCHEDULE")
  wget -q -T 10 -O /dev/null --header 'Content-Type: application/json' --post-data "$body" \
    "$url?check_in_id=$CHECK_IN_ID&status=$status" ||
    log "Sentry не принял сигнал $status" >&2
}

finish() {
  local code=$?
  trap - EXIT
  pg_ctl --pgdata="$WORK_DIR/pgdata" --mode=immediate --silent stop >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  if ((code == 0)); then check_in ok; else check_in error; fi
  exit "$code"
}
trap finish EXIT
trap 'exit 143' TERM INT

# Код 10 — по адресу нет хранилища. Создаётся только по RESTIC_INIT=1 (первая настройка): иначе
# опечатка в адресе или стёртый bucket выглядели бы как успешный первый запуск.
open_repository() {
  local code=0
  restic cat config >/dev/null 2>"$WORK_DIR/restic.log" || code=$?
  case $code in
    0) restic unlock --quiet ;;
    10)
      [[ "${RESTIC_INIT:-}" == 1 ]] ||
        fail 'по адресу RESTIC_REPOSITORY нет хранилища; первая настройка — RESTIC_INIT=1'
      log 'создаю хранилище'
      restic init --quiet
      ;;
    *)
      cat "$WORK_DIR/restic.log" >&2
      fail "хранилище недоступно, код restic $code"
      ;;
  esac
}

# Проверка идёт на копии, скачанной из хранилища, а не на локальном файле.
verify_snapshot() {
  local snapshot=$1 url tables
  restic dump "$snapshot" "$DUMP_NAME" >"$WORK_DIR/downloaded.dump"
  cmp --silent "$WORK_DIR/$DUMP_NAME" "$WORK_DIR/downloaded.dump" ||
    fail 'копия в хранилище отличается от выгрузки'

  initdb --pgdata="$WORK_DIR/pgdata" --username=postgres --auth=trust --encoding=UTF8 \
    --no-locale --no-sync >"$WORK_DIR/initdb.log" 2>&1 || fail 'initdb не создал временную базу'
  pg_ctl --pgdata="$WORK_DIR/pgdata" --log="$WORK_DIR/postgres.log" --silent --wait \
    --options="-c listen_addresses='' -c unix_socket_directories='$WORK_DIR'" start
  url="postgresql:///postgres?host=$WORK_DIR&user=postgres"
  restore_dump "$url" "$WORK_DIR/downloaded.dump"

  tables=$(count_tables "$url")
  ((tables > 0)) || fail 'в копии нет таблиц'
  # Прод без единого аккаунта — потеря данных, а не нормальное состояние.
  [[ $(query "$url" 'SELECT EXISTS (SELECT 1 FROM public."user")') == t ]] ||
    fail 'в копии нет аккаунтов'
  log "копия восстановлена, таблиц: $tables"
}

# Выгрузка вдвое меньше прошлой проверенной — вероятная потеря данных: копия остаётся без отметки,
# прежние не удаляются. Ожидаемое уменьшение подтверждается ALLOW_SHRINK=1.
check_size() {
  local size=$1 previous
  previous=$(restic snapshots --json --host="$BACKUP_HOST" --tag="$VERIFIED_TAG" --latest=1 |
    sed -n 's/.*"total_bytes_processed":\([0-9]*\).*/\1/p')
  [[ -n "$previous" && "${ALLOW_SHRINK:-}" != 1 ]] || return 0
  ((size * 2 >= previous)) ||
    fail "выгрузка меньше прошлой более чем вдвое: $size байт против $previous"
}

require_env DATABASE_URL RESTIC_REPOSITORY RESTIC_PASSWORD
# Пароль — единственная защита копий вне Railway.
((${#RESTIC_PASSWORD} >= 24)) || fail 'RESTIC_PASSWORD короче 24 символов'

check_in in_progress
wait_for_database "$DATABASE_URL"
open_repository

# Без сжатия: сжимает restic, одинаковые части соседних копий хранятся один раз.
timeout -k 10 300 pg_dump "$DATABASE_URL" --format=custom --compress=0 --no-owner --no-acl \
  --lock-wait-timeout=60s --file="$WORK_DIR/$DUMP_NAME"
size=$(stat -c %s "$WORK_DIR/$DUMP_NAME")
log "выгрузка готова, байт: $size"

snapshot=$(restic backup --json --stdin --stdin-filename="$DUMP_NAME" --host="$BACKUP_HOST" \
  <"$WORK_DIR/$DUMP_NAME" | sed -n 's/.*"snapshot_id":"\([0-9a-f]*\)".*/\1/p')
[[ -n "$snapshot" ]] || fail 'restic не вернул номер копии'

verify_snapshot "$snapshot"
check_size "$size"
restic tag --quiet --add="$VERIFIED_TAG" "$snapshot"
restic forget --quiet --host="$BACKUP_HOST" --group-by='' --keep-within="$RETENTION" --prune \
  --max-unused=0
restic check --quiet
log 'готово'
