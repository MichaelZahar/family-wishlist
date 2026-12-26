#!/usr/bin/env bash
# Восстановление копии в ПУСТУЮ базу TARGET_DATABASE_URL (N-BAK-02; ADR-013).
# SNAPSHOT — номер копии из `restic snapshots`; не задан — последняя проверенная.
# После восстановления закрывает доступы, которые копия вернула бы к жизни: сессии, ссылки сброса
# пароля, неиспользованные приглашения, ссылки на вишлисты (N-SEC-06). Их выдают заново.
# Подписки на письма (F10) удаляет: копия вернула бы согласие тем, кто с тех пор отписался.
# Порядок действий — docs/backups.md.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT
trap 'exit 143' TERM INT

require_env TARGET_DATABASE_URL RESTIC_REPOSITORY RESTIC_PASSWORD
wait_for_database "$TARGET_DATABASE_URL"
[[ $(count_tables "$TARGET_DATABASE_URL") == 0 ]] ||
  fail 'в целевой базе есть таблицы; восстановление — только в пустую базу'

restic snapshots --host="$BACKUP_HOST"
if [[ -n "${SNAPSHOT:-}" ]]; then
  restic dump "$SNAPSHOT" "$DUMP_NAME" >"$WORK_DIR/$DUMP_NAME"
else
  restic dump --host="$BACKUP_HOST" --tag="$VERIFIED_TAG" latest "$DUMP_NAME" \
    >"$WORK_DIR/$DUMP_NAME"
fi

restore_dump "$TARGET_DATABASE_URL" "$WORK_DIR/$DUMP_NAME"
query "$TARGET_DATABASE_URL" '
  BEGIN;
  DELETE FROM public.session;
  DELETE FROM public.verification;
  UPDATE public.family_invitation SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL;
  UPDATE public.share_link SET revoked_at = now() WHERE revoked_at IS NULL;
  DELETE FROM public.email_subscription;
  COMMIT;' || fail 'доступы из копии не закрыты: приложение к этой базе не подключать'
query "$TARGET_DATABASE_URL" 'ANALYZE'
log "база восстановлена, таблиц: $(count_tables "$TARGET_DATABASE_URL")"
