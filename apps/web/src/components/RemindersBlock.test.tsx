import type { Reminder } from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import {
  deferredResponse,
  expectBidiIsolated,
  findAlert,
  text,
  visibleText,
  type Language,
} from '../test/page';
import {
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
// Место на странице и работа списка — `pages/SharedListPage.test.tsx`. «Скрыть» — US5 (T048).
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
    'F15 T017 US1.4, FR-013: daysLeft 0 — «%2$s», числа дней нет (%1$s)',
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
