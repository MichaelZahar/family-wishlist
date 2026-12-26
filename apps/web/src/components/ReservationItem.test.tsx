import type { ReservationView } from '@family-wishlist/shared';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { availableView, closedView, dateTimeText } from '../test/guest-reservations';
import { expectBidiIsolated, text, visibleText, type Language } from '../test/page';
import { renderWithProviders } from '../test/render';
import { ReservationItem } from './ReservationItem';

// F6 T054 · одна бронь для «Мои брони», блока браузера и `/s/reservation`
// (specs/010-reservations/research.md, R-11, R-12, S-8; contracts/api.md, «Ключи i18n»; spec.md
// FR-033, FR-038, FR-040…FR-044; N-UX-05). Данные вымышленные (C14).
//
// Интерфейс (реализует T058): `<ReservationItem reservation locale? actions? />`.
//   `reservation: ReservationView` — элемент G-4 или RS-2; `locale` — локаль даты и цены, без него —
//   язык интерфейса; `actions: ReactNode` — кнопки родителя. Своих кнопок и `<li>` у элемента нет.

const LANGUAGES = ['ru', 'en'] as const;
const MARKS = ['changed', 'unavailable', 'deleted'] as const;
const RESERVED_AT = availableView().reservedAt;

function renderItem(reservation: ReservationView, locale?: string) {
  return renderWithProviders(
    <div data-testid="item">
      <ReservationItem reservation={reservation} locale={locale} />
    </div>,
  );
}

function item(): HTMLElement {
  return screen.getByTestId('item');
}

function shownText(): string {
  return visibleText(item().textContent);
}

function shownMarks(language: Language): string[] {
  return MARKS.filter(
    (mark) => screen.queryByText(text(language, `reservations.mark.${mark}`)) !== null,
  );
}

function ownerText(language: Language): string {
  return text(language, 'shared.owner').replace('{{name}}', 'Галина');
}

function reservedText(language: Language, locale: string = language): string {
  return text(language, 'reservations.reservedAt').replace(
    '{{date}}',
    dateTimeText(locale, RESERVED_AT),
  );
}

describe('F6 T054 ReservationItem', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F6 T054 FR-038: available — название, владелец, цена, магазин, ссылка, дата; пометки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderItem(availableView());

      expect(screen.getByText('Чайник')).toBeDefined();
      expect(shownText()).toContain(ownerText(language));
      expect(shownText()).toContain(
        visibleText(
          new Intl.NumberFormat(language, { style: 'currency', currency: 'RUB' }).format(1234.5),
        ),
      );
      expect(screen.getByText('Посудная лавка')).toBeDefined();
      const link = screen.getByRole('link', { name: 'https://shop.example.test/item/7' });
      expect(link.getAttribute('href')).toBe('https://shop.example.test/item/7');
      expect(link.getAttribute('rel')).toContain('noreferrer');
      expect(shownText()).toContain(reservedText(language));
      expect(item().querySelector('time')?.getAttribute('datetime')).toBe(RESERVED_AT);
      expect(shownMarks(language)).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F6 T054 FR-044: changed: true — текущие данные и одна пометка «изменено» (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderItem(availableView({ changed: true, title: 'Чайник 2 л' }));

      expect(shownMarks(language)).toEqual(['changed']);
      expect(screen.getByText('Чайник 2 л')).toBeDefined();
      expect(screen.getByText('Посудная лавка')).toBeDefined();
    },
  );

  it.each(
    LANGUAGES.flatMap((language) => [
      [language, 'unavailable'] as const,
      [language, 'deleted'] as const,
    ]),
  )(
    'F6 T054 FR-041…FR-043 (%s): %s — название на момент брони, владелец, дата и одна пометка; ссылки нет',
    async (language, status) => {
      await i18n.changeLanguage(language);
      renderItem(closedView(status));

      expect(shownMarks(language)).toEqual([status]);
      const parts = [
        'Чайник на момент брони',
        ownerText(language),
        reservedText(language),
        text(language, `reservations.mark.${status}`),
      ];
      for (const part of parts) expect(shownText()).toContain(part);
      // Больше ничего: пустых полей и заглушек цены нет.
      const rest = parts.reduce((left, part) => left.replace(part, ''), shownText());
      expect(rest.trim()).toBe('');
      expect(screen.queryByRole('link')).toBeNull();
    },
  );

  it('F6 T054 FR-038: пустые цена, магазин и ссылка — без строк о них', () => {
    renderItem(availableView({ price: null, currency: null, store: null, url: null }));

    // F9 FR-021: у активной брони — предупреждение; других строк нет.
    const parts = [
      'Чайник',
      ownerText('ru'),
      reservedText('ru'),
      text('ru', 'history.ownerNotice'),
    ];
    for (const part of parts) expect(shownText()).toContain(part);
    const rest = parts.reduce((left, part) => left.replace(part, ''), shownText());
    expect(rest.trim()).toBe('');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each<[string, ReservationView]>([
    ['available', availableView()],
    ['unavailable', closedView('unavailable')],
    ['deleted', closedView('deleted')],
  ])('F6 T054 FR-040, ADR-008: %s — картинки нет, даже если адрес пришёл', (_title, view) => {
    const withImage = { ...view, imageUrl: 'https://img.example.test/7.jpg' };
    renderItem(withImage);

    expect(item().querySelector('img, picture, [style*="url("]')).toBeNull();
    expect(item().innerHTML).not.toContain('img.example.test');
  });

  it.each<[string, (title: string, owner: string) => ReservationView]>([
    ['available', (title, ownerDisplayName) => availableView({ title, ownerDisplayName })],
    [
      'unavailable',
      (title, ownerDisplayName) => ({ ...closedView('unavailable', title), ownerDisplayName }),
    ],
  ])('F6 T054 S-8: %s — название и имя владельца с U+202E — в <bdi>', (_title, view) => {
    const title = '\u202EЧайник';
    const owner = '\u202EГалина';
    renderItem(view(title, owner));

    for (const value of [title, owner]) {
      expectBidiIsolated(value, item());
      expect(screen.getByText(value).tagName).toBe('BDI');
    }
  });

  it('F6 T054 N-UX-05: locale de-DE, интерфейс en — дата и цена по de-DE, тексты en', async () => {
    await i18n.changeLanguage('en');
    renderItem(availableView(), 'de-DE');

    expect(shownText()).toContain(reservedText('en', 'de-DE'));
    expect(shownText()).not.toContain(dateTimeText('en', RESERVED_AT));
    expect(shownText()).toContain('1.234,50 RUB');
    expect(shownText()).toContain(ownerText('en'));
  });

  it('F6 T054 R-12: действия — от родителя: без actions кнопок нет, с actions — ровно они', () => {
    const { unmount } = renderItem(availableView());
    expect(screen.queryAllByRole('button')).toEqual([]);
    unmount();

    renderWithProviders(
      <ReservationItem
        reservation={closedView('deleted')}
        actions={<button type="button">действие родителя</button>}
      />,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'действие родителя',
    ]);
  });
});

