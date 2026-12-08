import { CURRENCY_CODES, type LinkParseResult, type WishInput } from '@family-wishlist/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import {
  fieldErrorText,
  findAlert,
  findButton,
  findInput,
  findStatus,
  INVISIBLE_KEPT,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  text,
  type Language,
} from '../test/page';
import { errorResponse, jsonResponse, renderWithProviders } from '../test/render';
import { WishForm, type WishFormInitial } from './WishForm';

// T019 · FR-006…FR-012; contracts/api.md, «Страницы web», «Ошибки полей формы».
// Контракт компонента, зафиксированный тестом: `onSubmit(input: WishInput): Promise<unknown>`;
// отказ с `ApiError` и `fields` — ошибки под полями. Данные вымышленные (C14).

type FieldName = 'title' | 'description' | 'url' | 'price' | 'currency';
type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type SubmitMock = Mock<(input: WishInput) => Promise<unknown>>;

const LABEL_KEYS: Record<FieldName, string> = {
  title: 'wishes.form.title',
  description: 'wishes.form.description',
  url: 'wishes.form.url',
  price: 'wishes.form.price',
  currency: 'wishes.form.currency',
};
const FIELD_NAMES = Object.keys(LABEL_KEYS) as FieldName[];

function renderForm(onSubmit: SubmitMock = vi.fn(() => Promise.resolve())) {
  const result = renderWithProviders(<WishForm onSubmit={onSubmit} />);
  return { ...result, onSubmit };
}

async function findField(language: Language, field: FieldName): Promise<FieldElement> {
  const element = await screen.findByLabelText(text(language, LABEL_KEYS[field]));
  expect(
    element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement,
    `поле ${field} — не элемент формы`,
  ).toBe(true);
  return element as FieldElement;
}

async function findCurrency(language: Language): Promise<HTMLSelectElement> {
  const select = await findField(language, 'currency');
  expect(select).toBeInstanceOf(HTMLSelectElement);
  return select as HTMLSelectElement;
}

async function fill(values: Partial<Record<FieldName, string>>, language: Language = 'ru') {
  for (const field of FIELD_NAMES) {
    const value = values[field];
    if (value === undefined) continue;
    fireEvent.change(await findField(language, field), { target: { value } });
  }
}

async function submit(language: Language = 'ru') {
  fireEvent.click(await screen.findByRole('button', { name: text(language, 'wishes.form.save') }));
}

// «Значения нет»: пустая строка, `null` или поле отсутствует (contracts/api.md, R-9).
function expectEmpty(value: unknown) {
  expect([undefined, null, '']).toContain(value);
}

async function expectFieldError(field: FieldName, key: string) {
  const element = await findField('ru', field);
  await waitFor(() => {
    expect(fieldErrorText(element)).toBe(text('ru', key));
  });
}

function currencyName(language: Language, code: string): string | undefined {
  return new Intl.DisplayNames(language, { type: 'currency' }).of(code);
}

describe('WishForm', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T019, N-UX-02: у каждого поля подпись (label) из wishes.form.* в локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForm();
      for (const field of FIELD_NAMES) {
        await findField(language, field);
      }
      await screen.findByRole('button', { name: text(language, 'wishes.form.save') });
    },
  );

  // Тест T019 «список валют — CURRENCY_CODES по порядку» заменён проверкой F3 FR-048 в блоке
  // «WishForm F3 T087»: требование изменено решением человека (specs/004-link-parsing/spec.md
  // FR-048; research.md, R-27), тест не ослаблен (C11).

  it.each(['ru', 'en'] as const)(
    'T019, R-7: подпись пункта валюты — «<код> — <название Intl.DisplayNames>» в локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForm();
      const select = await findCurrency(language);
      const labels = new Map(
        Array.from(select.options).map((option) => [option.value, option.textContent.trim()]),
      );

      for (const code of CURRENCY_CODES) {
        const name = currencyName(language, code);
        const label = labels.get(code) ?? '';
        if (name && name !== code) {
          expect(label, code).toBe(`${code} — ${name}`);
        } else {
          // Названия нет — показывается код (R-7).
          expect(label.startsWith(code), code).toBe(true);
        }
      }
      expect(labels.get('USD')).toBe(`USD — ${currencyName(language, 'USD') ?? ''}`);
    },
  );

  it('T019, FR-006…FR-009, «Страницы web»: пробелы по краям всех полей обрезаются до проверки и запроса', async () => {
    const { onSubmit } = renderForm();
    await fill({
      title: '  Кружка  ',
      description: '  Белая, 300 мл  ',
      url: '  https://example.test/a?b=1  ',
      price: '  15  ',
      currency: 'USD',
    });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.title).toBe('Кружка');
    expect(input?.description).toBe('Белая, 300 мл');
    // Ссылка с пробелом по краям не даёт ошибки: форма обрезает, API получает ссылку без пробелов (R-8).
    expect(input?.url).toBe('https://example.test/a?b=1');
    expect(input?.price).toBe('15');
    expect(input?.currency).toBe('USD');
    for (const field of FIELD_NAMES) {
      expect(fieldErrorText(await findField('ru', field)), field).toBeUndefined();
    }
  });

  it('T019, FR-009, «Страницы web»: цена «1 500,50» уходит как «1500.50»', async () => {
    const { onSubmit } = renderForm();
    await fill({ title: 'Кружка', price: '1 500,50', currency: 'AED' });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.price).toBe('1500.50');
    expect(input?.currency).toBe('AED');
  });

  it('T019, FR-005, R-9: абстрактное желание — только название; пустые поля уходят как «значения нет»', async () => {
    const { onSubmit } = renderForm();
    await fill({ title: 'Что-нибудь к чаю', description: '   ', url: '   ', price: '   ' });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.title).toBe('Что-нибудь к чаю');
    expectEmpty(input?.description);
    expectEmpty(input?.url);
    expectEmpty(input?.price);
    expectEmpty(input?.currency);
  });

  it.each<[string, Partial<Record<FieldName, string>>, FieldName, string]>([
    ['название из пробелов', { title: '   ' }, 'title', 'wishes.form.errors.titleRequired'],
    ['название пустое', { title: '' }, 'title', 'wishes.form.errors.titleRequired'],
    ['название 201 символ', { title: 'а'.repeat(201) }, 'title', 'errors.validation.too_big'],
    [
      'описание 2001 символ',
      { title: 'A', description: 'а'.repeat(2001) },
      'description',
      'errors.validation.too_big',
    ],
    [
      'ссылка ftp://',
      { title: 'A', url: 'ftp://example.test' },
      'url',
      'wishes.form.errors.urlInvalid',
    ],
    // F3 FR-046: ссылка без схемы дополняется `https://`; без дополнения — только с `@` до пути.
    [
      'ссылка без схемы с @ до пути',
      { title: 'A', url: 'user@example.test/a' },
      'url',
      'wishes.form.errors.urlInvalid',
    ],
    [
      'ссылка 2049 символов',
      {
        title: 'A',
        url: `https://example.test/${'a'.repeat(2049 - 'https://example.test/'.length)}`,
      },
      'url',
      'errors.validation.too_big',
    ],
    [
      'цена 1.005',
      { title: 'A', price: '1.005', currency: 'USD' },
      'price',
      'wishes.form.errors.priceInvalid',
    ],
    [
      'цена -1',
      { title: 'A', price: '-1', currency: 'USD' },
      'price',
      'wishes.form.errors.priceInvalid',
    ],
    [
      'цена 1000000000',
      { title: 'A', price: '1000000000', currency: 'USD' },
      'price',
      'wishes.form.errors.priceTooBig',
    ],
    [
      'цена без валюты',
      { title: 'A', price: '10' },
      'currency',
      'wishes.form.errors.currencyRequired',
    ],
    [
      'валюта без цены',
      { title: 'A', currency: 'USD' },
      'price',
      'wishes.form.errors.priceRequired',
    ],
  ])(
    'T019, AC-6, FR-012: %s — ошибка wishInputSchema под полем, запроса нет',
    async (_name, values, field, key) => {
      const { onSubmit, fetchMock } = renderForm();
      await fill(values);
      await submit();

      await expectFieldError(field, key);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  // Таблица «Ошибки полей формы» контракта: по одному случаю на строку.
  it.each<[FieldName, string, string]>([
    ['title', 'too_small', 'wishes.form.errors.titleRequired'],
    ['title', 'too_big', 'errors.validation.too_big'],
    ['description', 'too_big', 'errors.validation.too_big'],
    ['url', 'invalid_format', 'wishes.form.errors.urlInvalid'],
    ['url', 'too_big', 'errors.validation.too_big'],
    ['price', 'invalid_format', 'wishes.form.errors.priceInvalid'],
    ['price', 'too_big', 'wishes.form.errors.priceTooBig'],
    ['price', 'custom', 'wishes.form.errors.priceRequired'],
    ['currency', 'custom', 'wishes.form.errors.currencyRequired'],
    ['currency', 'invalid_value', 'wishes.form.errors.currencyInvalid'],
    // «Прочее» — fieldErrorKey(code) F1.
    ['description', 'invalid_format', 'errors.validation.invalid_format'],
    ['title', 'invalid_type', 'errors.validation.generic'],
  ])(
    'T019, R-14: ошибка сервера { path: %s, code: %s } показана под полем текстом %s',
    async (path, code, key) => {
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path, code }])),
      );
      renderForm(onSubmit);
      await fill({
        title: 'Кружка',
        description: 'Белая',
        url: 'https://example.test/a',
        price: '15',
        currency: 'USD',
      });
      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await expectFieldError(path, key);
      for (const other of FIELD_NAMES.filter((name) => name !== path)) {
        expect(fieldErrorText(await findField('ru', other)), other).toBeUndefined();
      }
    },
  );
});

