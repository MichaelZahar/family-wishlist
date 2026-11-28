import { z } from 'zod';

const uuidSchema = z.uuid();

// Параметр пути перед запросом к столбцу `uuid`: Postgres на строку другого формата отвечает
// ошибкой, а не пустой выборкой. Не-UUID — тот же `404`, что и несуществующий ресурс.
export function isUuid(value: unknown): value is string {
  return uuidSchema.safeParse(value).success;
}
