import { z } from 'zod';

import { currencyCodeSchema } from './currencies.js';
import { checkPrice, isWishUrl } from './rules.js';
import { wishImageUrlSchema, wishStoreSchema, wishTitleSchema } from './schemas.js';

// Контракт F3: specs/004-link-parsing/contracts/api.md, «Типы», «Уточнения»;
// research.md, R-1, R-4. Схемы ответа — без .transform(): сериализатор вызывает encode (F2 R-13).

// --- Тело запроса ---

// W-6 · POST /wishes/parse. `url` по правилам WishUrl, обязателен и не пуст:
// "" → too_small; нет поля или не строка → invalid_type; нарушает WishUrl — invalid_format
// или too_big. Порт, учётные данные и адрес проверяет разбор, не схема (FR-027…FR-029).
// Поля вне схемы отбрасываются.
export const linkParseRequestSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .superRefine((url, ctx) => {
      if (url !== '' && !isWishUrl(url)) {
        ctx.addIssue({ code: 'invalid_format', format: 'url', input: url });
      }
    }),
});
export type LinkParseRequest = z.infer<typeof linkParseRequestSchema>;

// --- Ответ ---

// FR-024, F2 R-5: формат WishPrice без нормализации к двум знакам ("1999", "1999.9").
const linkParsePriceSchema = z.string().superRefine(checkPrice);

// LinkParseFound: ненайденное поле — null; store задан всегда (R-16).
// Правило исхода (R-4) — custom на status: success — заданы title и imageUrl;
// partial — задано хотя бы одно из title, пары price + currency, imageUrl, но не title
// и imageUrl вместе. FR-024: price и currency оба заданы или оба null — custom на пустом поле.
const linkParseFoundSchema = z
  .object({
    status: z.enum(['success', 'partial']),
    title: wishTitleSchema.nullable(),
    price: linkParsePriceSchema.nullable(),
    currency: currencyCodeSchema.nullable(),
    imageUrl: wishImageUrlSchema.nullable(),
    store: wishStoreSchema,
  })
  .superRefine(({ status, title, price, currency, imageUrl }, ctx) => {
    if (price === null && currency !== null) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'Price is required with currency' });
    }
    if (price !== null && currency === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['currency'],
        message: 'Currency is required with price',
      });
    }
    const hasTitle = title !== null;
    const hasImage = imageUrl !== null;
    const hasPrice = price !== null && currency !== null;
    const valid =
      status === 'success'
        ? hasTitle && hasImage
        : !(hasTitle && hasImage) && (hasTitle || hasPrice || hasImage);
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Status does not match parsed fields',
      });
    }
  });

// LinkParseFailed: ровно { status: "failed" } для любой причины сбоя (FR-027, SC-004).
const linkParseFailedSchema = z.object({ status: z.literal('failed') });

// Ответ W-6. Полей брони нет (FR-041, C13). Схема общая для API и web: web отклоняет
// несогласованный ответ как сбой разбора (R-4).
export const linkParseResultSchema = z.discriminatedUnion('status', [
  linkParseFoundSchema,
  linkParseFailedSchema,
]);
export type LinkParseResult = z.infer<typeof linkParseResultSchema>;

// Исход W-6 (R-4).
export type ParseOutcome = LinkParseResult['status'];