// F3 T038 · R-21, R-22; FR-001…FR-007, FR-012…FR-014; AC-1…AC-4, AC-12, AC-16; SC-007, SC-012;
// contracts/api.md, «Страницы web», «Ошибки полей формы».
//
// Контракт компонента после F3 (реализует T049): пропсы прежние — `initial?`, `onSubmit(input)`;
// `onSubmit` получает `imageUrl`, `store`, `parseStatus` состояния формы. Разбор — запрос W-6
// `POST /api/wishes/parse` (`apps/web/src/api/link-parse.ts`) с `signal`.
//   - Фиксация ссылки `commitUrl(<значение поля после обрезки>)` — при вставке (после применения
//     текста), потере фокуса полем ссылки и отправке формы; значение ≠ `sourceUrl` — картинка и
//     магазин очищаются, `parseStatus` → `not_parsed`, прежний разбор отменяется; W-6 — если
//     значение проходит `wishUrlSchema` и это не отправка.
//   - Ответ применяется, только если он от последнего запуска, желание не сохранено успешно и
//     форма смонтирована: название — если поле пусто; цена и валюта — если пусты обе; картинка
//     и магазин — заменяются; `parseStatus` — исход ответа.
//   - Отмена разбора — только после успешного `onSubmit` и при размонтировании (решение M1
//     2026-12-06). Ошибка проверки формы, отказ `onSubmit` разбор не отменяют.
//   - Одна область `role="status"`: `wishes.form.parsing` во время разбора,
//     `wishes.form.parseFailed` после `failed`, `429`, `401`, сетевого сбоя.
//   - Миниатюра — `WishImage`; поле «Магазин» — `wishes.form.store`, `maxLength` 100,
//     недоступно при пустой ссылке.

const PARSE_ROUTE = 'POST /api/wishes/parse';
const LINK_A = 'https://www.shop.test/item/a';
const LINK_B = 'https://www.shop.test/item/b';

type Found = Extract<LinkParseResult, { status: 'success' | 'partial' }>;

const FOUND_A: Found = {
  status: 'success',
  title: 'Наушники A',
  price: '34990',
  currency: 'RUB',
  imageUrl: 'https://img.shop.test/a.jpg',
  store: 'Магазин A',
};

const FOUND_B: Found = {
  status: 'success',
  title: 'Кофемолка B',
  price: '12990.50',
  currency: 'EUR',
  imageUrl: 'https://img.shop.test/b.jpg',
  store: 'Магазин B',
};

const PARTIAL: Found = {
  status: 'partial',
  title: 'Только название',
  price: null,
  currency: null,
  imageUrl: null,
  store: 'shop.test',
};

type ParseCall = {
  url: string;
  signal: AbortSignal | null | undefined;
  respond: (response: Response) => void;
  fail: (error: Error) => void;
};

function renderParseForm(onSubmit: SubmitMock = vi.fn(() => Promise.resolve())) {
  const calls: ParseCall[] = [];
  const result = renderWithProviders(<WishForm onSubmit={onSubmit} />, {
    handlers: {
      [PARSE_ROUTE]: (init) =>
        new Promise<Response>((resolve, reject) => {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            url: string;
          };
          calls.push({ url: body.url, signal: init?.signal, respond: resolve, fail: reject });
        }),
    },
  });
  return { ...result, onSubmit, calls };
}

function found(result: LinkParseResult): Response {
  return jsonResponse(200, result);
}

// Вставка: событие `paste`, затем браузер применяет текст — событие ввода с новым значением.
async function pasteUrl(value: string, pasted: string = value) {
  const input = await findField('ru', 'url');
  fireEvent.paste(input, { clipboardData: { getData: () => pasted, types: ['text/plain'] } });
  fireEvent.change(input, { target: { value } });
}

async function blurUrl() {
  fireEvent.blur(await findField('ru', 'url'));
}

async function waitForCalls(calls: ParseCall[], count: number) {
  await waitFor(() => {
    expect(calls).toHaveLength(count);
  });
}

// Даёт выполниться ответам и обработчикам: проверка «поздний ответ ничего не изменил».
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function findStore(): Promise<HTMLInputElement> {
  return findInput(text('ru', 'wishes.form.store'));
}

function thumbnail(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector('img');
}

async function valueOf(field: FieldName): Promise<string> {
  return (await findField('ru', field)).value;
}

async function expectFilledWith(result: Found) {
  await waitFor(async () => {
    expect(await valueOf('title')).toBe(result.title ?? '');
  });
  expect(await valueOf('price')).toBe(result.price ?? '');
  expect(await valueOf('currency')).toBe(result.currency ?? '');
  expect((await findStore()).value).toBe(result.store);
}

async function expectFieldsEnabled() {
  for (const field of FIELD_NAMES) {
    expect((await findField('ru', field)).disabled, field).toBe(false);
  }
  expect((await findButton(text('ru', 'wishes.form.save'))).disabled).toBe(false);
}

