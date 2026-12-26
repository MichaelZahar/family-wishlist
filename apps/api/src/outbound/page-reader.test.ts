import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  costOf,
  createPageReader,
  PAGE_READ_TIMEOUT_MS,
  PageReaderError,
  readableAddress,
} from './page-reader.js';

// F3 T110, FR-050…FR-055, ADR-020. Сеть подменена; данные вымышленные (C14).

const API_KEY = 'sk-ant-fake';
const ADDRESS = 'https://www.shop.test/item/secret-path?id=1';
const ANSWER = {
  title: 'Табурет',
  price: '145.00',
  currency: 'EUR',
  imageUrl: 'https://img.shop.test/a.jpg',
};
const PAGE_BLOCK = {
  type: 'web_fetch_tool_result',
  tool_use_id: 'srvtoolu_1',
  content: { type: 'web_fetch_result', url: ADDRESS, retrieved_at: null, content: {} },
};
const REFUSED_BLOCK = {
  type: 'web_fetch_tool_result',
  tool_use_id: 'srvtoolu_1',
  content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' },
};

function answer(content: unknown[], stopReason = 'end_turn'): Response {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content,
    stop_reason: stopReason,
    usage: { input_tokens: 12_000, output_tokens: 90 },
  });
}

const text = (value: unknown) => ({
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value),
});

// Клиент берёт `fetch` при создании: сначала подмена, затем клиент.
function readerWith(respond: () => Promise<Response>) {
  const mock = vi.fn<typeof fetch>(respond);
  vi.stubGlobal('fetch', mock);
  return { mock, reader: createPageReader({ apiKey: API_KEY }) };
}

describe('F3 T110 createPageReader', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('один запрос: Haiku, ссылка, одна загрузка только с сайта ссылки, пределы токенов', async () => {
    const { mock, reader } = readerWith(() =>
      Promise.resolve(answer([PAGE_BLOCK, text('Читаю страницу.'), text(ANSWER)])),
    );

    await expect(reader.read(ADDRESS)).resolves.toEqual({
      ...ANSWER,
      fetched: true,
      usage: { inputTokens: 12_000, outputTokens: 90 },
    });

    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(init?.body as string)).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 2_000,
      messages: [{ role: 'user', content: ADDRESS }],
      tools: [
        {
          name: 'web_fetch',
          allowed_domains: ['shop.test'],
          allowed_callers: ['direct'],
          max_uses: 1,
          max_content_tokens: 30_000,
        },
      ],
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
  });

  it('сайт не отдал страницу: цена и картинка отбрасываются, название остаётся', async () => {
    const { reader } = readerWith(() => Promise.resolve(answer([REFUSED_BLOCK, text(ANSWER)])));

    await expect(reader.read(ADDRESS)).resolves.toMatchObject({
      title: 'Табурет',
      price: null,
      currency: null,
      imageUrl: null,
      fetched: false,
    });
  });

  it.each([
    ['145,00', '145.00'],
    ['€145,00', '145.00'],
    ['145,5 EUR', '145.5'],
    ['1.299,00 €', '1299.00'],
    ['1,299.00', '1299.00'],
    ['1 299,00', '1299.00'],
    ['145.00', '145.00'],
    ['145', '145'],
    ['€145', '145'],
    ['145 EUR', '145'],
    ['1 299 €', '1299'],
    ['1.234.567,89', '1234567.89'],
    // Неоднозначно или не цена: без изменений, отсеет санитизация.
    ['1.299', '1.299'],
    ['1,299', '1,299'],
    ['1.299.00', '1.299.00'],
    ['145,00 - 200,00', '145,00 - 200,00'],
    ['2 14,50', '2 14,50'],
    ['€10 €5,00', '€10 €5,00'],
    ['WAS 200,00', 'WAS 200,00'],
    ['1.299,000.00', '1.299,000.00'],
  ])('FR-053: цена «%s» → «%s»', async (price, expected) => {
    const { reader } = readerWith(() =>
      Promise.resolve(answer([PAGE_BLOCK, text({ ...ANSWER, price })])),
    );

    await expect(reader.read(ADDRESS)).resolves.toMatchObject({ price: expected });
  });

  it.each([
    ['€', 'EUR'],
    ['£', 'GBP'],
    ['USD', 'USD'],
    ['$', '$'],
    ['constructor', 'constructor'],
  ])('FR-053: валюта «%s» → «%s»', async (currency, expected) => {
    const { reader } = readerWith(() =>
      Promise.resolve(answer([PAGE_BLOCK, text({ ...ANSWER, currency })])),
    );

    await expect(reader.read(ADDRESS)).resolves.toMatchObject({ currency: expected });
  });

  it('FR-037: сервис молчит — ошибка timeout через 20 с', async () => {
    vi.useFakeTimers();
    try {
      const { mock, reader } = readerWith(() => new Promise(() => undefined));
      mock.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );
      const failed = reader.read(ADDRESS).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS);
      await expect(failed).resolves.toMatchObject({ code: 'timeout', usage: undefined });
      expect(mock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['ответ не JSON', () => Promise.resolve(answer([PAGE_BLOCK, text('нет')])), 'bad_answer'],
    ['нет текста', () => Promise.resolve(answer([PAGE_BLOCK])), 'bad_answer'],
    ['обрыв', () => Promise.resolve(answer([text(ANSWER)], 'max_tokens')), 'stop_max_tokens'],
    ['отказ', () => Promise.resolve(answer([], 'refusal')), 'stop_refusal'],
    [
      'кредит кончился',
      () =>
        Promise.resolve(
          Response.json(
            { type: 'error', error: { type: 'invalid_request_error', message: ADDRESS } },
            { status: 400 },
          ),
        ),
      'http_400',
    ],
    ['нет сети', () => Promise.reject(new TypeError(ADDRESS)), 'connection'],
  ])('%s: ошибка с кодом, без повтора, адреса и ключа', async (_name, respond, code) => {
    const { mock, reader } = readerWith(respond);

    const error: unknown = await reader.read(ADDRESS).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(PageReaderError);
    expect(error).toMatchObject({ code });
    expect(mock).toHaveBeenCalledTimes(1);
    for (const secret of [API_KEY, 'secret-path']) {
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(secret);
    }
  });
});

describe('F3 T110 costOf', () => {
  it.each([
    [100_000, 2_000, 0.011],
    [100_001, 2_000, 0.0550005],
  ])('%i входных и %i выходных токенов — $%d', (inputTokens, outputTokens, dollars) => {
    expect(costOf({ inputTokens, outputTokens })).toBeCloseTo(dollars, 10);
  });
});

describe('F3 T110 readableAddress', () => {
  it.each([
    'access_token=x',
    'sessionid=x',
    'sid=1',
    'email=a',
    'to=anna%40example.test',
    'X-Amz-Signature=x',
  ])('FR-052: %s — null', (query) => {
    expect(readableAddress(new URL(`https://a.test/p?id=1&${query}`))).toBeNull();
  });

  it.each([
    ['https://a.test/p?utm_source=x&id=1&fbclid=y#frag', 'https://a.test/p?id=1'],
    ['https://a.test/p?q=a%20b&flag', 'https://a.test/p?q=a%20b&flag'],
  ])('%s → %s', (value, expected) => {
    expect(readableAddress(new URL(value))).toBe(expected);
  });

  it('длиннее 250 символов — null', () => {
    expect(readableAddress(new URL(`https://a.test/${'a'.repeat(250)}`))).toBeNull();
  });
});
