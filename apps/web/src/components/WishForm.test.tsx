import { CURRENCY_CODES, type WishInput } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import { fieldErrorText, text, type Language } from '../test/page';
import { renderWithProviders } from '../test/render';
import { WishForm } from './WishForm';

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

  it('T019, FR-011, ✅ Q-24: список валют — CURRENCY_CODES по порядку, первый пункт пустой и выбран', async () => {
    renderForm();
    const select = await findCurrency('ru');
    const options = Array.from(select.options);

    expect(options).toHaveLength(CURRENCY_CODES.length + 1);
    expect(options[0]?.value).toBe('');
    expect(options[0]?.textContent.trim()).toBe(text('ru', 'wishes.form.currencyNone'));
    expect(options[0]?.selected).toBe(true);
    expect(select.value).toBe('');
    expect(options.slice(1).map((option) => option.value)).toEqual([...CURRENCY_CODES]);
  });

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
    [
      'ссылка без схемы',
      { title: 'A', url: 'example.test/a' },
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
