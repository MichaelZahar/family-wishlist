#!/usr/bin/env bash
# Сквозной тест бэкапа и восстановления (N-BAK-01, N-BAK-02): собирает образ, поднимает свои
# контейнеры и удаляет их в конце. Базу разработки и тестовую БД не трогает.
# Нужны Docker и `pnpm install`. Запуск: ./scripts/backup/test.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

readonly RUN="wishlist-backup-test-$$"
readonly IMAGE=family-wishlist-backup:test
readonly PASSWORD=test-only-password-0123456789
# Пароль сида — только для этой временной базы.
export SEED_ADMIN_PASSWORD=test-only-admin SEED_MEMBER_PASSWORD=test-only-member
LOGS=$(mktemp -d)

cleanup() {
  docker rm --force --volumes "$RUN-pg" "$RUN-sentry" >/dev/null 2>&1 || true
  docker volume rm "$RUN-repo" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  rm -rf "$LOGS"
}
trap cleanup EXIT

passed() { echo "ok — $*"; }
die() {
  echo "НЕ ПРОШЛО — $*" >&2
  cat "$LOGS"/*.log >&2 || true
  exit 1
}

db_url() { echo "postgres://postgres:postgres@$RUN-pg:5432/$1"; }
sql() { docker exec "$RUN-pg" psql -U postgres -d "$1" -XqtAc "$2"; }

# tool <имя журнала> [-e ПЕРЕМЕННАЯ=…] -- <команда>
tool() {
  local name=$1 options=()
  shift
  while [[ $1 != -- ]]; do
    options+=("$1")
    shift
  done
  shift
  docker run --rm --network "$RUN" --volume "$RUN-repo:/repo" \
    --env RESTIC_REPOSITORY=/repo/backups --env RESTIC_PASSWORD="$PASSWORD" \
    --env SENTRY_DSN="http://publickey@$RUN-sentry:9000/42" \
    "${options[@]}" "$IMAGE" "$@" >"$LOGS/$name.log" 2>&1
}
snapshot_count() {
  tool count -- restic snapshots --json "$@" || die 'список копий'
  grep -o '"short_id"' "$LOGS/count.log" | wc -l | tr -d ' '
}
# Скобки убраны: PostgreSQL по-разному группирует AND в CHECK после повторного разбора.
content() {
  docker exec "$RUN-pg" pg_dump -U postgres -d "$1" --no-owner --no-acl --restrict-key=test |
    tr -d '()' | LC_ALL=C sort | cksum
}
last_status() { docker logs "$RUN-sentry" 2>/dev/null | tail -1; }

docker build --quiet --file scripts/backup/Dockerfile --tag "$IMAGE" . >/dev/null
docker network create "$RUN" >/dev/null
docker volume create "$RUN-repo" >/dev/null
docker run --rm --user root --volume "$RUN-repo:/repo" "$IMAGE" chown postgres /repo
docker run --detach --name "$RUN-pg" --network "$RUN" --publish 127.0.0.1::5432 \
  --env POSTGRES_PASSWORD=postgres postgres:18 >/dev/null
# Заглушка Sentry: печатает статус каждого сигнала, адрес и тело сверяет.
docker run --detach --name "$RUN-sentry" --network "$RUN" node:26-slim node -e "
  require('node:http').createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk)).on('end', () => {
      const url = new URL(req.url, 'http://x');
      const { status, check_in_id: id, monitor_config: config } = JSON.parse(body);
      const valid = url.pathname === '/api/42/cron/db-backup/publickey/' &&
        url.searchParams.get('status') === status &&
        url.searchParams.get('check_in_id') === id && config.schedule.type === 'crontab';
      console.log(valid ? status : 'invalid');
      res.end();
    });
  }).listen(9000);" >/dev/null

PORT=$(docker port "$RUN-pg" 5432/tcp | head -1 | sed 's/.*://')
# Сервер первого запуска отвечает только на сокете: ждём TCP.
for _ in $(seq 60); do
  docker exec "$RUN-pg" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
sql postgres 'CREATE DATABASE src'
sql postgres 'CREATE DATABASE dst'
sql postgres 'CREATE DATABASE empty'
DATABASE_URL="postgres://postgres:postgres@127.0.0.1:$PORT/src" pnpm --silent db:migrate >/dev/null
DATABASE_URL="postgres://postgres:postgres@127.0.0.1:$PORT/src" pnpm --silent db:seed >/dev/null

# Объём, который потом исчезнет, и доступы, которые восстановление должно закрыть.
sql src "CREATE TABLE filler AS SELECT repeat('x', 1000) AS x FROM generate_series(1, 1000)"
sql src "INSERT INTO session (expires_at, token, updated_at, user_id)
  SELECT now() + interval '1 day', 'test-session', now(), id FROM \"user\" LIMIT 1"
sql src "INSERT INTO verification (identifier, value, expires_at) VALUES ('x', 'y', now())"
sql src "INSERT INTO family_invitation (family_id, token_hash, expires_at)
  SELECT id, repeat('a', 64), now() + interval '1 day' FROM organization LIMIT 1"
sql src "INSERT INTO email_subscription (recipient_profile_id, family_id, time_zone)
  SELECT id, family_id, 'UTC' FROM profile LIMIT 1"

if tool noinit -e DATABASE_URL="$(db_url src)" -- /backup/backup.sh; then die 'хранилище создано без RESTIC_INIT'; fi
grep -q 'RESTIC_INIT=1' "$LOGS/noinit.log" || die 'причина отказа без хранилища'
passed 'без RESTIC_INIT хранилище не создаётся'

tool first -e RESTIC_INIT=1 -e DATABASE_URL="$(db_url src)" -- /backup/backup.sh || die 'первый бэкап'
[[ $(snapshot_count --tag verified) == 1 ]] || die 'копия не отмечена проверенной'
[[ $(docker logs "$RUN-sentry" | tail -2 | paste -sd ' ' -) == 'in_progress ok' ]] || die 'сигналы успешного запуска'
passed 'первый запуск создаёт хранилище и проверенную копию'

if grep -qE "example\.test|$PASSWORD|postgres:postgres" "$LOGS/first.log"; then die 'секреты в журнале'; fi
passed 'в журнале нет email и паролей'

tool restore -e TARGET_DATABASE_URL="$(db_url dst)" -- /backup/restore.sh || die 'восстановление'
[[ $(sql dst 'SELECT (SELECT count(*) FROM session) + (SELECT count(*) FROM verification) +
  (SELECT count(*) FROM email_subscription) +
  (SELECT count(*) FROM family_invitation WHERE revoked_at IS NULL AND used_at IS NULL)') == 0 ]] ||
  die 'доступы из копии не закрыты'
passed 'сессии, ссылки сброса и приглашения из копии закрыты, подписки на письма сняты'
for db in src dst; do sql "$db" 'DELETE FROM session; DELETE FROM verification; DELETE FROM family_invitation; DELETE FROM email_subscription'; done
[[ $(content src) == "$(content dst)" ]] || die 'восстановленная база отличается'
passed 'восстановленная база совпадает с исходной'

if tool again -e TARGET_DATABASE_URL="$(db_url dst)" -- /backup/restore.sh; then die 'непустая база принята'; fi
grep -q 'есть таблицы' "$LOGS/again.log" || die 'причина отказа для непустой базы'
passed 'восстановление в непустую базу отклонено'

# Копии «из прошлого»: 20 дней — за сроком хранения, 13 дней — в сроке.
for days in 20 13; do
  tool "old$days" -- bash -c "echo old | restic backup --stdin --stdin-filename=wishlist.dump \
    --host=family-wishlist --time='$(node -p "new Date(Date.now() - $days * 864e5).toISOString().slice(0, 19).replace('T', ' ')")'" || die 'старая копия'
done

if tool blank -e DATABASE_URL="$(db_url empty)" -- /backup/backup.sh; then die 'пустая база принята'; fi
[[ $(last_status) == error ]] || die 'сигнал об ошибке'
[[ $(snapshot_count) == 4 ]] || die 'после сбоя копии удалены'
[[ $(snapshot_count --tag verified) == 1 ]] || die 'пустая копия отмечена проверенной'
passed 'пустая база: ошибка, сигнал, прежние копии на месте'

if tool password -e DATABASE_URL="$(db_url src)" -e RESTIC_PASSWORD=another-password-0123456789 \
  -- /backup/backup.sh; then die 'неверный пароль принят'; fi
grep -q 'код restic 12' "$LOGS/password.log" || die 'причина отказа при неверном пароле'
passed 'неверный пароль: ошибка, новое хранилище не создаётся'

sql src 'DROP TABLE filler'
if tool shrunk -e DATABASE_URL="$(db_url src)" -- /backup/backup.sh; then die 'резкое уменьшение принято'; fi
grep -q 'более чем вдвое' "$LOGS/shrunk.log" || die 'причина отказа при уменьшении'
[[ $(snapshot_count) == 5 ]] || die 'после уменьшения копии удалены'
passed 'выгрузка вдвое меньше прошлой: ошибка, прежние копии на месте'

if tool badurl -e DATABASE_URL='postgres://u:se%zzcret@host/db' -- /backup/backup.sh; then die 'неверный адрес принят'; fi
if grep -q 'zzcret' "$LOGS/badurl.log"; then die 'пароль из адреса в журнале'; fi
passed 'неверный адрес базы: ошибка без пароля в журнале'

tool second -e ALLOW_SHRINK=1 -e DATABASE_URL="$(db_url src)" -- /backup/backup.sh || die 'второй бэкап'
[[ $(last_status) == ok ]] || die 'сигнал второго запуска'
# Удалена только копия 20 дней: остались 13 дней, первая, пустая, уменьшенная и новая.
[[ $(snapshot_count) == 5 ]] || die 'срок хранения 14 дней'
passed 'копии старше 14 дней удалены, остальные на месте'

echo 'backup: все проверки прошли'
