import type { Event, WishlistInput } from '@family-wishlist/shared';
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
  requestsTo,
  text,
  type Language,
} from '../test/page';
import { jsonResponse, renderWithProviders } from '../test/render';
import { WishlistForm, type WishlistFormInitial } from './WishlistForm';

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

// --- F4 T065 · User Story 5, событие в форме вишлиста (FR-003, FR-030, FR-048; R-10;
// contracts/api.md, «Страницы web»: «Форма вишлиста (`WishlistForm`)», «Ошибки полей формы»).
// Контракт, зафиксированный тестом: `<select>` с подписью `wishlists.form.event`; первый вариант —
// `wishlists.form.noEvent`, далее события EV-1 (текст варианта содержит название события);
// «Новое событие» (`wishlists.form.newEvent`) — вариант этого списка или кнопка; раскрывает поля
// `EventFields` с подписями `events.form.*`. Даты — по локальному календарю (FR-048). ---

const EVENT_IDS = {
  future: '00000000-0000-4000-8000-000000000611',
  todayOneTime: '00000000-0000-4000-8000-000000000612',
  pastOneTime: '00000000-0000-4000-8000-000000000613',
  pastYearly: '00000000-0000-4000-8000-000000000614',
} as const;

function makeEvent(id: string, title: string, date: string, yearly: boolean): Event {
  return {
    id,
    type: yearly ? 'birthday' : 'custom',
    title,
    date,
    yearly,
    createdAt: '2026-12-05T10:00:00.000Z',
  };
}

// Даты считаются при вызове: тесты не зависят от дня запуска.
function sampleEvents() {
  return {
    future: makeEvent(EVENT_IDS.future, 'Новый год', '2099-12-31', false),
    todayOneTime: makeEvent(EVENT_IDS.todayOneTime, 'Сегодняшний праздник', localDay(0), false),
    pastOneTime: makeEvent(EVENT_IDS.pastOneTime, 'Прошедший концерт', localDay(-1), false),
    pastYearly: makeEvent(EVENT_IDS.pastYearly, 'День рождения мамы', localDay(-1), true),
  };
}

function renderWithEvents(
  events: Event[],
  onSubmit: SubmitMock = vi.fn(() => Promise.resolve()),
  initial?: WishlistFormInitial,
) {
  const result = renderWithProviders(<WishlistForm onSubmit={onSubmit} initial={initial} />, {
    handlers: { 'GET /api/events': () => jsonResponse(200, { events }) },
  });
  return { ...result, onSubmit };
}

async function findEventSelect(language: Language = 'ru'): Promise<HTMLSelectElement> {
  const element = await screen.findByLabelText(text(language, 'wishlists.form.event'));
  expect(element).toBeInstanceOf(HTMLSelectElement);
  return element as HTMLSelectElement;
}

function optionTexts(select: HTMLSelectElement): string[] {
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent.trim());
}

function optionWith(select: HTMLSelectElement, title: string): HTMLOptionElement | undefined {
  return within(select)
    .queryAllByRole('option')
    .find((option) => option.textContent.includes(title)) as HTMLOptionElement | undefined;
}

// Ждём варианты EV-1: событие с данным названием появилось в списке.
async function findEventOption(
  title: string,
  language: Language = 'ru',
): Promise<HTMLOptionElement> {
  const select = await findEventSelect(language);
  return waitFor(() => {
    const option = optionWith(select, title);
    if (!option) throw new Error(`нет варианта события «${title}»`);
    return option;
  });
}

async function chooseEvent(title: string) {
  const option = await findEventOption(title);
  fireEvent.change(await findEventSelect(), { target: { value: option.value } });
}

async function chooseNoEvent() {
  const select = await findEventSelect();
  const option = optionWith(select, text('ru', 'wishlists.form.noEvent'));
  expect(option, 'нет варианта «Без события»').toBeDefined();
  fireEvent.change(select, { target: { value: option?.value } });
}

// «Новое событие» — вариант выбора события или кнопка рядом с ним.
async function chooseNewEvent() {
  const label = text('ru', 'wishlists.form.newEvent');
  const select = await findEventSelect();
  const option = within(select)
    .queryAllByRole('option')
    .find((item) => item.textContent.trim() === label) as HTMLOptionElement | undefined;
  if (option) fireEvent.change(select, { target: { value: option.value } });
  else fireEvent.click(await screen.findByRole('button', { name: label }));
  await screen.findByLabelText(text('ru', 'events.form.date'));
}

// Поле названия вишлиста — первое по подписи: подпись поля события может совпадать.
function wishlistTitleField(): HTMLInputElement {
  return screen.getAllByLabelText(text('ru', 'wishlists.form.title'))[0] as HTMLInputElement;
}

// Поле события — последнее по подписи: оно идёт после полей вишлиста.
function eventField(key: string): HTMLElement {
  const elements = screen.getAllByLabelText(text('ru', key));
  return elements[elements.length - 1] as HTMLElement;
}

