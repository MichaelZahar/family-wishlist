import { EVENT_TYPES, defaultYearly, type Event, type EventInput } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import {
  fieldErrorText,
  findAlert,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  localDay,
  text,
  type Language,
} from '../test/page';
import { renderWithProviders } from '../test/render';
import { EventForm } from './EventForm';

// F4 T062 · FR-031, FR-032, FR-049; contracts/api.md, «Страницы web» (`EventForm`, поля
// `EventFields`), «Ошибки полей формы», «Коды ошибок конверта»; research.md R-18.
// Контракт компонента, зафиксированный тестом: `EventForm({ initial?: Event, onSubmit })`,
// `onSubmit(input: EventInput): Promise<unknown>`; отказ с `ApiError` и `fields` — ошибки под
// полями, без `fields` — сообщение над формой. Поля по подписям: `events.form.type` (`<select>`,
// варианты `events.types.*`), `events.form.title`, `events.form.date` (`<input type="date">`),
// `events.form.yearly` (флажок); кнопка `events.form.save`. Данные вымышленные (C14).

type SubmitMock = Mock<(input: EventInput) => Promise<unknown>>;
type EventType = (typeof EVENT_TYPES)[number];

const FUTURE = '2099-03-01';

function renderForm(onSubmit: SubmitMock = vi.fn(() => Promise.resolve()), initial?: Event) {
  const result = renderWithProviders(<EventForm onSubmit={onSubmit} initial={initial} />);
  return { ...result, onSubmit };
}

async function findType(language: Language = 'ru'): Promise<HTMLSelectElement> {
  const element = await screen.findByLabelText(text(language, 'events.form.type'));
  expect(element).toBeInstanceOf(HTMLSelectElement);
  return element as HTMLSelectElement;
}

async function findTitle(language: Language = 'ru'): Promise<HTMLInputElement> {
  const element = await screen.findByLabelText(text(language, 'events.form.title'));
  expect(element).toBeInstanceOf(HTMLInputElement);
  return element as HTMLInputElement;
}

async function findDate(language: Language = 'ru'): Promise<HTMLInputElement> {
  const element = await screen.findByLabelText(text(language, 'events.form.date'));
  expect(element).toBeInstanceOf(HTMLInputElement);
  return element as HTMLInputElement;
}

async function findYearly(language: Language = 'ru'): Promise<HTMLInputElement> {
  const element = await screen.findByLabelText(text(language, 'events.form.yearly'));
  expect(element).toBeInstanceOf(HTMLInputElement);
  expect((element as HTMLInputElement).type).toBe('checkbox');
  return element as HTMLInputElement;
}

// Выбор типа по видимой подписи варианта, а не по значению.
async function chooseType(type: EventType) {
  const select = await findType();
  const option = within(select).getByRole('option', { name: text('ru', `events.types.${type}`) });
  fireEvent.change(select, { target: { value: (option as HTMLOptionElement).value } });
}

async function fill({ type, title, date }: { type?: EventType; title?: string; date?: string }) {
  if (type) await chooseType(type);
  if (title !== undefined) fireEvent.change(await findTitle(), { target: { value: title } });
  if (date !== undefined) fireEvent.change(await findDate(), { target: { value: date } });
}

async function setYearly(checked: boolean) {
  const yearly = await findYearly();
  if (yearly.checked !== checked) fireEvent.click(yearly);
  expect(yearly.checked).toBe(checked);
}

async function submit(language: Language = 'ru') {
  fireEvent.click(await screen.findByRole('button', { name: text(language, 'events.form.save') }));
}

async function expectFieldError(input: HTMLElement, key: string) {
  await waitFor(() => {
    expect(fieldErrorText(input)).toBe(text('ru', key));
  });
}

function rejectWith(path: string, code: string): SubmitMock {
  return vi.fn(() => Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path, code }])));
}

