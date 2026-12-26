import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import { expectNotInAttributes } from '../test/guest-reservations';
import {
  fieldErrorText,
  findAlert,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  text,
  type Language,
} from '../test/page';
import { settle } from '../test/reminders';
import { renderWithProviders } from '../test/render';
import { GuestReservationForm } from './GuestReservationForm';

// F6 T051 · «Забронировать» и форма гостя (specs/010-reservations/spec.md US3.4, US3.8, FR-022,
// FR-025, FR-052; contracts/api.md, «Страницы web», «Ошибки валидации»; research.md, R-12, R-14;
// N-UX-02). Данные вымышленные (C14).
//
// Интерфейс (реализует T059): `<GuestReservationForm wish={{ id, title }} onSubmit />`.
//   Закрыта — одна кнопка `reservations.reserve` с именем `reservations.reserveLabel`; открыта —
//   `<form>` вместо неё: поле, `nameNotice`, отправка с тем же именем, `reservations.guest.close`.
//   `onSubmit(guestName): Promise<void>` — имя после `guestNameSchema`. Выполнен — форма
//   закрывается; отклонён — форма остаётся с введённым именем: ошибка поля `guestName` — у поля,
//   прочая — `role="alert"`. `409` и `404` обрабатывает строка желания и выполняет обещание: их
//   сообщение переживает форму.

const LANGUAGES = ['ru', 'en'] as const;
const WISH = { id: '00000000-0000-4000-8000-000000000f21', title: 'Чайник' };
const OTHER_WISH = { id: '00000000-0000-4000-8000-000000000f22', title: 'Плед' };
const GUEST_NAME = 'Гость-образец';

type Submit = (guestName: string) => Promise<void>;

function deferred() {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function renderForm(submit: Submit = () => Promise.resolve()) {
  const onSubmit = vi.fn<Submit>(submit);
  renderWithProviders(<GuestReservationForm wish={WISH} onSubmit={onSubmit} />);
  return onSubmit;
}

function reserveLabel(language: Language = 'ru', wish = WISH): string {
  return text(language, 'reservations.reserveLabel').replace('{{title}}', wish.title);
}

function openForm(language: Language = 'ru', wish = WISH): HTMLFormElement {
  const button = screen.getByRole('button', { name: reserveLabel(language, wish) });
  button.focus();
  fireEvent.click(button);
  const form = screen.getByRole<HTMLInputElement>('textbox').closest('form');
  if (!form) throw new Error('Поле имени не в <form>');
  return form;
}

function nameInput(language: Language = 'ru'): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(text(language, 'reservations.guest.name'));
}

function submitButton(form: HTMLFormElement): HTMLButtonElement {
  const buttons = form.querySelectorAll<HTMLButtonElement>('button[type="submit"]');
  expect(buttons).toHaveLength(1);
  return buttons[0] as HTMLButtonElement;
}

function submitName(form: HTMLFormElement, name: string): void {
  fireEvent.change(within(form).getByRole('textbox'), { target: { value: name } });
  const button = submitButton(form);
  button.focus();
  fireEvent.click(button);
}

