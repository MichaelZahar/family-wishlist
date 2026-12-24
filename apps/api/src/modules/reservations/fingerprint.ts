import { createHash } from 'node:crypto';

// Поля желания, правка которых даёт пометку «изменено» (specs/010-reservations/research.md, R-2,
// FR-044). Значения — из строки БД: price — строка numeric(11, 2).
export type FingerprintFields = {
  title: string;
  description: string | null;
  url: string | null;
  price: string | null;
  currency: string | null;
};

// SHA-256 hex значений желания: одна функция при брони и при чтении RS-2 и G-4 (R-2).
// Состав и порядок массива менять ЗАПРЕЩЕНО: все сохранённые брони получат пометку «изменено».
export function wishFingerprint(wish: FingerprintFields): string {
  const values = [wish.title, wish.description, wish.url, wish.price, wish.currency];

  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