// F9 T030 · предупреждение у активной брони (specs/011-gift-history/spec.md US2.8, FR-021;
// research.md, R-14). Реализует T032.
describe('F9 T030 ReservationItem: history.ownerNotice', () => {
  it.each(LANGUAGES)(
    'F9 T030 US2.8, FR-021, FR-047: доступное желание — предупреждение один раз, одинаково с пометкой «изменено» и без; у подаренной брони нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const notice = text(language, 'history.ownerNotice');

      for (const changed of [false, true]) {
        const { unmount } = renderItem(availableView({ changed }));
        expect(screen.getAllByText(notice), `changed: ${String(changed)}`).toHaveLength(1);
        unmount();
      }

      renderItem(availableView({ gifted: true }));
      expect(screen.queryByText(notice)).toBeNull();
    },
  );
});

// F9 T045 · подаренная бронь участника, RS-4 (specs/011-gift-history/spec.md US5.6, FR-036, FR-037;
// research.md, R-11). Гость пометки «недоступно» не видит — `GuestReservationPage.test.tsx`,
// `GuestWishlistPage.test.tsx`.
describe('F9 T045 ReservationItem: подаренная бронь участника', () => {
  it.each(
    LANGUAGES.flatMap((language) => [
      [language, 'available', []] as const,
      [language, 'unavailable', ['unavailable']] as const,
      [language, 'deleted', ['deleted']] as const,
    ]),
  )(
    'F9 T045 US5.6, FR-037 (%s): %s — название, владелец, дата брони, пометка F6 %j; предупреждения и картинки нет',
    async (language, status, marks) => {
      await i18n.changeLanguage(language);
      renderItem(
        status === 'available'
          ? availableView({ gifted: true })
          : { ...closedView(status, 'Чайник'), gifted: true },
      );

      expect(screen.getByText('Чайник')).toBeDefined();
      expect(shownText()).toContain(ownerText(language));
      expect(shownText()).toContain(reservedText(language));
      expect(shownMarks(language)).toEqual(marks);
      expect(shownText()).not.toContain(text(language, 'history.ownerNotice'));
      expect(item().querySelector('img')).toBeNull();
      expect(screen.queryAllByRole('button')).toEqual([]);
    },
  );
});
