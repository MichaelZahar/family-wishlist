import type * as Shared from '@family-wishlist/shared';
import type { EventInput } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import i18n from '../i18n';
import { findAlert, text } from '../test/page';
import { renderWithProviders } from '../test/render';
import { EventForm } from './EventForm';

// F4, находка финального ревью R-8 (specs/003-wishlists/tasks.md T083): если `eventInputSchema`
// отклоняет ввод, а путь ошибки не входит в поля формы (`EVENT_FIELDS`), форма не должна молча
// ничего не делать. Ожидание — запасной текст `errors.validation.generic` в `role="alert"`, как в
// `WishlistForm`; запроса нет. Такой путь схема контракта сейчас не выдаёт: он вызывается
// подменой `eventInputSchema.safeParse` в `@family-wishlist/shared` (частичный мок на файл; без
// флага — настоящая схема). Данные вымышленные (C14).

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

type SubmitMock = Mock<(input: EventInput) => Promise<unknown>>;

async function fillValidAndSubmit() {
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.title')), {
    target: { value: 'День рождения' },
  });
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.date')), {
    target: { value: '2099-06-15' },
  });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'events.form.save') }));
}

describe('EventForm: ошибка схемы вне полей формы (R-8 ревью)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    schema.rejectOutsideFields = false;
  });

  it('F4 R-8 контроль: с настоящей схемой тот же ввод отправляется', async () => {
    const onSubmit: SubmitMock = vi.fn(() => Promise.resolve());
    renderWithProviders(<EventForm onSubmit={onSubmit} />);

    await fillValidAndSubmit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it('F4 R-8, FR-031: схема отклонила ввод с путём вне полей — errors.validation.generic в role="alert", onSubmit не вызван', async () => {
    schema.rejectOutsideFields = true;
    const onSubmit: SubmitMock = vi.fn(() => Promise.resolve());
    const { fetchMock } = renderWithProviders(<EventForm onSubmit={onSubmit} />);

    await fillValidAndSubmit();

    await findAlert(text('ru', 'errors.validation.generic'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