describe('WishForm F3 T038: разбор ссылки', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  describe('R-21: фиксация ссылки', () => {
    it('FR-001, R-21: вставка запускает W-6 после применения текста — ссылка из поля после вставки', async () => {
      const { calls } = renderParseForm();
      fireEvent.change(await findField('ru', 'url'), {
        target: { value: 'https://www.shop.test/' },
      });
      expect(calls).toHaveLength(0);

      await pasteUrl(`https://www.shop.test/item/a`, 'item/a');

      await waitForCalls(calls, 1);
      expect(calls[0]?.url).toBe(LINK_A);
    });

    it('R-21: вставленная ссылка с пробелами по краям уходит в W-6 обрезанной', async () => {
      const { calls } = renderParseForm();

      await pasteUrl(`  ${LINK_A}  `);

      await waitForCalls(calls, 1);
      expect(calls[0]?.url).toBe(LINK_A);
    });

    it('R-21: потеря фокуса полем ссылки запускает W-6 для набранной ссылки', async () => {
      const { calls } = renderParseForm();
      fireEvent.change(await findField('ru', 'url'), { target: { value: LINK_A } });
      await flush();
      expect(calls).toHaveLength(0);

      await blurUrl();

      await waitForCalls(calls, 1);
      expect(calls[0]?.url).toBe(LINK_A);
    });

    it('FR-002, R-21: повторная вставка той же ссылки и потеря фокуса без изменений запроса не делают', async () => {
      const { calls } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);
      calls[0]?.respond(found(FOUND_A));
      await expectFilledWith(FOUND_A);

      await pasteUrl(LINK_A);
      await blurUrl();
      await pasteUrl(` ${LINK_A} `);
      await blurUrl();
      await flush();

      expect(calls).toHaveLength(1);
    });

    it.each([
      ['ftp://', 'ftp://example.test/item'],
      // FR-046: без схемы и с `@` до пути — не дополняется.
      ['без схемы с @ до пути', 'user@shop.test/item'],
      ['длиннее 2048', `https://shop.test/${'a'.repeat(2048)}`],
    ])('R-21: невалидная по wishUrlSchema ссылка (%s) — W-6 не вызывается', async (_title, url) => {
      const { calls } = renderParseForm();

      await pasteUrl(url);
      await blurUrl();
      await flush();

      expect(calls).toHaveLength(0);
    });

    it('R-21: отправка с набранной, но не зафиксированной ссылкой — W-6 не вызывается, parseStatus not_parsed', async () => {
      const { calls, onSubmit } = renderParseForm();
      await fill({ title: 'Кружка', url: LINK_A });

      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await flush();
      expect(calls).toHaveLength(0);
      const input = onSubmit.mock.calls[0]?.[0];
      expect(input?.url).toBe(LINK_A);
      expect(input?.parseStatus).toBe('not_parsed');
      expectEmpty(input?.imageUrl);
      expectEmpty(input?.store);
    });
  });

  describe('FR-005, SC-012: индикатор и доступность формы', () => {
    it('AC-4, FR-005: во время разбора — role="status" с wishes.form.parsing; поля и кнопка доступны, ввод работает', async () => {
      const { calls } = renderParseForm();

      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      await findStatus(text('ru', 'wishes.form.parsing'));
      await expectFieldsEnabled();
      expect((await findStore()).disabled).toBe(false);
      fireEvent.change(await findField('ru', 'title'), { target: { value: 'Моё' } });
      expect(await valueOf('title')).toBe('Моё');
    });

    it.each(['ru', 'en'] as const)(
      'FR-042: индикатор и сообщение о сбое — ключи локали %s',
      async (language) => {
        await i18n.changeLanguage(language);
        const { calls } = renderParseForm();
        const input = await screen.findByLabelText(text(language, 'wishes.form.url'));
        fireEvent.paste(input, { clipboardData: { getData: () => LINK_A } });
        fireEvent.change(input, { target: { value: LINK_A } });
        await waitForCalls(calls, 1);

        await findStatus(text(language, 'wishes.form.parsing'));
        calls[0]?.respond(found({ status: 'failed' }));
        await findStatus(text(language, 'wishes.form.parseFailed'));
        expect(screen.queryByText(text(language, 'wishes.form.parsing'))).toBeNull();
      },
    );
  });

  describe('FR-001, FR-003, FR-004, FR-013, FR-014: применение ответа', () => {
    it('AC-1, FR-001, FR-013: success заполняет пустые поля, миниатюру и магазин; индикатор скрыт', async () => {
      const { calls, container } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      calls[0]?.respond(found(FOUND_A));

      await expectFilledWith(FOUND_A);
      const img = thumbnail(container);
      expect(img?.getAttribute('src')).toBe(FOUND_A.imageUrl);
      expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(img?.getAttribute('alt')).toBe('');
      expect(screen.queryByText(text('ru', 'wishes.form.parsing'))).toBeNull();
      expect(screen.queryByText(text('ru', 'wishes.form.parseFailed'))).toBeNull();
      expect(await valueOf('url')).toBe(LINK_A);
    });

    it('AC-2, FR-004: partial — найденное заполнено, прочее пусто и доступно, картинки нет', async () => {
      const { calls, container } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      calls[0]?.respond(found(PARTIAL));

      await expectFilledWith(PARTIAL);
      expect(thumbnail(container)).toBeNull();
      await expectFieldsEnabled();
    });

    it('AC-12, FR-003: название, цена и валюта, введённые пользователем, не меняются; картинка и магазин заполнены', async () => {
      const { calls, container } = renderParseForm();
      await fill({ title: 'Моё', price: '100', currency: 'USD' });
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      calls[0]?.respond(found(FOUND_A));

      await waitFor(async () => {
        expect((await findStore()).value).toBe(FOUND_A.store);
      });
      expect(await valueOf('title')).toBe('Моё');
      expect(await valueOf('price')).toBe('100');
      expect(await valueOf('currency')).toBe('USD');
      expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_A.imageUrl);
    });

    it.each<[string, Partial<Record<FieldName, string>>]>([
      ['цена без валюты', { price: '100' }],
      ['валюта без цены', { currency: 'USD' }],
    ])(
      'Edge Cases, FR-003: введена %s — цена и валюта ответа не заполняются, название заполняется',
      async (_title, values) => {
        const { calls } = renderParseForm();
        await fill(values);
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);

        calls[0]?.respond(found(FOUND_A));

        await waitFor(async () => {
          expect(await valueOf('title')).toBe(FOUND_A.title);
        });
        expect(await valueOf('price')).toBe(values.price ?? '');
        expect(await valueOf('currency')).toBe(values.currency ?? '');
      },
    );

    it.each<[string, (call: ParseCall) => void]>([
      ['failed', (call) => call.respond(found({ status: 'failed' }))],
      ['429 RATE_LIMITED', (call) => call.respond(errorResponse(429, 'RATE_LIMITED'))],
      ['401 UNAUTHENTICATED', (call) => call.respond(errorResponse(401, 'UNAUTHENTICATED'))],
      ['сетевой сбой', (call) => call.fail(new TypeError('Failed to fetch'))],
      [
        'ответ вне контракта',
        (call) => call.respond(jsonResponse(200, { ...FOUND_A, imageUrl: null })),
      ],
    ])(
      'FR-007, FR-040, US2 сценарий 4: %s → wishes.form.parseFailed в role="status"; ссылка и введённые значения сохранены',
      async (_title, answer) => {
        const { calls, container } = renderParseForm();
        await fill({ title: 'Моё', description: 'Чёрные' });
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);

        answer(calls[0] as ParseCall);

        await findStatus(text('ru', 'wishes.form.parseFailed'));
        expect(screen.queryByText(text('ru', 'wishes.form.parsing'))).toBeNull();
        expect(await valueOf('url')).toBe(LINK_A);
        expect(await valueOf('title')).toBe('Моё');
        expect(await valueOf('description')).toBe('Чёрные');
        expect(await valueOf('price')).toBe('');
        expect((await findStore()).value).toBe('');
        expect(thumbnail(container)).toBeNull();
        await expectFieldsEnabled();
      },
    );

    it('R-15, C24: значения ответа — текстом React, разметка из ответа не создаётся', async () => {
      const { calls, container } = renderParseForm();
      const title = '<img src=x onerror=alert(1)><b>Наушники</b>';
      const store = '<i>Shop</i>';
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      calls[0]?.respond(found({ ...FOUND_A, title, store }));

      await waitFor(async () => {
        expect(await valueOf('title')).toBe(title);
      });
      expect((await findStore()).value).toBe(store);
      expect(container.querySelectorAll('b, i')).toHaveLength(0);
      const images = container.querySelectorAll('img');
      expect(images).toHaveLength(1);
      expect(images[0]?.getAttribute('src')).toBe(FOUND_A.imageUrl);
      // Уточнение, не ослабление (C11): React 19 отражает значение управляемого <input> в атрибут
      // `value`, и текст ответа законно попадает в innerHTML как данные атрибута. Проверяется
      // намерение: из ответа не создано ни одного обработчика событий.
      expect(container.querySelector('[onerror]')).toBeNull();
      for (const element of container.querySelectorAll('*')) {
        const handlers = element.getAttributeNames().filter((name) => name.startsWith('on'));
        expect(handlers, element.tagName).toEqual([]);
      }
    });
  });

  describe('FR-006, FR-014: смена ссылки во время разбора', () => {
    it('FR-006: смена ссылки до ответа — первый запрос отменён, применяется только ответ последней ссылки', async () => {
      const { calls, container } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      await pasteUrl(LINK_B);
      await waitForCalls(calls, 2);

      expect(calls[0]?.signal?.aborted).toBe(true);
      expect(calls[1]?.signal?.aborted).toBe(false);
      expect(calls[1]?.url).toBe(LINK_B);
      // Поздний ответ прежней ссылки приходит первым — он отбрасывается.
      calls[0]?.respond(found(FOUND_A));
      await flush();
      expect(await valueOf('title')).toBe('');
      calls[1]?.respond(found(FOUND_B));

      await expectFilledWith(FOUND_B);
      expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_B.imageUrl);
    });

    it('FR-014, ✅ Q-38: смена ссылки сразу очищает картинку и магазин прежней ссылки; название остаётся', async () => {
      const { calls, container } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);
      calls[0]?.respond(found(FOUND_A));
      await expectFilledWith(FOUND_A);
      expect(thumbnail(container)).not.toBeNull();

      await pasteUrl(LINK_B);
      await waitForCalls(calls, 2);

      await waitFor(() => {
        expect(thumbnail(container)).toBeNull();
      });
      expect((await findStore()).value).toBe('');
      expect(await valueOf('title')).toBe(FOUND_A.title);
      await findStatus(text('ru', 'wishes.form.parsing'));
    });

    it('FR-014, ✅ Q-31: ответ новой ссылки заменяет картинку и магазин, но не заполненное название', async () => {
      const { calls, container } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);
      calls[0]?.respond(found(FOUND_A));
      await expectFilledWith(FOUND_A);

      await pasteUrl(LINK_B);
      await waitForCalls(calls, 2);
      calls[1]?.respond(found(FOUND_B));

      await waitFor(async () => {
        expect((await findStore()).value).toBe(FOUND_B.store);
      });
      expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_B.imageUrl);
      expect(await valueOf('title')).toBe(FOUND_A.title);
      expect(await valueOf('price')).toBe(FOUND_A.price);
      expect(await valueOf('currency')).toBe(FOUND_A.currency);
    });

    it('T053 R53-1, FR-014, FR-015: набранная без фиксации ссылка B после разбора A — onSubmit без картинки и магазина A, W-6 для B не вызывается', async () => {
      const { calls, container, onSubmit } = renderParseForm();
      await fill({ title: 'Моё' });
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);
      calls[0]?.respond(found(FOUND_A));
      await waitFor(async () => {
        expect((await findStore()).value).toBe(FOUND_A.store);
      });
      expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_A.imageUrl);

      // Ссылка B набрана без вставки и без потери фокуса — не зафиксирована.
      fireEvent.change(await findField('ru', 'url'), { target: { value: LINK_B } });
      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      const input = onSubmit.mock.calls[0]?.[0];
      expect(input?.url).toBe(LINK_B);
      expect(input?.imageUrl).toBeNull();
      expect(input?.store).toBeNull();
      expect(input?.parseStatus).toBe('not_parsed');
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls.some((call) => call.url === LINK_B)).toBe(false);
    });
  });

  describe('FR-006, AC-16, решение M1: отправка во время разбора', () => {
    it('AC-16: успешная отправка во время разбора отменяет запрос; поздний ответ форму не меняет', async () => {
      const { calls, container, onSubmit } = renderParseForm();
      await fill({ title: 'Моё' });
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      await submit();
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(calls[0]?.signal?.aborted).toBe(true);
      });
      const input = onSubmit.mock.calls[0]?.[0];
      expect(input?.title).toBe('Моё');
      expect(input?.url).toBe(LINK_A);
      expect(input?.parseStatus).toBe('not_parsed');
      expectEmpty(input?.imageUrl);
      expectEmpty(input?.store);

      calls[0]?.respond(found(FOUND_A));
      await flush();

      expect(await valueOf('title')).toBe('Моё');
      expect(await valueOf('price')).toBe('');
      expect(await valueOf('currency')).toBe('');
      expect((await findStore()).value).toBe('');
      expect(thumbnail(container)).toBeNull();
      expect(calls).toHaveLength(1);
    });

    it('M1: отправка с ошибкой проверки формы разбор не отменяет — ответ заполняет пустые поля', async () => {
      const { calls, container, onSubmit } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      await submit();
      await expectFieldError('title', 'wishes.form.errors.titleRequired');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(calls[0]?.signal?.aborted).toBe(false);

      calls[0]?.respond(found(FOUND_A));

      await expectFilledWith(FOUND_A);
      expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_A.imageUrl);
      expect(calls).toHaveLength(1);
    });

    it.each<[string, Error]>([
      ['ответом 400', new ApiError('VALIDATION_ERROR', 400, [{ path: 'title', code: 'too_big' }])],
      ['сетевым сбоем', new ApiError('UNKNOWN', 0)],
      ['ответом 500', new ApiError('INTERNAL_ERROR', 500)],
    ])(
      'M1, FR-006: отправка с %s разбор не отменяет — ответ заполняет пустые поля по FR-003',
      async (_title, error) => {
        const onSubmit: SubmitMock = vi.fn(() => Promise.reject(error));
        const { calls, container } = renderParseForm(onSubmit);
        await fill({ title: 'Моё' });
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);

        await submit();
        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
        await flush();
        expect(calls[0]?.signal?.aborted).toBe(false);

        calls[0]?.respond(found(FOUND_A));

        await waitFor(async () => {
          expect(await valueOf('price')).toBe(FOUND_A.price);
        });
        expect(await valueOf('currency')).toBe(FOUND_A.currency);
        expect(await valueOf('title')).toBe('Моё');
        expect((await findStore()).value).toBe(FOUND_A.store);
        expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_A.imageUrl);
      },
    );

    it('T053 R53-2, AC-16: потеря фокуса ссылкой перед успешной отправкой — W-6 запущен один раз и отменён после успеха', async () => {
      const { calls, onSubmit } = renderParseForm();
      await fill({ title: 'Моё', url: LINK_A });
      await blurUrl();
      await waitForCalls(calls, 1);
      expect(calls[0]?.url).toBe(LINK_A);
      expect(calls[0]?.signal?.aborted).toBe(false);

      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(calls[0]?.signal?.aborted).toBe(true);
      });
      expect(onSubmit.mock.calls[0]?.[0].url).toBe(LINK_A);
      await flush();
      expect(calls).toHaveLength(1);
    });

    it('T053 R53-2, M1: потеря фокуса ссылкой перед отправкой с отказом 400 — W-6 запущен один раз и не отменён', async () => {
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path: 'title', code: 'too_big' }])),
      );
      const { calls } = renderParseForm(onSubmit);
      await fill({ title: 'Моё', url: LINK_A });
      await blurUrl();
      await waitForCalls(calls, 1);

      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.signal?.aborted).toBe(false);
    });

    it('R-21: размонтирование формы отменяет запрос', async () => {
      const { calls, unmount } = renderParseForm();
      await pasteUrl(LINK_A);
      await waitForCalls(calls, 1);

      unmount();

      expect(calls[0]?.signal?.aborted).toBe(true);
    });

    it.each<[string, string, (call: ParseCall) => void]>([
      ['success', 'success', (call) => call.respond(found(FOUND_A))],
      ['partial', 'partial', (call) => call.respond(found(PARTIAL))],
      ['failed', 'failed', (call) => call.respond(found({ status: 'failed' }))],
      ['429', 'not_parsed', (call) => call.respond(errorResponse(429, 'RATE_LIMITED'))],
      ['сетевой сбой', 'not_parsed', (call) => call.fail(new TypeError('Failed to fetch'))],
    ])(
      'R-5, R-21: после ответа %s onSubmit получает parseStatus %s, картинку и магазин ответа',
      async (_title, parseStatus, answer) => {
        const { calls, onSubmit } = renderParseForm();
        await fill({ title: 'Моё' });
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);
        answer(calls[0] as ParseCall);
        await waitFor(() => {
          expect(screen.queryByText(text('ru', 'wishes.form.parsing'))).toBeNull();
        });

        await submit();

        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
        const input = onSubmit.mock.calls[0]?.[0];
        expect(input?.url).toBe(LINK_A);
        expect(input?.parseStatus).toBe(parseStatus);
        if (parseStatus === 'success') {
          expect(input?.imageUrl).toBe(FOUND_A.imageUrl);
          expect(input?.store).toBe(FOUND_A.store);
        } else if (parseStatus === 'partial') {
          expectEmpty(input?.imageUrl);
          expect(input?.store).toBe(PARTIAL.store);
        } else {
          expectEmpty(input?.imageUrl);
          expectEmpty(input?.store);
        }
      },
    );
  });

  describe('FR-012, FR-015, R-22: поле «Магазин»', () => {
    it.each(['ru', 'en'] as const)(
      'FR-012: поле «Магазин» — подпись wishes.form.store (%s), maxLength 100',
      async (language) => {
        await i18n.changeLanguage(language);
        renderParseForm();

        const store = await findInput(text(language, 'wishes.form.store'));

        expect(store.maxLength).toBe(100);
      },
    );

    it('FR-015: поле «Магазин» недоступно при пустой ссылке и доступно со ссылкой', async () => {
      renderParseForm();

      expect((await findStore()).disabled).toBe(true);
      fireEvent.change(await findField('ru', 'url'), { target: { value: LINK_A } });
      await waitFor(async () => {
        expect((await findStore()).disabled).toBe(false);
      });
      fireEvent.change(await findField('ru', 'url'), { target: { value: '' } });
      await waitFor(async () => {
        expect((await findStore()).disabled).toBe(true);
      });
    });

    it.each<[string, string]>([
      ['too_big', 'errors.validation.too_big'],
      ['invalid_format', 'errors.validation.invalid_format'],
      ['custom', 'errors.generic'],
    ])(
      '«Ошибки полей формы»: ошибка сервера { path: store, code: %s } — под полем «Магазин» текстом %s',
      async (code, key) => {
        const onSubmit: SubmitMock = vi.fn(() =>
          Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path: 'store', code }])),
        );
        const { calls } = renderParseForm(onSubmit);
        await fill({ title: 'Моё' });
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);
        calls[0]?.respond(found(FOUND_A));
        await expectFilledWith({ ...FOUND_A, title: 'Моё' });

        await submit();

        const store = await findStore();
        await waitFor(() => {
          expect(fieldErrorText(store)).toBe(text('ru', key));
        });
        for (const field of FIELD_NAMES) {
          expect(fieldErrorText(await findField('ru', field)), field).toBeUndefined();
        }
      },
    );

    it.each<[string, string]>([
      ['imageUrl', 'invalid_format'],
      ['imageUrl', 'custom'],
      ['parseStatus', 'custom'],
      ['parseStatus', 'invalid_value'],
    ])(
      '«Ошибки полей формы»: ошибка сервера { path: %s, code: %s } — ошибка формы errors.generic',
      async (path, code) => {
        const onSubmit: SubmitMock = vi.fn(() =>
          Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path, code }])),
        );
        const { calls } = renderParseForm(onSubmit);
        await fill({ title: 'Моё' });
        await pasteUrl(LINK_A);
        await waitForCalls(calls, 1);
        calls[0]?.respond(found(FOUND_A));
        await expectFilledWith({ ...FOUND_A, title: 'Моё' });

        await submit();

        await findAlert(text('ru', 'errors.generic'));
        for (const field of FIELD_NAMES) {
          expect(fieldErrorText(await findField('ru', field)), field).toBeUndefined();
        }
        expect(fieldErrorText(await findStore())).toBeUndefined();
      },
    );
  });
});