describe('F6 T051 GuestReservationForm', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F6 T051 US3.4, FR-052: до нажатия — одна кнопка «Забронировать: {название}», поля нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForm();

      const buttons = screen.getAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]?.getAttribute('aria-label')).toBe(reserveLabel(language));
      expect(buttons[0]?.textContent).toBe(text(language, 'reservations.reserve'));
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByText(text(language, 'reservations.guest.nameNotice'))).toBeNull();
    },
  );

  it.each(LANGUAGES)(
    'F6 T051 US3.4, FR-025, FR-052: нажатие открывает форму — label и nameNotice видны до отправки, фокус в поле, запроса нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const onSubmit = renderForm();

      const form = openForm(language);

      const input = nameInput(language);
      expect(form.contains(input)).toBe(true);
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      expect(within(form).getByText(text(language, 'reservations.guest.nameNotice'))).toBeDefined();
      expect(input.getAttribute('aria-invalid')).toBeNull();
      expect(
        screen
          .getAllByRole('button')
          .map((button) => [
            button.getAttribute('aria-label') ?? button.textContent,
            button.textContent,
          ]),
      ).toEqual([
        [reserveLabel(language), text(language, 'reservations.reserve')],
        [text(language, 'reservations.guest.close'), text(language, 'reservations.guest.close')],
      ]);
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it('F6 T051 N-UX-02: «Закрыть» — формы нет, запроса нет, фокус на «Забронировать»; повторно открытая форма пуста', () => {
    const onSubmit = renderForm();
    const form = openForm();
    fireEvent.change(nameInput(), { target: { value: GUEST_NAME } });
    const close = within(form).getByRole('button', {
      name: text('ru', 'reservations.guest.close'),
    });
    close.focus();
    fireEvent.click(close);

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: reserveLabel() }));
    expect(onSubmit).not.toHaveBeenCalled();
    openForm();
    expect(nameInput().value).toBe('');
  });

  it('F6 T051 FR-022: имя отправляется после очистки и обрезки — FR-043 F5, пробелы по краям', async () => {
    const onSubmit = renderForm();

    submitName(openForm(), `  ${INVISIBLE_MIXED}  `);

    await waitFor(() => {
      expect(onSubmit.mock.calls).toEqual([[INVISIBLE_MIXED_CLEAN]]);
    });
  });

  it.each<[string, string, string]>([
    ['пустое', '', 'too_small'],
    ['из пробелов', '   ', 'too_small'],
    ...INVISIBLE_ONLY.map(([title, value]): [string, string, string] => [
      title,
      value,
      'too_small',
    ]),
    ['51 символ', 'я'.repeat(51), 'too_big'],
    ['управляющий символ', 'Оля\u0007', 'invalid_format'],
  ])(
    'F6 T051 US3.8, FR-022, N-UX-02: имя %s — ошибка связана с полем, фокус в поле, запроса нет',
    async (_title, name, code) => {
      const onSubmit = renderForm();

      submitName(openForm(), name);

      await waitFor(() => {
        expect(fieldErrorText(nameInput())).toBe(text('ru', `errors.validation.${code}`));
      });
      expect(document.activeElement).toBe(nameInput());
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it('F6 T051 US3.8: 50 символов — принято; исправленное после ошибки имя отправляется, ошибки нет', async () => {
    const pending = deferred();
    const onSubmit = renderForm(() => pending.promise);
    const form = openForm();
    submitName(form, '');
    await waitFor(() => {
      expect(fieldErrorText(nameInput())).toBeDefined();
    });

    submitName(form, 'я'.repeat(50));

    await waitFor(() => {
      expect(onSubmit.mock.calls).toEqual([['я'.repeat(50)]]);
    });
    expect(nameInput().getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('F6 T051 US3.8, N-UX-02: ответ 400 с полем guestName — ошибка у поля, имя остаётся', async () => {
    renderForm(() =>
      Promise.reject(
        new ApiError('VALIDATION_ERROR', 400, [{ path: 'guestName', code: 'too_big' }]),
      ),
    );

    submitName(openForm(), GUEST_NAME);

    await waitFor(() => {
      expect(fieldErrorText(nameInput())).toBe(text('ru', 'errors.validation.too_big'));
    });
    expect(document.activeElement).toBe(nameInput());
    expect(nameInput().value).toBe(GUEST_NAME);
  });

  it.each<[string, () => ApiError, string]>([
    ['429', () => new ApiError('RATE_LIMITED', 429), 'errors.rateLimited'],
    ['500', () => new ApiError('INTERNAL_ERROR', 500), 'errors.generic'],
    ['сбой сети', () => new ApiError('UNKNOWN', 0), 'errors.generic'],
  ])(
    'F6 T051 N-UX-02: %s — сообщение, форма и имя остаются, фокус в форме; повтор проходит',
    async (_title, error, key) => {
      const answers = [() => Promise.reject(error()), () => Promise.resolve()];
      const onSubmit = renderForm(() => answers.shift()?.() ?? Promise.resolve());
      const form = openForm();

      submitName(form, GUEST_NAME);

      const alert = await findAlert(text('ru', key));
      expect(form.contains(alert)).toBe(true);
      expect(nameInput().value).toBe(GUEST_NAME);
      expect(fieldErrorText(nameInput())).toBeUndefined();
      expect(form.contains(document.activeElement)).toBe(true);

      fireEvent.click(submitButton(form));
      await waitFor(() => {
        expect(screen.queryByRole('textbox')).toBeNull();
      });
      expect(onSubmit.mock.calls).toEqual([[GUEST_NAME], [GUEST_NAME]]);
    },
  );

  it('F6 T051 tasks.md: двойная отправка — кнопкой и Enter — один запрос', async () => {
    const pending = deferred();
    const onSubmit = renderForm(() => pending.promise);
    const form = openForm();

    submitName(form, GUEST_NAME);
    fireEvent.click(submitButton(form));
    fireEvent.submit(form);
    await settle();
    fireEvent.submit(form);
    await settle();

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('F6 T051 FR-052: обещание выполнено — форма закрыта, фокус на «Забронировать»', async () => {
    renderForm();

    submitName(openForm(), GUEST_NAME);

    await waitFor(() => {
      expect(screen.queryByRole('textbox')).toBeNull();
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: reserveLabel() }));
  });

  it('F6 T051 «Итог действия и фокус»: фокус, уведённый за время запроса, не перехватывается', async () => {
    const pending = deferred();
    renderWithProviders(
      <>
        <GuestReservationForm wish={WISH} onSubmit={() => pending.promise} />
        <button type="button">другой элемент</button>
      </>,
    );
    submitName(openForm(), GUEST_NAME);
    const other = screen.getByRole('button', { name: 'другой элемент' });
    other.focus();

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await settle();

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('F6 T051 R-14, FR-031: имени гостя нет в атрибутах — при вводе, отправке и после ошибки', async () => {
    const pending = deferred();
    renderForm(() => pending.promise);
    const form = openForm();

    fireEvent.change(nameInput(), { target: { value: GUEST_NAME } });
    await settle();
    expect(nameInput().value).toBe(GUEST_NAME);
    expectNotInAttributes(GUEST_NAME);

    submitName(form, GUEST_NAME);
    await settle();
    expectNotInAttributes(GUEST_NAME);

    await act(async () => {
      pending.reject(new ApiError('INTERNAL_ERROR', 500));
      await pending.promise.catch(() => undefined);
    });
    await findAlert(text('ru', 'errors.generic'));
    expectNotInAttributes(GUEST_NAME);
  });

  it('F6 T051 N-UX-02: две открытые формы — у каждой своё поле и своя ошибка', async () => {
    renderWithProviders(
      <>
        <div data-testid="first">
          <GuestReservationForm wish={WISH} onSubmit={() => Promise.resolve()} />
        </div>
        <div data-testid="second">
          <GuestReservationForm wish={OTHER_WISH} onSubmit={() => Promise.resolve()} />
        </div>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: reserveLabel('ru', WISH) }));
    fireEvent.click(screen.getByRole('button', { name: reserveLabel('ru', OTHER_WISH) }));
    const label = text('ru', 'reservations.guest.name');
    const first = within(screen.getByTestId('first')).getByLabelText(label);
    const second = within(screen.getByTestId('second')).getByLabelText(label);
    expect(first).not.toBe(second);

    fireEvent.submit(second.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(fieldErrorText(second)).toBe(text('ru', 'errors.validation.too_small'));
    });
    expect(fieldErrorText(first)).toBeUndefined();
  });
});

// F9 T030 · предупреждение в форме гостя (specs/011-gift-history/spec.md US2.8, FR-021;
// research.md, R-14). Реализует T032.
describe('F9 T030 GuestReservationForm: history.ownerNotice', () => {
  it.each(LANGUAGES)(
    'F9 T030 US2.8, FR-021, FR-047: форма открыта — history.ownerNotice в ней один раз, до отправки; nameNotice на месте (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const onSubmit = renderForm();

      const form = openForm(language);

      const notices = within(form).getAllByText(text(language, 'history.ownerNotice'));
      expect(notices).toHaveLength(1);
      expect(notices[0]?.closest('a, button, [role="alert"]')).toBeNull();
      expect(within(form).getByText(text(language, 'reservations.guest.nameNotice'))).toBeDefined();
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );
});
