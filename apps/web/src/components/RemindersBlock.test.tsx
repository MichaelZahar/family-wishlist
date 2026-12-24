import type { Reminder } from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import {
  deferredResponse,
  expectBidiIsolated,
  findAlert,
  findButton,
  jsonBody,
  queryDialog,
  requestsTo,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import {
  hiddenResponse,
  hidePath,
  hideRoute,
  makeReminder,
  refocusWindow,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import { errorResponse, renderWithProviders, type FetchHandler } from '../test/render';
import { RemindersBlock } from './RemindersBlock';

// F15 T017 · блок напоминаний (specs/008-event-reminders/contracts/api.md, «Страницы web», «Ключи
// i18n»; research.md, R-9, R-11; spec.md US1.2–US1.6, US3.2, FR-012…FR-016, FR-018, N-UX-05).
// Место на странице и работа списка — `pages/SharedListPage.test.tsx`. «Скрыть» — T049, ниже.
// Данные вымышленные (C14).
//
// Интерфейс (реализует T024): `<RemindersBlock />` без обязательных props, данные — `useReminders`.
// Разметка: `<section>` с `<h2>` `reminders.title`; напоминание — `<li>`; ошибка RM-1 — сообщение в
// `role="alert"` вместо блока.

const TITLES: Record<Language, string> = { ru: 'Напоминания', en: 'Reminders' };

function renderBlock(handler: FetchHandler) {
  return renderWithProviders(<RemindersBlock />, { handlers: { [REMINDERS_ROUTE]: handler } });
}

async function findBlock(language: Language = 'ru'): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name: TITLES[language] });
  const block = heading.closest('section');
  if (!block) throw new Error('Заголовок напоминаний не в <section>');
  return block;
}

function expectNoBlock(container: HTMLElement) {
  expect(screen.queryByRole('heading')).toBeNull();
  expect(container.querySelector('section')).toBeNull();
  expect(screen.queryAllByRole('listitem')).toEqual([]);
}

// Напоминания — пункты верхнего уровня: вишлисты напоминания могут быть вложенным списком.
function reminderItems(block: HTMLElement): HTMLElement[] {
  return within(block)
    .getAllByRole('listitem')
    .filter((item) => !item.parentElement?.closest('li'));
}

async function findOnlyReminder(language: Language = 'ru'): Promise<HTMLElement> {
  const items = reminderItems(await findBlock(language));
  expect(items).toHaveLength(1);
  return items[0] as HTMLElement;
}

function links(item: HTMLElement): [string, string | null][] {
  return within(item)
    .getAllByRole('link')
    .map((link) => [link.textContent.trim(), link.getAttribute('href')]);
}

async function renderReminder(overrides: Partial<Reminder>, language: Language = 'ru') {
  await i18n.changeLanguage(language);
  renderBlock(remindersHandler(makeReminder(overrides)));
  const item = await findOnlyReminder(language);
  return { item, content: visibleText(item.textContent) };
}