// T057 · F3 User Story 3: «Убрать картинку», поле «Магазин», нет поля адреса картинки
// (specs/004-link-parsing/spec.md FR-011, FR-012; AC-15; ✅ Q-34; contracts/api.md, «Страницы web»).
// Интерфейс, зафиксированный тестом:
//   - при картинке — миниатюра `WishImage` и кнопка `type="button"` с текстом
//     `wishes.form.removeImage` рядом с ней: их общий контейнер не содержит полей формы;
//   - нажатие очищает `imageUrl` (миниатюры нет, `onSubmit` получает `imageUrl: null`),
//     `parseStatus` и магазин не меняет; запроса W-6 и отправки формы нет;
//   - без картинки кнопки нет;
//   - элементы формы — только `title`, `description`, `url`, `price`, `currency`, `store`.

const FORM_CONTROL_NAMES = ['title', 'description', 'url', 'price', 'currency', 'store'];

// Желание с картинкой и магазином для формы изменения.
const INITIAL_WITH_IMAGE = {
  title: 'Наушники A',
  description: null,
  url: LINK_A,
  price: '34990',
  currency: 'RUB',
  imageUrl: 'https://img.shop.test/initial-a.jpg',
  store: 'Магазин A',
  parseStatus: 'success',
} as const satisfies WishFormInitial;

