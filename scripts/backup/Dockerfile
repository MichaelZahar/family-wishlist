# syntax=docker/dockerfile:1
# Образ бэкапа продовой БД (N-BAK-01, ADR-013). Контекст сборки — корень репозитория:
#   docker build -f scripts/backup/Dockerfile .
# Версия PostgreSQL — не ниже прода (18 на 2026-12-26): pg_dump отказывается читать более новый сервер.
# Обновление образов — сменой digest (`docker buildx imagetools inspect postgres:18-alpine`).
FROM restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a AS restic

# Alpine: bash, wget с TLS и корневые сертификаты уже в образе, пакеты при сборке не ставятся.
FROM postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5
COPY --from=restic /usr/bin/restic /usr/local/lib/restic
COPY scripts/backup/restic.sh /usr/local/bin/restic
COPY scripts/backup/lib.sh scripts/backup/backup.sh scripts/backup/restore.sh /backup/

# initdb для проверки восстановления отказывается работать от root.
USER postgres
ENTRYPOINT []
CMD ["/backup/backup.sh"]
