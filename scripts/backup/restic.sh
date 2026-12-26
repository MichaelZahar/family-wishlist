#!/usr/bin/env bash
# Обёртка restic в образе бэкапа (ADR-013): одинакова для скриптов и ручных команд.
# - Без предела времени restic повторяет запросы к недоступному хранилищу, а Railway пропускает
#   следующие запуски, пока не завершён текущий.
# - Railway Storage Bucket принимает имя bucket только в домене. Для хранилища с именем в пути —
#   S3_BUCKET_LOOKUP=path.
exec timeout -k 10 300 /usr/local/lib/restic -o s3.bucket-lookup="${S3_BUCKET_LOOKUP:-dns}" "$@"