function renderEditForm(
  initial: WishFormInitial = INITIAL_WITH_IMAGE,
  onSubmit: SubmitMock = vi.fn(() => Promise.resolve()),
) {
  const calls: ParseCall[] = [];
  const result = renderWithProviders(<WishForm initial={initial} onSubmit={onSubmit} />, {
    handlers: {
      [PARSE_ROUTE]: (init) =>
        new Promise<Response>((resolve, reject) => {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            url: string;
          };
          calls.push({ url: body.url, signal: init?.signal, respond: resolve, fail: reject });
        }),
    },
  });
  return { ...result, onSubmit, calls };
}

function queryRemoveImage(language: Language = 'ru'): HTMLElement | null {
  return screen.queryByRole('button', { name: text(language, 'wishes.form.removeImage') });
}

// Кнопка «Убрать картинку» — у миниатюры: наименьший общий контейнер без полей формы.
function expectNextToThumbnail(button: HTMLElement, img: HTMLImageElement) {
  let container: HTMLElement | null = button.parentElement;
  while (container && !container.contains(img)) container = container.parentElement;
  expect(container, 'кнопка и миниатюра без общего контейнера').not.toBeNull();
  expect(
    container?.querySelectorAll('input, textarea, select'),
    'кнопка не у миниатюры: в общем контейнере поля формы',
  ).toHaveLength(0);
}

// Элементы формы — только поля таблицы; адреса картинки нет ни в имени, ни в значении.
function expectNoImageUrlField(form: HTMLElement, imageUrl: string) {
  const controls = Array.from(
    form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input, textarea, select',
    ),
  );
  expect(controls.map((control) => control.name).sort()).toEqual([...FORM_CONTROL_NAMES].sort());
  for (const control of controls) {
    expect(control.value, control.name).not.toContain(imageUrl);
  }
}

function formOf(container: HTMLElement): HTMLElement {
  const form = container.querySelector('form');
  expect(form).not.toBeNull();
  return form as HTMLElement;
}

