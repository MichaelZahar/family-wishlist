import type * as Shared from '@family-wishlist/shared';
import type { WishlistInput } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import i18n from '../i18n';
import { fieldErrorText, text } from '../test/page';
import { jsonResponse, renderWithProviders } from '../test/render';
import { WishlistForm } from './WishlistForm';

// F4, находка финального ревью R-8 (specs/003-wishlists/tasks.md T083), форма вишлиста: при
// «Новом событии» схема события (`eventInputSchema`) отклоняет ввод, а путь ошибки не входит в
// поля события. Форма не должна молча отправлять вишлист: запроса нет, под полем названия —
// запасной текст `errors.validation.generic`. Такой путь схема контракта сейчас не выдаёт: он
// вызывается подменой `eventInputSchema.safeParse` в `@family-wishlist/shared` (частичный мок на
// файл; без флага — настоящая схема; `wishlistInputSchema` остаётся настоящей). Данные
// вымышленные (C14).

const schema = vi.hoisted(() => ({ rejectOutsideFields: false }));

vi.mock('@family-wishlist/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  const real = actual.eventInputSchema;

  return {
    ...actual,
    eventInputSchema: Object.assign(Object.create(real) as typeof real, {
      safeParse: (value: unknown) =>
        schema.rejectOutsideFields
          ? {
              success: false,
              error: { issues: [{ path: ['unexpected'], code: 'custom', message: 'unexpected' }] },
            }
          : real.safeParse(value),
    }),
  };
});

type SubmitMock = Mock<(input: WishlistInput) => Promise<unknown>>;

function renderForm(onSubmit: SubmitMock) {
  return renderWithProviders(<WishlistForm onSubmit={onSubmit} />, {
    handlers: { 'GET /api/events': () => jsonResponse(200, { events: [] }) },
  });
}

async function fillNewEventAndSubmit() {
  const select = await screen.findByLabelText(text('ru', 'wishlists.form.event'));
  const option = within(select).getByRole('option', {
    name: text('ru', 'wishlists.form.newEvent'),
  });
  fireEvent.change(select, { target: { value: (option as HTMLOptionElement).value } });
  fireEvent.change(await screen.findByLabelText(text('ru', 'wishlists.form.title')), {
    target: { value: 'На выпускной' },
  });
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.title')), {
    target: { value: 'Выпускной' },
  });
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.date')), {
    target: { value: '2099-06-25' },
  });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'wishlists.form.save') }));
}

describe('WishlistForm: ошибка схемы события вне его полей (R-8 ревью)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    schema.rejectOutsideFields = false;
  });

  it('F4 R-8 контроль: с настоящей схемой вишлист с newEvent отправляется', async () => {
    const onSubmit: SubmitMock = vi.fn(() => Promise.resolve());
    renderForm(onSubmit);

    await fillNewEventAndSubmit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].newEvent).toMatchObject({ title: 'Выпускной' });
  });

  it('F4 R-8, FR-030: схема события отклонила ввод с путём вне полей — onSubmit не вызван, errors.validation.generic под названием', async () => {
    schema.rejectOutsideFields = true;
    const onSubmit: SubmitMock = vi.fn(() => Promise.resolve());
    renderForm(onSubmit);

    await fillNewEventAndSubmit();

    const title = await screen.findByLabelText(text('ru', 'wishlists.form.title'));
    await waitFor(() => {
      expect(fieldErrorText(title)).toBe(text('ru', 'errors.validation.generic'));
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