function fillNewEvent({ title, date }: { title: string; date: string }) {
  const type = eventField('events.form.type') as HTMLSelectElement;
  const custom = within(type).getByRole('option', { name: text('ru', 'events.types.custom') });
  fireEvent.change(type, { target: { value: (custom as HTMLOptionElement).value } });
  fireEvent.change(eventField('events.form.title'), { target: { value: title } });
  fireEvent.change(eventField('events.form.date'), { target: { value: date } });
}

async function submitWishlist(title = 'На праздник') {
  await findTitle();
  fireEvent.change(wishlistTitleField(), { target: { value: title } });
  await submit();
}

describe('WishlistForm: событие (F4 T065)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T065 FR-003: выбор события с подписью wishlists.form.event — «Без события» первым, затем события EV-1 (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { future, pastYearly } = sampleEvents();
      const { fetchMock } = renderWithEvents([future, pastYearly]);

      await findEventOption(future.title, language);
      const select = await findEventSelect(language);
      const texts = optionTexts(select);
      expect(texts[0]).toBe(text(language, 'wishlists.form.noEvent'));
      expect(texts.some((item) => item.includes(future.title))).toBe(true);
      expect(texts.some((item) => item.includes(pastYearly.title))).toBe(true);
      expect(requestsTo(fetchMock, 'GET', '/api/events')).toHaveLength(1);
    },
  );

  it('F4 T065 FR-003: по умолчанию в новой форме выбрано «Без события»; поля нового события скрыты', async () => {
    const { future } = sampleEvents();
    renderWithEvents([future]);
    await findEventOption(future.title);

    const select = await findEventSelect();
    expect(select.selectedOptions[0]?.textContent.trim()).toBe(
      text('ru', 'wishlists.form.noEvent'),
    );
    expect(screen.queryByLabelText(text('ru', 'events.form.date'))).toBeNull();
  });

  it('F4 T065 FR-048, ✅ Q-44: разовое событие с датой раньше сегодняшней скрыто; разовое сегодня и ежегодное прошедшее — в списке', async () => {
    const events = sampleEvents();
    renderWithEvents(Object.values(events));
    await findEventOption(events.future.title);

    const select = await findEventSelect();
    expect(optionWith(select, events.todayOneTime.title)).toBeDefined();
    expect(optionWith(select, events.pastYearly.title)).toBeDefined();
    expect(optionWith(select, events.pastOneTime.title)).toBeUndefined();
  });

  it('F4 T065 FR-048, ✅ Q-44: прошедшее разовое событие текущей привязки показано и выбрано; сохранение отправляет его eventId', async () => {
    const events = sampleEvents();
    const { onSubmit } = renderWithEvents(Object.values(events), undefined, {
      title: 'На концерт',
      event: events.pastOneTime,
    });

    const option = await findEventOption(events.pastOneTime.title);
    expect(option.selected).toBe(true);
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      title: 'На концерт',
      eventId: EVENT_IDS.pastOneTime,
    });
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('newEvent');
  });

  it('F4 T065 FR-003, AC-8: выбранное событие отправляется как eventId, без newEvent', async () => {
    const { future } = sampleEvents();
    const { onSubmit } = renderWithEvents([future]);

    await chooseEvent(future.title);
    await submitWishlist();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input).toMatchObject({ title: 'На праздник', eventId: EVENT_IDS.future });
    expect(input).not.toHaveProperty('newEvent');
  });

  it('F4 T065 FR-036, R-10: «Без события» в форме изменения отвязывает событие — eventId пуст, newEvent нет', async () => {
    const { future } = sampleEvents();
    const { onSubmit } = renderWithEvents([future], undefined, {
      title: 'На праздник',
      event: future,
    });

    await findEventOption(future.title);
    await chooseNoEvent();
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.eventId ?? null).toBeNull();
    expect(input).not.toHaveProperty('newEvent');
  });

  it('F4 T065 FR-030, R-10: «Новое событие» раскрывает EventFields и отправляет newEvent без eventId', async () => {
    const { future } = sampleEvents();
    const { onSubmit } = renderWithEvents([future]);
    await chooseEvent(future.title);

    await chooseNewEvent();
    fillNewEvent({ title: '  Выпускной ', date: '2099-06-25' });
    await submitWishlist('На выпускной');

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    const input = onSubmit.mock.calls[0]?.[0];
    expect(input?.title).toBe('На выпускной');
    expect(input?.newEvent).toEqual({
      type: 'custom',
      title: 'Выпускной',
      date: '2099-06-25',
      yearly: false,
    });
    expect(input?.eventId ?? null).toBeNull();
  });

  it('F4 T065: ошибка сервера { eventId, custom } → wishlists.form.errors.eventPast под выбором события', async () => {
    const { future } = sampleEvents();
    const onSubmit: SubmitMock = vi.fn(() =>
      Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path: 'eventId', code: 'custom' }])),
    );
    renderWithEvents([future], onSubmit);
    await chooseEvent(future.title);
    await submitWishlist();

    const select = await findEventSelect();
    await waitFor(() => {
      expect(fieldErrorText(select)).toBe(text('ru', 'wishlists.form.errors.eventPast'));
    });
    expect(fieldErrorText(wishlistTitleField())).toBeUndefined();
  });

  // Таблица «Ошибки полей формы», строки `newEvent.*`.
  it.each([
    ['newEvent.title', 'too_small', 'events.form.title', 'events.form.errors.titleRequired'],
    ['newEvent.title', 'too_big', 'events.form.title', 'errors.validation.too_big'],
    ['newEvent.title', 'invalid_format', 'events.form.title', 'errors.validation.invalid_format'],
    ['newEvent.date', 'custom', 'events.form.date', 'events.form.errors.datePast'],
    ['newEvent.date', 'invalid_format', 'events.form.date', 'events.form.errors.dateInvalid'],
    ['newEvent.date', 'too_big', 'events.form.date', 'events.form.errors.dateInvalid'],
  ])(
    'F4 T065 «Ошибки полей формы»: { path: %s, code: %s } → под полем %s — %s',
    async (path, code, labelKey, key) => {
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('VALIDATION_ERROR', 400, [{ path, code }])),
      );
      renderWithEvents([], onSubmit);
      await chooseNewEvent();
      fillNewEvent({ title: 'Выпускной', date: '2099-06-25' });
      await submitWishlist();

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(fieldErrorText(eventField(labelKey))).toBe(text('ru', key));
      });
      expect(fieldErrorText(wishlistTitleField())).toBeUndefined();
    },
  );

  it.each(['ru', 'en'] as const)(
    'F4 T065 FR-029, D-17: 409 EVENT_LIMIT_REACHED при newEvent → errors.eventLimitReached над формой вишлиста (%s)',
    async (language) => {
      const onSubmit: SubmitMock = vi.fn(() =>
        Promise.reject(new ApiError('EVENT_LIMIT_REACHED', 409)),
      );
      renderWithEvents([], onSubmit);
      await chooseNewEvent();
      fillNewEvent({ title: 'Выпускной', date: '2099-06-25' });
      await i18n.changeLanguage(language);
      fireEvent.change(
        screen.getAllByLabelText(text(language, 'wishlists.form.title'))[0] as HTMLElement,
        { target: { value: 'На выпускной' } },
      );
      await submit(language);

      await findAlert(text(language, 'errors.eventLimitReached'));
    },
  );
});