describe('WishForm F3 T057: картинка и магазин', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T057, FR-011, C15: после разбора с картинкой — кнопка wishes.form.removeImage (%s) у миниатюры, type="button"',
    async (language) => {
      await i18n.changeLanguage(language);
      const { calls, container } = renderParseForm();
      const input = await screen.findByLabelText(text(language, 'wishes.form.url'));
      fireEvent.paste(input, { clipboardData: { getData: () => LINK_A } });
      fireEvent.change(input, { target: { value: LINK_A } });
      await waitForCalls(calls, 1);
      calls[0]?.respond(found(FOUND_A));

      const button = await screen.findByRole('button', {
        name: text(language, 'wishes.form.removeImage'),
      });
      expect(button.getAttribute('type')).toBe('button');
      const img = thumbnail(container);
      expect(img?.getAttribute('src')).toBe(FOUND_A.imageUrl);
      expectNextToThumbnail(button, img as HTMLImageElement);
    },
  );

  it('T057, FR-011, ✅ Q-34: «Убрать картинку» очищает картинку; parseStatus и магазин не меняются; W-6 и отправки нет', async () => {
    const { calls, container, onSubmit } = renderParseForm();
    await pasteUrl(LINK_A);
    await waitForCalls(calls, 1);
    calls[0]?.respond(found(FOUND_A));
    await expectFilledWith(FOUND_A);

    fireEvent.click(await findButton(text('ru', 'wishes.form.removeImage')));

    await waitFor(() => {
      expect(thumbnail(container)).toBeNull();
    });
    expect(queryRemoveImage()).toBeNull();
    expect((await findStore()).value).toBe(FOUND_A.store);
    expect(await valueOf('url')).toBe(LINK_A);
    expect(onSubmit).not.toHaveBeenCalled();
    await flush();
    expect(calls).toHaveLength(1);

    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.imageUrl).toBeNull();
    expect(input?.parseStatus).toBe('success');
    expect(input?.store).toBe(FOUND_A.store);
    expect(input?.url).toBe(LINK_A);
  });

  it('T057, AC-15, US3-3, FR-011, FR-012: убрать картинку, изменить магазин, сохранить — imageUrl: null, магазин введённый после обрезки пробелов', async () => {
    const { calls, onSubmit } = renderParseForm();
    await pasteUrl(LINK_A);
    await waitForCalls(calls, 1);
    calls[0]?.respond(found(FOUND_A));
    await expectFilledWith(FOUND_A);

    fireEvent.click(await findButton(text('ru', 'wishes.form.removeImage')));
    fireEvent.change(await findStore(), { target: { value: '  Мой  магазин  ' } });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.imageUrl).toBeNull();
    // Как введён: обрезаются только пробелы по краям.
    expect(input?.store).toBe('Мой  магазин');
    expect(input?.parseStatus).toBe('success');
    expect(input?.title).toBe(FOUND_A.title);
  });

  it('T057, FR-011: без картинки кнопки wishes.form.removeImage нет — пустая форма и ответ partial', async () => {
    const { calls, container } = renderParseForm();
    await findField('ru', 'url');
    expect(queryRemoveImage()).toBeNull();
    // Ключ есть в локали: отсутствие кнопки — не отсутствие ключа.
    text('ru', 'wishes.form.removeImage');

    await pasteUrl(LINK_A);
    await waitForCalls(calls, 1);
    calls[0]?.respond(found(PARTIAL));
    await expectFilledWith(PARTIAL);

    expect(thumbnail(container)).toBeNull();
    expect(queryRemoveImage()).toBeNull();
  });

  it('T057, FR-011, ✅ Q-34: форма создания — поля адреса картинки нет до и после разбора; картинка — только миниатюра с «Убрать картинку»', async () => {
    const { calls, container } = renderParseForm();
    await findField('ru', 'url');
    expectNoImageUrlField(formOf(container), FOUND_A.imageUrl ?? '');

    await pasteUrl(LINK_A);
    await waitForCalls(calls, 1);
    calls[0]?.respond(found(FOUND_A));
    await expectFilledWith(FOUND_A);

    expectNoImageUrlField(formOf(container), FOUND_A.imageUrl ?? '');
    expect(thumbnail(container)?.getAttribute('src')).toBe(FOUND_A.imageUrl);
    expect(await findButton(text('ru', 'wishes.form.removeImage'))).toBeDefined();
  });

  it('T057, FR-011, ✅ Q-34: форма изменения с картинкой — миниатюра и «Убрать картинку», поля адреса картинки нет', async () => {
    const { container } = renderEditForm();
    await findField('ru', 'url');

    expectNoImageUrlField(formOf(container), INITIAL_WITH_IMAGE.imageUrl);
    const img = thumbnail(container);
    expect(img?.getAttribute('src')).toBe(INITIAL_WITH_IMAGE.imageUrl);
    expectNextToThumbnail(
      await findButton(text('ru', 'wishes.form.removeImage')),
      img as HTMLImageElement,
    );
  });

  it('T057, FR-011, AC-15: форма изменения — «Убрать картинку» и изменённый магазин уходят в onSubmit; parseStatus желания не меняется, W-6 нет', async () => {
    const { calls, container, onSubmit } = renderEditForm();
    await findField('ru', 'url');

    fireEvent.click(await findButton(text('ru', 'wishes.form.removeImage')));
    await waitFor(() => {
      expect(thumbnail(container)).toBeNull();
    });
    fireEvent.change(await findStore(), { target: { value: ' Другой магазин ' } });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.url).toBe(INITIAL_WITH_IMAGE.url);
    expect(input?.imageUrl).toBeNull();
    expect(input?.store).toBe('Другой магазин');
    expect(input?.parseStatus).toBe(INITIAL_WITH_IMAGE.parseStatus);
    await flush();
    expect(calls).toHaveLength(0);
  });

  // Ревью R4: кнопка исчезает вместе с картинкой — фокус не должен уйти на body.
  // T092: требование изменено решением человека 2026-12-06 (находка R-2 ревью T086; FR-011;
  // research.md, R-22, R-27): фокус — на поле «Название», следующее после миниатюры при порядке
  // FR-047; прежнее ожидание — поле «Магазин». Смена требования, не ослабление (C11).
  it.each(['создания', 'изменения'] as const)(
    'T092, FR-011, US3-3, R-22 (ревью R4, R-2): форма %s — после «Убрать картинку» фокус на поле «Название» (name="title")',
    async (kind) => {
      let container: HTMLElement;
      if (kind === 'создания') {
        const rendered = renderParseForm();
        container = rendered.container;
        await pasteUrl(LINK_A);
        await waitForCalls(rendered.calls, 1);
        rendered.calls[0]?.respond(found(FOUND_A));
        await expectFilledWith(FOUND_A);
      } else {
        container = renderEditForm().container;
        await findField('ru', 'url');
      }

      const button = await findButton(text('ru', 'wishes.form.removeImage'));
      button.focus();
      expect(document.activeElement).toBe(button);
      fireEvent.click(button);

      await waitFor(() => {
        expect(thumbnail(container)).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement?.getAttribute('name')).toBe('title');
      });
      expect(document.activeElement).toBe(await findField('ru', 'title'));
    },
  );
});

// T083 · FR-046, R-26; US1 сценарий 8; Edge Cases «Ссылка без схемы».
// Интерфейс, зафиксированный тестом: при вставке, уходе из поля ссылки и отправке формы (Enter без
// ухода из поля) значение поля обрезается; непустое без схемы (`^[a-z][a-z0-9+-]*:` без учёта
// регистра) заменяется на `https://` + значение, начинающееся с `//` — на `https:` + значение.
// С `@` до первого `/`, `?`, `#` после ведущих `//` — не дополняется. Дополненное значение — в поле,
// в теле W-6 и в `onSubmit`. Данные вымышленные (C14): `ivan@mail.example` вместо адреса из спеки.

type Trigger = 'вставка' | 'уход из поля' | 'Enter';
const TRIGGERS: readonly Trigger[] = ['вставка', 'уход из поля', 'Enter'];

type FormKind = 'создания' | 'изменения';
const FORM_KINDS: readonly FormKind[] = ['создания', 'изменения'];

function renderKind(kind: FormKind) {
  return kind === 'создания' ? renderParseForm() : renderEditForm();
}

// Название для отправки формы создания; у формы изменения название есть.
async function prepare(kind: FormKind) {
  if (kind === 'создания') await fill({ title: 'Моё' });
}

// Ввод ссылки и фиксация по `trigger`. Enter в поле — отправка формы без события `blur`:
// jsdom не выполняет неявную отправку, событие `submit` формы — то, что даёт браузер.
async function enterUrl(trigger: Trigger, value: string, container: HTMLElement) {
  if (trigger === 'вставка') {
    await pasteUrl(value);
    return;
  }
  fireEvent.change(await findField('ru', 'url'), { target: { value } });
  if (trigger === 'уход из поля') await blurUrl();
  else fireEvent.submit(formOf(container));
}

function cases<T extends unknown[]>(rows: readonly T[]): [FormKind, Trigger, ...T][] {
  return FORM_KINDS.flatMap((kind) =>
    TRIGGERS.flatMap((trigger) =>
      rows.map((row): [FormKind, Trigger, ...T] => [kind, trigger, ...row]),
    ),
  );
}

const COMPLETED: readonly [string, string][] = [
  ['amazon.com/dp/B0', 'https://amazon.com/dp/B0'],
  ['  www.ozon.ru/p  ', 'https://www.ozon.ru/p'],
  ['amazon.com:8080/x', 'https://amazon.com:8080/x'],
  ['//shop.example/p', 'https://shop.example/p'],
  ['medium.com/@user/p', 'https://medium.com/@user/p'],
];

const NOT_COMPLETED: readonly [string][] = [
  ['mailto:a@b.c'],
  ['javascript:alert(1)'],
  ['ftp://a.b'],
  ['localhost:3000/x'],
  ['ivan@mail.example'],
  ['shop.example@evil.example/p'],
  ['//user@evil.example'],
];

const UNCHANGED: readonly [string][] = [['http://a.b'], ['HTTPS://A.B']];

