import type { WishlistInput } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import { fieldErrorText, findAlert, text, type Language } from '../test/page';
import { jsonResponse, renderWithProviders } from '../test/render';
import { WishlistForm } from './WishlistForm';

// F4 T028 · FR-005, FR-006; contracts/api.md, «Страницы web», «Ошибки полей формы», «Коды ошибок
// конверта». Поля события — US5 (T065).
// Контракт компонента, зафиксированный тестом: `onSubmit(input: WishlistInput): Promise<unknown>`;
// отказ с `ApiError` и `fields` — ошибки под полями, без `fields` — сообщение над формой.
// Данные вымышленные (C14).

type SubmitMock = Mock<(input: WishlistInput) => Promise<unknown>>;

function renderForm(onSubmit: SubmitMock = vi.fn(() => Promise.resolve())) {
  const result = renderWithProviders(<WishlistForm onSubmit={onSubmit} />, {
    // Выбор события (US5) читает EV-1: заглушка, чтобы тест US1 не зависел от него.
    handlers: { 'GET /api/events': () => jsonResponse(200, { events: [] }) },
  });
  return { ...result, onSubmit };
}

async function findTitle(language: Language = 'ru'): Promise<HTMLInputElement> {
  const input = await screen.findByLabelText(text(language, 'wishlists.form.title'));
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

async function fillTitle(value: string) {
  fireEvent.change(await findTitle(), { target: { value } });
}

async function submit(language: Language = 'ru') {
  fireEvent.click(
    await screen.findByRole('button', { name: text(language, 'wishlists.form.save') }),
  );
}

async function expectTitleError(key: string) {
  const input = await findTitle();
  await waitFor(() => {
    expect(fieldErrorText(input)).toBe(text('ru', key));
  });
}

function writeCalls(fetchMock: ReturnType<typeof renderForm>['fetchMock']) {
  return fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET');
}

describe('WishlistForm', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T028 FR-005, N-UX-02: поле «Название» с подписью wishlists.form.title и кнопка wishlists.form.save (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForm();

      await findTitle(language);
      await screen.findByRole('button', { name: text(language, 'wishlists.form.save') });
    },
  );

  it('F4 T028 FR-005: пробелы по краям названия обрезаются до запроса', async () => {
    const { onSubmit } = renderForm();
    await fillTitle('  На день рождения  ');
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].title).toBe('На день рождения');
    expect(fieldErrorText(await findTitle())).toBeUndefined();
  });

  it.each([
    ['название из пробелов', '   ', 'wishlists.form.errors.titleRequired'],
    ['название пустое', '', 'wishlists.form.errors.titleRequired'],
    ['название 201 символ', 'а'.repeat(201), 'errors.validation.too_big'],
    ['управляющий символ', 'A\u0007', 'errors.validation.invalid_format'],
  ])(
    'F4 T028 FR-006, AC-15: %s — ошибка wishlistInputSchema под полем, запроса нет',
    async (_name, value, key) => {
      const { onSubmit, fetchMock } = renderForm();
      await fillTitle(value);
      await submit();

      await expectTitleError(key);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(writeCalls(fetchMock)).toEqual([]);
    },
  );

  // Таблица «Ошибки полей формы» контракта, строки поля `title`.
  it.each([
    ['too_small', 'wishlists.form.errors.titleRequired'],
    ['too_big', 'errors.validation.too_big'],
    ['invalid_format', 'errors.validation.invalid_format'],
    // «Прочее» — fieldErrorKey(code) F1.
    ['invalid_type', 'errors.validation.generic'],
  ])(
    'F4 T028 «Ошибки полей формы»: ошибка сервера { path: title, code: %s } → %s под полем',
    async (code, key) => {
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path: 'title', code }])),
      );
      renderForm(onSubmit);
      await fillTitle('На день рождения');
      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await expectTitleError(key);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F4 T028 FR-004, AC-16: 409 WISHLIST_LIMIT_REACHED → errors.wishlistLimitReached над формой (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('WISHLIST_LIMIT_REACHED', 409)),
      );
      renderForm(onSubmit);
      fireEvent.change(await findTitle(language), { target: { value: 'Пятьдесят первый' } });
      await submit(language);

      await findAlert(text(language, 'errors.wishlistLimitReached'));
      expect(fieldErrorText(await findTitle(language))).toBeUndefined();
    },
  );
});