describe('EventForm', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  describe('поля (FR-031, N-UX-02)', () => {
    it.each(['ru', 'en'] as const)(
      'F4 T062: поля тип, название, дата (type="date"), «ежегодное» с подписями и кнопка events.form.save (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderForm();

        const type = await findType(language);
        const options = within(type)
          .getAllByRole('option')
          .map((option) => option.textContent.trim());
        expect(options).toEqual(EVENT_TYPES.map((item) => text(language, `events.types.${item}`)));
        expect((await findTitle(language)).type).toBe('text');
        expect((await findDate(language)).type).toBe('date');
        await findYearly(language);
        await screen.findByRole('button', { name: text(language, 'events.form.save') });
      },
    );

    it('F4 T062 N-UX-04: подписи типов различаются между ru и en', () => {
      for (const type of EVENT_TYPES) {
        expect(text('ru', `events.types.${type}`)).not.toBe(text('en', `events.types.${type}`));
      }
    });

    it('F4 T062: initial заполняет поля значениями события', async () => {
      renderForm(undefined, {
        id: '00000000-0000-4000-8000-000000000901',
        type: 'custom',
        title: 'Выпускной',
        date: FUTURE,
        yearly: true,
        createdAt: '2026-12-05T10:00:00.000Z',
      });

      const type = await findType();
      expect(type.selectedOptions[0]?.textContent.trim()).toBe(text('ru', 'events.types.custom'));
      expect((await findTitle()).value).toBe('Выпускной');
      expect((await findDate()).value).toBe(FUTURE);
      // Признак события, а не значение по умолчанию типа.
      expect((await findYearly()).checked).toBe(true);
    });
  });

  describe('«ежегодное» по умолчанию (FR-049, defaultYearly)', () => {
    it('F4 T062 FR-049: пустая форма — признак равен defaultYearly выбранного типа', async () => {
      renderForm();

      const type = await findType();
      const selected = EVENT_TYPES.find(
        (item) =>
          text('ru', `events.types.${item}`) === type.selectedOptions[0]?.textContent.trim(),
      );
      expect(selected).toBeDefined();
      expect((await findYearly()).checked).toBe(defaultYearly(selected as EventType));
    });

    it('F4 T062 FR-049: смена типа меняет признак — «День рождения» и «Годовщина» включено, «Другое» выключено', async () => {
      renderForm();
      const yearly = await findYearly();

      await chooseType('custom');
      expect(yearly.checked).toBe(false);
      await chooseType('birthday');
      expect(yearly.checked).toBe(true);
      await chooseType('custom');
      expect(yearly.checked).toBe(false);
      await chooseType('anniversary');
      expect(yearly.checked).toBe(true);
    });

    it('F4 T062 FR-049: после ручного изменения признака смена типа его не меняет', async () => {
      renderForm();
      const yearly = await findYearly();
      await chooseType('birthday');
      expect(yearly.checked).toBe(true);

      fireEvent.click(yearly);
      expect(yearly.checked).toBe(false);
      await chooseType('anniversary');
      expect(yearly.checked).toBe(false);
      await chooseType('custom');
      fireEvent.click(yearly);
      expect(yearly.checked).toBe(true);
      await chooseType('birthday');
      await chooseType('custom');
      expect(yearly.checked).toBe(true);
    });
  });

  describe('отправка', () => {
    it('F4 T062 FR-031: отправляет EventInput — тип, обрезанное название, дату и признак', async () => {
      const { onSubmit } = renderForm();
      await fill({ type: 'anniversary', title: '  Годовщина свадьбы  ', date: FUTURE });
      await setYearly(false);
      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      expect(onSubmit.mock.calls[0]?.[0]).toEqual({
        type: 'anniversary',
        title: 'Годовщина свадьбы',
        date: FUTURE,
        yearly: false,
      });
    });

    it('F4 T062 FR-031: название из пробелов — events.form.errors.titleRequired под полем, onSubmit не вызван', async () => {
      const { onSubmit } = renderForm();
      await fill({ type: 'custom', title: '   ', date: FUTURE });
      await submit();

      await expectFieldError(await findTitle(), 'events.form.errors.titleRequired');
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('F4 T062 FR-032: разовое с датой вчера по локальному календарю — events.form.errors.datePast под датой, onSubmit не вызван', async () => {
      const { onSubmit, fetchMock } = renderForm();
      await fill({ type: 'custom', title: 'Вчера', date: localDay(-1) });
      await setYearly(false);
      await submit();

      await expectFieldError(await findDate(), 'events.form.errors.datePast');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('F4 T062 FR-032: разовое с сегодняшней датой и ежегодное с датой вчера отправляются', async () => {
      const { onSubmit } = renderForm();
      await fill({ type: 'custom', title: 'Сегодня', date: localDay(0) });
      await setYearly(false);
      await submit();
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      expect(fieldErrorText(await findDate())).toBeUndefined();

      await fill({ date: localDay(-1) });
      await setYearly(true);
      await submit();
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(2);
      });
      expect(onSubmit.mock.calls[1]?.[0]).toMatchObject({ date: localDay(-1), yearly: true });
    });
  });

  // Таблица «Ошибки полей формы» контракта, строки событий.
  describe('ошибки сервера («Ошибки полей формы»)', () => {
    it.each([
      ['title', 'too_small', 'events.form.errors.titleRequired'],
      ['title', 'too_big', 'errors.validation.too_big'],
      ['title', 'invalid_format', 'errors.validation.invalid_format'],
      ['date', 'custom', 'events.form.errors.datePast'],
      ['date', 'invalid_format', 'events.form.errors.dateInvalid'],
      ['date', 'too_small', 'events.form.errors.dateInvalid'],
      ['date', 'too_big', 'events.form.errors.dateInvalid'],
      // «Прочее» — fieldErrorKey(code) F1.
      ['type', 'invalid_value', 'errors.validation.generic'],
      ['yearly', 'invalid_type', 'errors.validation.generic'],
    ])('F4 T062: { path: %s, code: %s } → %s под полем', async (path, code, key) => {
      const onSubmit = rejectWith(path, code);
      renderForm(onSubmit);
      await fill({ type: 'birthday', title: 'День рождения', date: FUTURE });
      await submit();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      const field = {
        title: findTitle,
        date: findDate,
        type: findType,
        yearly: findYearly,
      }[path];
      await expectFieldError(await field!(), key);
    });

    it.each(['ru', 'en'] as const)(
      'F4 T062 FR-029, D-17: 409 EVENT_LIMIT_REACHED → errors.eventLimitReached над формой (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const onSubmit: SubmitMock = vi.fn(() =>
          Promise.reject(new ApiError('EVENT_LIMIT_REACHED', 409)),
        );
        renderForm(onSubmit);
        fireEvent.change(await findTitle(language), { target: { value: 'Пятьдесят первое' } });
        fireEvent.change(await findDate(language), { target: { value: FUTURE } });
        await submit(language);

        await findAlert(text(language, 'errors.eventLimitReached'));
        expect(fieldErrorText(await findTitle(language))).toBeUndefined();
      },
    );
  });
});

// F5 T061 · User Story 6, невидимые символы (specs/006-wishlist-access/spec.md FR-043…FR-045;
// contracts/api.md, «Невидимые символы»; research.md R-16; AC-18): название события —
// `eventTitleSchema` (= `wishTitleSchema`); форма отправляет результат `eventInputSchema`.
describe('EventForm F5 T061: невидимые символы (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: название события только из символов FR-043 (%s) — events.form.errors.titleRequired под полем, запроса нет',
    async (_name, value) => {
      const { onSubmit, fetchMock } = renderForm();
      await fill({ type: 'custom', title: value, date: FUTURE });
      await submit();

      await expectFieldError(await findTitle(), 'events.form.errors.titleRequired');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('F5 T061 AC-18, FR-043, US6 сценарий 3: название события «А{U+202E}Б{U+200B}В» уходит как «АБВ»', async () => {
    const { onSubmit } = renderForm();
    await fill({ type: 'custom', title: INVISIBLE_MIXED, date: FUTURE });
    await setYearly(false);
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: 'custom',
      title: INVISIBLE_MIXED_CLEAN,
      date: FUTURE,
      yearly: false,
    });
    expect(fieldErrorText(await findTitle())).toBeUndefined();
  });
});