describe('WishForm F3 T083: ссылка без схемы (FR-046, R-26)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(cases(COMPLETED))(
    'T083, FR-046, US1 сценарий 8: форма %s, %s — «%s» дополняется до «%s» в поле, в W-6 и в onSubmit',
    async (kind, trigger, value, expected) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);

      await waitFor(async () => {
        expect(await valueOf('url')).toBe(expected);
      });
      if (trigger === 'Enter') {
        // Отправка W-6 не запускает (R-21).
        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
        await flush();
        expect(calls).toHaveLength(0);
      } else {
        await waitForCalls(calls, 1);
        expect(calls[0]?.url).toBe(expected);
        await submit();
        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
      }
      expect(onSubmit.mock.calls[0]?.[0].url).toBe(expected);
      expect(fieldErrorText(await findField('ru', 'url'))).toBeUndefined();
    },
  );

  it.each(cases(NOT_COMPLETED))(
    'T083, FR-046, Edge Cases: форма %s, %s — «%s» не дополняется, W-6 нет, при отправке — ошибка поля ссылки F2',
    async (kind, trigger, value) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);
      if (trigger !== 'Enter') await submit();

      await expectFieldError('url', 'wishes.form.errors.urlInvalid');
      expect(await valueOf('url')).toBe(value);
      expect(onSubmit).not.toHaveBeenCalled();
      await flush();
      expect(calls).toHaveLength(0);
    },
  );

  it.each(cases(UNCHANGED))(
    'T083, FR-046: форма %s, %s — «%s» со схемой не меняется',
    async (kind, trigger, value) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);
      if (trigger === 'Enter') {
        await flush();
        expect(calls).toHaveLength(0);
      } else {
        await waitForCalls(calls, 1);
        expect(calls[0]?.url).toBe(value);
        await submit();
      }

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      expect(onSubmit.mock.calls[0]?.[0].url).toBe(value);
      expect(await valueOf('url')).toBe(value);
    },
  );

  it.each(cases<[string]>([[''], ['   ']]).filter(([, trigger]) => trigger !== 'вставка'))(
    'T083, FR-046: форма %s, %s — «%s» остаётся пустым, W-6 нет',
    async (kind, trigger, value) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);
      if (trigger !== 'Enter') await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      expectEmpty(onSubmit.mock.calls[0]?.[0].url);
      expect(await valueOf('url')).toBe('');
      await flush();
      expect(calls).toHaveLength(0);
    },
  );

  it('T083, FR-002, FR-046: вставка «a.com/x», затем уход из поля — один запрос W-6 с дополненной ссылкой', async () => {
    const { calls } = renderParseForm();

    await pasteUrl('a.com/x');
    await waitFor(async () => {
      expect(await valueOf('url')).toBe('https://a.com/x');
    });
    await blurUrl();
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://a.com/x');
  });

  it.each(FORM_KINDS)(
    'T083, FR-046, Edge Cases: форма %s — без схемы 2041 символ дополняется до 2049; W-6 нет, при отправке ошибка too_big',
    async (kind) => {
      const value = `a.com/${'a'.repeat(2041 - 'a.com/'.length)}`;
      expect(value).toHaveLength(2041);
      const { calls, onSubmit } = renderKind(kind);
      await prepare(kind);

      await pasteUrl(value);
      await waitFor(async () => {
        expect(await valueOf('url')).toBe(`https://${value}`);
      });
      expect(await valueOf('url')).toHaveLength(2049);
      await blurUrl();
      await submit();

      await expectFieldError('url', 'errors.validation.too_big');
      expect(onSubmit).not.toHaveBeenCalled();
      await flush();
      expect(calls).toHaveLength(0);
    },
  );
});

// T089 · FR-046, R-26; Edge Cases «Ссылка с ведущим `/` или `\`», «…имя пользователя или пароль»,
// «Имя хоста без точки с портом», «Ссылка с пробелами по краям». Находки ревью T086.
// Интерфейс, зафиксированный тестом: значение с ведущим `/` или `\` не дополняется, кроме `//` и
// третьего символа не `/` и не `\`; дополненное значение, которое WHATWG URL не разбирает или
// разбирает с непустым именем пользователя или паролем, не дополняется (табуляцию внутри значения
// разбор удаляет). Обрезанное значение записывается в поле при каждой фиксации, даже без дополнения.
// Ограничение jsdom: у `input type="url"` присваивание `value` (им пользуется `fireEvent.change`)
// обрезает пробелы по краям, и в состояние формы они не доходят. Случай «  https://a.b  » здесь
// проходит и без T090; запись обрезанного значения в поле видна только в браузере.

const T089_NOT_COMPLETED: readonly [string][] = [
  ['/user@evil.example'],
  ['///user@evil.example'],
  ['/\\user@evil.example'],
  ['/shop.example/p'],
  ['\\\\shop.example'],
  ['//\t/user@evil.example'],
  ['shop:8080/x'],
  // Правило `@` FR-046: у `https://@evil.example` имя пользователя пустое, проверка разбора его не ловит (R-26).
  ['@evil.example'],
  ['@shop.example/p'],
  // Обходы из ревью T091, S-2.
  ['shop.example\\@evil.example'],
  ['user%40evil.example'],
  ['shop.example＠evil.example'],
  ['shop.example⁄@evil.example'],
  ['\u200B/user@evil.example'],
  ['\u200B/shop.example/p'],
];

const T089_COMPLETED: readonly [string, string][] = [
  ['127.0.0.1:8080/x', 'https://127.0.0.1:8080/x'],
];

describe('WishForm F3 T089: обходы дополнения схемы и обрезка (FR-046, R-26)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(cases(T089_NOT_COMPLETED))(
    'T089, FR-046, Edge Cases: форма %s, %s — «%s» не дополняется, W-6 нет, при отправке — ошибка поля ссылки F2, W-2/W-4 нет',
    async (kind, trigger, value) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);
      if (trigger !== 'Enter') await submit();

      await expectFieldError('url', 'wishes.form.errors.urlInvalid');
      expect(await valueOf('url')).toBe(value);
      expect(onSubmit).not.toHaveBeenCalled();
      await flush();
      expect(calls).toHaveLength(0);
    },
  );

  it.each(cases(T089_COMPLETED))(
    'T089, FR-046, Edge Cases: форма %s, %s — адрес IP с портом «%s» дополняется до «%s» в поле, в W-6 и в onSubmit',
    async (kind, trigger, value, expected) => {
      const { calls, container, onSubmit } = renderKind(kind);
      await prepare(kind);

      await enterUrl(trigger, value, container);

      await waitFor(async () => {
        expect(await valueOf('url')).toBe(expected);
      });
      if (trigger === 'Enter') {
        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
        await flush();
        expect(calls).toHaveLength(0);
      } else {
        await waitForCalls(calls, 1);
        expect(calls[0]?.url).toBe(expected);
        await submit();
        await waitFor(() => {
          expect(onSubmit).toHaveBeenCalledTimes(1);
        });
      }
      expect(onSubmit.mock.calls[0]?.[0].url).toBe(expected);
    },
  );

  it.each(FORM_KINDS)(
    'T089, FR-046, Edge Cases: форма %s — «  https://a.b  » при уходе из поля: в поле «https://a.b», W-6 с «https://a.b»',
    async (kind) => {
      const { calls } = renderKind(kind);
      await prepare(kind);

      fireEvent.change(await findField('ru', 'url'), { target: { value: '  https://a.b  ' } });
      await blurUrl();

      await waitForCalls(calls, 1);
      expect(calls[0]?.url).toBe('https://a.b');
      await waitFor(async () => {
        expect(await valueOf('url')).toBe('https://a.b');
      });
    },
  );

  it.each(FORM_KINDS)(
    'T089, FR-046, Edge Cases: форма %s — «  /user@evil.example  » при уходе из поля: в поле «/user@evil.example», W-6 нет',
    async (kind) => {
      const { calls } = renderKind(kind);
      await prepare(kind);

      fireEvent.change(await findField('ru', 'url'), {
        target: { value: '  /user@evil.example  ' },
      });
      await blurUrl();

      await waitFor(async () => {
        expect(await valueOf('url')).toBe('/user@evil.example');
      });
      await flush();
      expect(calls).toHaveLength(0);
    },
  );
});