describe('F15 T017 RemindersBlock', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it('F15 T017 US1.2, FR-012: название события, дата, «через 14 дней», имя владельца, ссылка на вишлист', async () => {
    const { item, content } = await renderReminder({});

    expect(content).toContain('День рождения');
    expect(content).toContain('28 февраля');
    expect(content).toContain('через 14 дней');
    expect(content).toContain('Галина');
    expect(links(item)).toEqual([['Книги', '/shared/00000000-0000-4000-8000-000000000f11']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('F15 T017 FR-015: несколько вишлистов события — одно напоминание, ссылки в порядке ответа', async () => {
    const { item } = await renderReminder({
      wishlists: [
        { id: '00000000-0000-4000-8000-000000000f13', title: 'Инструменты' },
        { id: '00000000-0000-4000-8000-000000000f12', title: 'Книги' },
      ],
    });

    expect(links(item)).toEqual([
      ['Инструменты', '/shared/00000000-0000-4000-8000-000000000f13'],
      ['Книги', '/shared/00000000-0000-4000-8000-000000000f12'],
    ]);
  });

  it.each<[Language, string, string]>([
    ['ru', '15 марта 2027', 'через 3 дня'],
    ['en', 'March 15, 2027', 'in 3 days'],
  ])('F15 T017 FR-014, N-UX-05: разовое — полная дата (%s)', async (language, date, days) => {
    const { content } = await renderReminder(
      { yearly: false, occurrenceDate: '2027-03-15', daysLeft: 3 },
      language,
    );

    expect(content).toContain(date);
    expect(content).toContain(days);
  });

  it.each<[Language, string, string]>([
    ['ru', '28 февраля', 'через 14 дней'],
    ['en', 'February 28', 'in 14 days'],
  ])(
    'F15 T017 US3.2, FR-014, N-UX-05: ежегодное, наступление 2027-02-28 — день и месяц, без года и пометки events.yearly (%s)',
    async (language, date, days) => {
      const { content } = await renderReminder({}, language);

      expect(content).toContain(date);
      expect(content).toContain(days);
      expect(content).not.toContain('2027');
      expect(content).not.toContain(text(language, 'events.yearly'));
    },
  );

  it.each<[Language, string, string]>([
    ['ru', 'сегодня', 'через'],
    ['en', 'today', 'in 0'],
  ])(
    'F15 T017 US1.4, FR-013 (%s): daysLeft 0 — «%s», числа дней нет',
    async (language, today, days) => {
      const { content } = await renderReminder({ daysLeft: 0 }, language);

      expect(content).toContain(today);
      expect(content).not.toContain(days);
    },
  );

  it('F15 T017 FR-016: напоминания — в порядке ответа, ближайшее первым', async () => {
    renderBlock(
      remindersHandler(
        makeReminder({
          eventId: '00000000-0000-4000-8000-000000000f0b',
          eventTitle: 'Юбилей',
          occurrenceDate: '2027-02-16',
          daysLeft: 2,
        }),
        makeReminder({
          eventId: '00000000-0000-4000-8000-000000000f0a',
          eventTitle: 'Выпускной',
          occurrenceDate: '2027-02-20',
          daysLeft: 6,
        }),
      ),
    );

    const items = reminderItems(await findBlock());
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('Юбилей');
    expect(items[1]?.textContent).toContain('Выпускной');
  });

  it('F15 T017 R-11, S-10 F5: название события, имя владельца и название вишлиста с U+202E — в <bdi>', async () => {
    const eventTitle = '\u202EЮбилей';
    const ownerDisplayName = '\u202EГалина';
    const wishlistTitle = '\u202EКниги';
    const { item } = await renderReminder({
      eventTitle,
      ownerDisplayName,
      wishlists: [{ id: '00000000-0000-4000-8000-000000000f11', title: wishlistTitle }],
    });

    for (const value of [eventTitle, ownerDisplayName, wishlistTitle]) {
      expectBidiIsolated(value, item);
    }
  });

  it('F15 T017 FR-016: во время загрузки блока нет, после ответа — есть', async () => {
    const pending = deferredResponse();
    const { container } = renderBlock(() => pending.promise);

    await settle();
    expectNoBlock(container);
    expect(screen.queryByRole('alert')).toBeNull();

    pending.resolve(await remindersHandler(makeReminder())(undefined));
    await findOnlyReminder();
  });

  it('F15 T017 US1.6, FR-016, FR-018: напоминаний не стало — блок исчезает; появились — показан с новыми значениями', async () => {
    let handler = remindersHandler(makeReminder());
    const { container } = renderBlock((init) => handler(init));
    await findOnlyReminder();

    handler = remindersHandler();
    refocusWindow();
    await waitFor(() => {
      expectNoBlock(container);
    });
    expect(screen.queryByRole('alert')).toBeNull();

    handler = remindersHandler(
      makeReminder({ eventTitle: 'Юбилей', ownerDisplayName: 'Галина Тестова' }),
    );
    refocusWindow();
    const content = (await findOnlyReminder()).textContent;
    expect(content).toContain('Юбилей');
    expect(content).toContain('Галина Тестова');
    expect(content).not.toContain('День рождения');
  });

  it('F15 T017 R-9: первый RM-1 успешен, повторный — ошибка при данных в кэше: role="alert" вместо блока; следующий успешный возвращает блок', async () => {
    let handler: FetchHandler = remindersHandler(makeReminder());
    const { container, queryClient } = renderBlock((init) => handler(init));
    await findOnlyReminder();

    handler = () => errorResponse(500, 'INTERNAL_ERROR');
    refocusWindow();
    await findAlert(text('ru', 'errors.generic'));
    expect(queryClient.getQueryData(['reminders'])).toBeDefined();
    expectNoBlock(container);

    handler = remindersHandler(makeReminder());
    refocusWindow();
    await findOnlyReminder();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'F15 T017 R-9: ошибка RM-1 — сообщение в role="alert", блока нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { container } = renderBlock(() => errorResponse(500, 'INTERNAL_ERROR'));

      await findAlert(text(language, 'errors.generic'));
      expectNoBlock(container);
    },
  );
});

// F15 T049 · «Скрыть» (User Story 5; specs/008-event-reminders/spec.md US5.1, FR-019, FR-035, FR-036;
// research.md R-9, R-11). Фокус на `h1` после последнего — `pages/SharedListPage.test.tsx`.
//
// Интерфейс (реализует T054): в каждом напоминании кнопка с доступным именем `reminders.hideLabel`;
// ошибка RM-2 — `role="alert"` при показанном блоке.
describe('F15 T049 RemindersBlock: «Скрыть»', () => {
  const BIRTHDAY = makeReminder();
  const PARTY = makeReminder({
    eventId: '00000000-0000-4000-8000-000000000f02',
    eventTitle: 'Новоселье',
    occurrenceDate: '2027-02-20',
    daysLeft: 6,
  });
  const HIDE_BIRTHDAY = 'Скрыть: День рождения';
  const HIDE_PARTY = 'Скрыть: Новоселье';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    focusManager.setFocused(undefined);
  });

  // Сервер напоминаний: `shown` — текущий ответ RM-1, его меняет тест или `hidden`.
  function setup(hideBirthday: FetchHandler) {
    const server = { shown: [PARTY, BIRTHDAY] };
    function hidden(reminder: Reminder): Response {
      server.shown = server.shown.filter(({ eventId }) => eventId !== reminder.eventId);
      return hiddenResponse();
    }
    const { fetchMock } = renderWithProviders(<RemindersBlock />, {
      handlers: {
        [REMINDERS_ROUTE]: () => remindersHandler(...server.shown)(undefined),
        [hideRoute(BIRTHDAY.eventId)]: hideBirthday,
        [hideRoute(PARTY.eventId)]: () => hidden(PARTY),
      },
    });
    return { server, fetchMock, hidden };
  }

  function setupHidden() {
    const context = setup(() => context.hidden(BIRTHDAY));
    return context;
  }

  // Нажатие с клавиатуры или мышью: фокус — на кнопке.
  async function press(name: string): Promise<HTMLButtonElement> {
    const button = await findButton(name);
    button.focus();
    fireEvent.click(button);
    return button;
  }

  async function expectTitles(...titles: string[]) {
    await waitFor(() => {
      const items = screen
        .queryAllByRole('listitem')
        .filter((item) => !item.parentElement?.closest('li'));
      expect(items).toHaveLength(titles.length);
      titles.forEach((title, index) => {
        expect(items[index]?.textContent).toContain(title);
      });
    });
  }

  it.each<[Language, string, string]>([
    ['ru', 'Скрыть', 'Скрыть: '],
    ['en', 'Hide', 'Hide: '],
  ])(
    'F15 T049 FR-035, R-11 (%s): у каждого напоминания — кнопка «%s» с названием события в доступном имени',
    async (language, label, prefix) => {
      await i18n.changeLanguage(language);
      setupHidden();
      const items = reminderItems(await findBlock(language));

      expect(items).toHaveLength(2);
      for (const [index, title] of ['Новоселье', 'День рождения'].entries()) {
        const button = within(items[index] as HTMLElement).getByRole('button', {
          name: `${prefix}${title}`,
        });
        expect(visibleText(button.textContent)).toContain(label);
      }
    },
  );

  it('F15 T049 US5.1, FR-019: одно нажатие — RM-2 без диалога; напоминания нет, другое осталось', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { fetchMock } = setupHidden();

    await press(HIDE_BIRTHDAY);

    expect(queryDialog()).toBeNull();
    await expectTitles('Новоселье');
    await settle();
    await expectTitles('Новоселье');
    expect(queryDialog()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([`POST ${hidePath(BIRTHDAY.eventId)}`]);
    expect(
      jsonBody(requestsTo(fetchMock, 'POST', hidePath(BIRTHDAY.eventId))[0]).occurrenceDate,
    ).toBe(BIRTHDAY.occurrenceDate);
  });

  it('F15 T049 FR-019: повторное нажатие до ответа второго запроса не отправляет', async () => {
    const pending = deferredResponse();
    const { fetchMock, hidden } = setup(() => pending.promise);

    const button = await press(HIDE_BIRTHDAY);
    // Двойное нажатие: второе — раньше перерисовки.
    fireEvent.click(button);
    await settle();
    fireEvent.click(await findButton(HIDE_BIRTHDAY));
    await settle();

    expect(writeRequests(fetchMock)).toEqual([`POST ${hidePath(BIRTHDAY.eventId)}`]);
    await expectTitles('Новоселье', 'День рождения');

    pending.resolve(hidden(BIRTHDAY));
    await expectTitles('Новоселье');
    expect(writeRequests(fetchMock)).toHaveLength(1);
  });

  it('F15 T049 R-11: после скрытия фокус — на h2 блока и остаётся там после ответа RM-1', async () => {
    setupHidden();

    await press(HIDE_BIRTHDAY);

    await expectTitles('Новоселье');
    const heading = screen.getByRole('heading', { level: 2, name: TITLES.ru });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    await settle();
    expect(document.activeElement).toBe(heading);
  });

  it('F15 T049 R-9: 404 — без сообщения, напоминание обновлено: показана новая дата', async () => {
    const { server, fetchMock } = setup(() => {
      server.shown = [{ ...BIRTHDAY, occurrenceDate: '2027-02-18', daysLeft: 4 }, PARTY];
      return errorResponse(404, 'NOT_FOUND');
    });

    await press(HIDE_BIRTHDAY);

    await expectTitles('День рождения', 'Новоселье');
    await settle();
    expect(visibleText(screen.getAllByRole('listitem')[0]?.textContent)).toContain('18 февраля');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(text('ru', 'errors.notFound'))).toBeNull();
    expect(writeRequests(fetchMock)).toHaveLength(1);
  });

  const FAILURES = [
    ['429 RATE_LIMITED', 'errors.rateLimited', () => errorResponse(429, 'RATE_LIMITED')],
    ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
  ] as const;

  for (const language of ['ru', 'en'] as const) {
    it.each(FAILURES)(
      `F15 T049 FR-036, R-9: %s — текст %s в role="alert", напоминание и блок остаются (${language})`,
      async (_title, key, failure) => {
        await i18n.changeLanguage(language);
        setup(failure);

        const name = text(language, 'reminders.hideLabel').replace('{{title}}', 'День рождения');
        await press(name);

        await findAlert(text(language, key));
        await settle();
        expect(screen.getAllByRole('alert')).toHaveLength(1);
        await findBlock(language);
        await expectTitles('Новоселье', 'День рождения');
      },
    );
  }

  it('F15 T049 FR-036: после ошибки фокус не уходит на заголовок; повторное нажатие скрывает, сообщения больше нет', async () => {
    let failed = false;
    const { fetchMock, hidden } = setup(() => {
      if (failed) return hidden(BIRTHDAY);
      failed = true;
      return errorResponse(500, 'INTERNAL_ERROR');
    });

    await press(HIDE_BIRTHDAY);
    await findAlert(text('ru', 'errors.generic'));
    await settle();
    expect(document.activeElement).toBe(await findButton(HIDE_BIRTHDAY));

    await press(HIDE_BIRTHDAY);

    await expectTitles('Новоселье');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writeRequests(fetchMock)).toHaveLength(2);
  });

  it('F15 T049 FR-019, R-9: скрытие одного не мешает другому — второе скрыто до ответа первого; ошибка первого показана, оно остаётся', async () => {
    const pending = deferredResponse();
    const { fetchMock } = setup(() => pending.promise);

    await press(HIDE_BIRTHDAY);
    await settle();
    await press(HIDE_PARTY);

    await expectTitles('День рождения');
    expect(writeRequests(fetchMock)).toEqual([
      `POST ${hidePath(BIRTHDAY.eventId)}`,
      `POST ${hidePath(PARTY.eventId)}`,
    ]);

    pending.resolve(errorResponse(500, 'INTERNAL_ERROR'));
    await findAlert(text('ru', 'errors.generic'));
    await expectTitles('День рождения');
  });

  function expectHeadingFocused() {
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: TITLES.ru }));
  }

  it('F15 T049 R-9, R-11: 404 — напоминания нет в обновлённом списке: фокус на h2, сообщения нет', async () => {
    const { server } = setup(() => {
      server.shown = [PARTY];
      return errorResponse(404, 'NOT_FOUND');
    });

    await press(HIDE_BIRTHDAY);

    await expectTitles('Новоселье');
    await settle();
    expectHeadingFocused();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['204', hiddenResponse],
    ['404', () => errorResponse(404, 'NOT_FOUND')],
  ] as const)(
    'F15 T049 R-11: пользователь увёл фокус до ответа %s — фокус остаётся на его элементе',
    async (_status, respond) => {
      const pending = deferredResponse();
      const { server } = setup(() => pending.promise);
      await press(HIDE_BIRTHDAY);
      await settle();
      const chosen = await findButton(HIDE_PARTY);
      chosen.focus();

      server.shown = [PARTY];
      pending.resolve(respond());

      await expectTitles('Новоселье');
      await settle();
      expect(document.activeElement).toBe(chosen);
    },
  );

  it('F15 T049 R-11: напоминание скрыто на другом устройстве, фокус был в нём — после обновления списка фокус на h2', async () => {
    const { server, fetchMock } = setupHidden();
    const items = reminderItems(await findBlock());
    const link = within(items[1] as HTMLElement).getByRole('link', { name: 'Книги' });
    link.focus();
    expect(document.activeElement).toBe(link);

    server.shown = [PARTY];
    refocusWindow();

    await expectTitles('Новоселье');
    await settle();
    expectHeadingFocused();
    expect(writeRequests(fetchMock)).toEqual([]);
  });
});