// F5 T061 · User Story 6, невидимые символы (specs/006-wishlist-access/spec.md FR-043…FR-045;
// contracts/api.md, «Невидимые символы»; research.md R-16; AC-18): название вишлиста и
// `newEvent.title` — `wishTitleSchema`; форма отправляет результат `wishlistInputSchema`.
describe('WishlistForm F5 T061: невидимые символы (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: название вишлиста только из символов FR-043 (%s) — wishlists.form.errors.titleRequired под полем, запроса нет',
    async (_name, value) => {
      const { onSubmit, fetchMock } = renderForm();
      await fillTitle(value);
      await submit();

      await expectTitleError('wishlists.form.errors.titleRequired');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(writeCalls(fetchMock)).toEqual([]);
    },
  );

  it('F5 T061 AC-18, FR-043, US6 сценарий 3: название вишлиста «А{U+202E}Б{U+200B}В» уходит как «АБВ»', async () => {
    const { onSubmit } = renderForm();
    await fillTitle(INVISIBLE_MIXED);
    await submit();

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].title).toBe(INVISIBLE_MIXED_CLEAN);
    expect(fieldErrorText(await findTitle())).toBeUndefined();
  });

  it('F5 T061 AC-18, FR-043: newEvent.title «А{U+202E}Б{U+200B}В» уходит как «АБВ»', async () => {
    const { onSubmit } = renderWithEvents([]);
    await chooseNewEvent();
    fillNewEvent({ title: INVISIBLE_MIXED, date: '2099-06-25' });
    await submitWishlist('На выпускной');

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0].newEvent?.title).toBe(INVISIBLE_MIXED_CLEAN);
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: newEvent.title только из символов FR-043 (%s) — events.form.errors.titleRequired под полем события, запроса нет',
    async (_name, value) => {
      const { onSubmit, fetchMock } = renderWithEvents([]);
      await chooseNewEvent();
      fillNewEvent({ title: value, date: '2099-06-25' });
      await submitWishlist('На выпускной');

      await waitFor(() => {
        expect(fieldErrorText(eventField('events.form.title'))).toBe(
          text('ru', 'events.form.errors.titleRequired'),
        );
      });
      expect(onSubmit).not.toHaveBeenCalled();
      expect(writeCalls(fetchMock)).toEqual([]);
      expect(fieldErrorText(wishlistTitleField())).toBeUndefined();
    },
  );
});