// T087 · FR-047, FR-048, R-27; US1 сценарии 9–11; contracts/api.md, «Страницы web».
// Интерфейс, зафиксированный тестом:
//   - поля формы в порядке DOM — `url`, `title`, `description`, `price`, `currency`, `store`;
//     область `role="status"` — после поля ссылки и до поля названия; `tabindex` > 0 нет
//     (порядок Tab = порядок DOM);
//   - фокус после отправки с ошибками — на первое поле с ошибкой в этом порядке (N-UX-02);
//   - список валют — пустой пункт, `EUR`, `USD`, затем `CURRENCY_CODES` без `EUR` и `USD`.
// Изменение F2: там `title`, `description`, `url`, … и валюты в порядке `CURRENCY_CODES`.

const FIELD_ORDER = ['url', 'title', 'description', 'price', 'currency', 'store'];
const CURRENCY_ORDER = [
  '',
  'EUR',
  'USD',
  ...CURRENCY_CODES.filter((code) => code !== 'EUR' && code !== 'USD'),
];

const INITIAL_USD = {
  title: 'Кружка',
  description: null,
  url: LINK_A,
  price: '15',
  currency: 'USD',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
} as const satisfies WishFormInitial;

function controlsOf(form: HTMLElement) {
  return Array.from(
    form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input, textarea, select',
    ),
  );
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('WishForm F3 T087: порядок полей и валют (FR-047, FR-048, R-27)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(FORM_KINDS)(
    'T087, FR-047, US1 сценарий 9: форма %s — поля в порядке DOM url, title, description, price, currency, store',
    async (kind) => {
      const { container } = renderKind(kind);
      await findField('ru', 'url');

      expect(controlsOf(formOf(container)).map((control) => control.name)).toEqual(FIELD_ORDER);
    },
  );

  it.each(FORM_KINDS)(
    'T087, FR-047, R-27: форма %s — область role="status" после поля ссылки и до поля названия',
    async (kind) => {
      const { container } = renderKind(kind);
      const url = await findField('ru', 'url');
      const title = await findField('ru', 'title');
      // Область пуста без разбора: ищется по роли в разметке, а не по тексту.
      const regions = formOf(container).querySelectorAll('[role="status"]');
      expect(regions).toHaveLength(1);
      const status = regions[0] as HTMLElement;

      expect(isBefore(url, status), 'role="status" не после поля ссылки').toBe(true);
      expect(isBefore(status, title), 'role="status" не до поля названия').toBe(true);
    },
  );

  it.each(FORM_KINDS)(
    'T087, FR-047, WCAG 2.4.3: форма %s — элементов с tabindex > 0 нет',
    async (kind) => {
      const { container } = renderKind(kind);
      await findField('ru', 'url');

      const positive = Array.from(container.querySelectorAll('[tabindex]')).filter(
        (element) => Number(element.getAttribute('tabindex')) > 0,
      );
      expect(positive).toHaveLength(0);
    },
  );

  it.each(FORM_KINDS)(
    'T087, FR-047, N-UX-02, US1 сценарий 10: форма %s — ссылка mailto:a@b.c и пустое название: фокус на поле ссылки, запроса нет',
    async (kind) => {
      const { calls, onSubmit } = renderKind(kind);
      await fill({ title: '', url: 'mailto:a@b.c' });
      await submit();

      await expectFieldError('url', 'wishes.form.errors.urlInvalid');
      await expectFieldError('title', 'wishes.form.errors.titleRequired');
      await waitFor(() => {
        expect(document.activeElement?.getAttribute('name')).toBe('url');
      });
      expect(onSubmit).not.toHaveBeenCalled();
      await flush();
      expect(calls).toHaveLength(0);
    },
  );

  it.each(FORM_KINDS)(
    'T087, FR-047, N-UX-02: форма %s — пустое название и цена без валюты: фокус на поле названия, запроса нет',
    async (kind) => {
      const { calls, onSubmit } = renderKind(kind);
      await fill({ title: '', price: '10', currency: '' });
      await submit();

      await expectFieldError('title', 'wishes.form.errors.titleRequired');
      await expectFieldError('currency', 'wishes.form.errors.currencyRequired');
      await waitFor(() => {
        expect(document.activeElement?.getAttribute('name')).toBe('title');
      });
      expect(onSubmit).not.toHaveBeenCalled();
      await flush();
      expect(calls).toHaveLength(0);
    },
  );

  // Заменяет тест F2 T019 «CURRENCY_CODES по порядку»: требование изменено (FR-048, R-27, C11).
  it('T087, FR-048, US1 сценарий 11: список валют — пустой пункт (выбран), EUR, USD, затем CURRENCY_CODES без EUR и USD; без повторов', async () => {
    renderForm();
    const select = await findCurrency('ru');
    const options = Array.from(select.options);
    const values = options.map((option) => option.value);

    expect(values).toEqual(CURRENCY_ORDER);
    expect(options).toHaveLength(CURRENCY_CODES.length + 1);
    expect(new Set(values).size).toBe(values.length);
    expect(options[0]?.textContent.trim()).toBe(text('ru', 'wishes.form.currencyNone'));
    expect(options[0]?.selected).toBe(true);
    expect(select.value).toBe('');
  });

  it('T087, FR-048: форма изменения с currency "USD" — список в порядке FR-048, выбран USD', async () => {
    renderEditForm(INITIAL_USD);
    const select = await findCurrency('ru');
    const options = Array.from(select.options);

    expect(options.map((option) => option.value)).toEqual(CURRENCY_ORDER);
    expect(select.value).toBe('USD');
    expect(options.filter((option) => option.selected).map((option) => option.value)).toEqual([
      'USD',
    ]);
  });
});

// F5 T061 · User Story 6, невидимые символы (specs/006-wishlist-access/spec.md FR-043…FR-045;
// contracts/api.md, «Невидимые символы»; research.md R-16; AC-18). Форма проверяет значения
// `wishInputSchema` до запроса и отправляет результат схемы: символы FR-043 удалены из названия
// и магазина, описание — без изменений (✅ Q-63).
describe('WishForm F5 T061: невидимые символы (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045, US6 сценарий 5: название только из символов FR-043 (%s) — wishes.form.errors.titleRequired под полем, запроса нет',
    async (_name, value) => {
      const { onSubmit, fetchMock } = renderForm();
      await fill({ title: value });
      await submit();

      await expectFieldError('title', 'wishes.form.errors.titleRequired');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('F5 T061 AC-18, FR-043, US6 сценарий 6: название «А{U+202E}Б{U+200B}В» уходит как «АБВ»; описание с символами FR-043 — без изменений', async () => {
    const description = `Белая\u202E\u200Bкружка\uFEFF300 мл`;
    const { onSubmit } = renderForm();
    await fill({ title: INVISIBLE_MIXED, description });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.title).toBe(INVISIBLE_MIXED_CLEAN);
    expect(input?.description).toBe(description);
    expect(fieldErrorText(await findField('ru', 'title'))).toBeUndefined();
  });

  it('F5 T061 FR-044: U+200D эмодзи, U+200C и U+00AD в названии сохраняются, U+200B рядом удаляется', async () => {
    const { onSubmit } = renderForm();
    await fill({ title: `\u200B${INVISIBLE_KEPT}\u2060` });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].title).toBe(INVISIBLE_KEPT);
  });

  it('F5 T061 FR-045: длина названия — после удаления: 200 символов и U+202E проходят и уходят 200 символами', async () => {
    const { onSubmit } = renderForm();
    await fill({ title: `${'а'.repeat(100)}\u202E${'а'.repeat(100)}` });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].title).toBe('а'.repeat(200));
    expect(fieldErrorText(await findField('ru', 'title'))).toBeUndefined();
  });

  it('F5 T061 AC-18, R-16: магазин с U+FEFF и U+200B внутри уходит без них', async () => {
    const { onSubmit } = renderEditForm();
    await findField('ru', 'url');

    fireEvent.change(await findStore(), { target: { value: ' Мага\uFEFFзин\u200B Б ' } });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].store).toBe('Магазин Б');
  });

  it('F5 T061 R-16: магазин только из символов FR-043 уходит как «значения нет»', async () => {
    const { onSubmit } = renderEditForm();
    await findField('ru', 'url');

    fireEvent.change(await findStore(), { target: { value: '\u200B\u2060' } });
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].store).toBeNull();
  });
});
