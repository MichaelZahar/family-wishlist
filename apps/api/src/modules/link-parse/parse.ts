import { type LinkParseResult, linkParseResultSchema } from '@family-wishlist/shared';

import {
  type FetchFailureReason,
  type ResolveHost,
  safeFetch,
  type SafeFetchOptions,
} from '../../outbound/safe-fetch.js';
import { decodeHtml } from './charset.js';
import { extract } from './extract.js';
import { sanitize } from './sanitize.js';

// F3: разбор ссылки (specs/004-link-parsing/research.md, R-3, R-4; spec.md FR-026, FR-027,
// FR-045; находки H-1, L-6, M-4). safeFetch → кодировка → извлечение → санитизация → исход.
// Сбой любой причины — ровно `{ status: "failed" }`; причина — только для журнала (US5).
// Ошибки в логгер не передаются (M-4).

/** Предел одновременных разборов в процессе (FR-045, R-3). */
export const LINK_PARSE_MAX_CONCURRENT = 16;

export type ParseFailureReason = FetchFailureReason | 'no_metadata' | 'busy' | 'internal';

export interface ParseLinkOptions {
  allowLoopback: boolean;
  resolveHost?: ResolveHost;
  acceptLanguage?: string | undefined;
}

export interface ParseLinkOutcome {
  result: LinkParseResult;
  reason: ParseFailureReason | null;
}

const failed = (reason: ParseFailureReason): ParseLinkOutcome => ({
  result: { status: 'failed' },
  reason,
});

let active = 0;

async function run(url: string, options: ParseLinkOptions): Promise<ParseLinkOutcome> {
  const fetchOptions: SafeFetchOptions = {
    allowLoopback: options.allowLoopback,
    acceptLanguage: options.acceptLanguage,
    ...(options.resolveHost === undefined ? {} : { resolveHost: options.resolveHost }),
  };
  const page = await safeFetch(url, fetchOptions);
  if (!page.ok) return failed(page.reason);

  const fields = sanitize(extract(decodeHtml(page.body, page.contentType)), page.url);
  const hasTitle = fields.title !== null;
  const hasImage = fields.imageUrl !== null;
  const hasPrice = fields.price !== null && fields.currency !== null;

  // R-4: магазин на исход не влияет.
  if (!hasTitle && !hasImage && !hasPrice) return failed('no_metadata');

  return {
    result: {
      status: hasTitle && hasImage ? 'success' : 'partial',
      title: fields.title,
      price: hasPrice ? fields.price : null,
      currency: hasPrice ? fields.currency : null,
      imageUrl: fields.imageUrl,
      store: fields.store,
    },
    reason: null,
  };
}

/**
 * Разбор ссылки для W-6. Не отклоняется: исключение → `failed`, причина `internal`. Сверх
 * `LINK_PARSE_MAX_CONCURRENT` — сразу `failed`, причина `busy`, без DNS и соединения.
 */
export async function parseLink(url: string, options: ParseLinkOptions): Promise<ParseLinkOutcome> {
  if (active >= LINK_PARSE_MAX_CONCURRENT) return failed('busy');

  active += 1;
  try {
    const outcome = await run(url, options);
    // R-4, T053: ответ вне контракта — сбой разбора, не 500 сериализатора. Ошибка zod
    // не передаётся ни в лог, ни в reportError: в ней значения со страницы (R53-4, S-1, C14).
    if (!linkParseResultSchema.safeParse(outcome.result).success) return failed('internal');
    return outcome;
  } catch {
    return failed('internal');
  } finally {
    active -= 1;
  }
}
