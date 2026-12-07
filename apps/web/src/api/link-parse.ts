import { linkParseResultSchema, type LinkParseResult } from '@family-wishlist/shared';

import { apiFetch } from './client';

// W-6 `POST /api/wishes/parse` (contracts/api.md, W-6; research.md, R-4, R-21).
// Ответ вне `linkParseResultSchema` — отклонение: форма показывает его как сбой разбора.
// Отмена через `signal` — отклонение `AbortError`.
export async function parseLink(url: string, signal?: AbortSignal): Promise<LinkParseResult> {
  const result = await apiFetch<unknown>('/api/wishes/parse', {
    method: 'POST',
    body: { url },
    signal,
  });
  return linkParseResultSchema.parse(result);
}
