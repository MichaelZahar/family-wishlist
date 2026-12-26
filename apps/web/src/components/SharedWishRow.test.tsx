import { sharedWishSchema, type SharedWish } from '@family-wishlist/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { expectBidiIsolated, text, visibleText } from '../test/page';
import { renderWithProviders } from '../test/render';
import { gifted, takenByMember } from '../test/reservations';
import { SharedWishRow } from './SharedWishRow';
import { WishReservation } from './WishReservation';

// F5 T023 · User Story 1, сценарий 4: строка желания получателя и гостя (FR-011, FR-012, FR-015;
// contracts/api.md, «Страницы web»: «Строка желания `/shared/:wishlistId` и `/s` — `SharedWishRow`»;
// research.md R-17; S-10; ADR-008, C24). Компонент: `<SharedWishRow wish={SharedWish} />` — элемент
// списка `<li>`. Описание свёрнуто: до раскрытия текста описания в разметке нет или он внутри
// элемента с `hidden`. Данные вымышленные (C14).

const FULL: SharedWish = sharedWishSchema.parse({
  id: '00000000-0000-4000-8000-000000000701',
  title: 'Наушники',
  description: 'Беспроводные, чёрные, с шумоподавлением',
  url: 'https://shop.example.test/item/1',
  price: '12990.00',
  currency: 'RUB',
  imageUrl: 'https://img.example.test/1.jpg',
  store: 'Магазин электроники',
});

const BARE: SharedWish = sharedWishSchema.parse({
  id: '00000000-0000-4000-8000-000000000702',
  title: 'Что-нибудь к чаю',
  description: null,
  url: null,
  price: null,
  currency: null,
  imageUrl: null,
  store: null,
});

function renderRow(wish: SharedWish) {
  return render(
    <MemoryRouter>
      <ul>
        <SharedWishRow wish={wish} />
      </ul>
    </MemoryRouter>,
  );
}

function row(): HTMLElement {
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(1);
  return items[0] as HTMLElement;
}

// Ожидаемый вывод `Price` (F2, R-7).
function formattedPrice(language: string, price: string, currency: string): string {
  const digits = new Intl.NumberFormat(language, {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits;
  return visibleText(
    new Intl.NumberFormat(language, {
      style: 'currency',
      currency,
      minimumFractionDigits: Math.min(digits ?? 2, 2),
      maximumFractionDigits: 2,
    }).format(price as `${number}`),
  );
}

// Описание показано: элемент с полным текстом есть и не внутри `[hidden]` или `aria-hidden`.
function descriptionShown(description: string): boolean {
  return Array.from(row().querySelectorAll<HTMLElement>('*')).some(
    (element) =>
      element.textContent === description &&
      element.closest('[hidden]') === null &&
      element.closest('[aria-hidden="true"]') === null,
  );
}

describe('SharedWishRow', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F5 T023 FR-011: строка — название, магазин, цена (Price), ссылка (WishUrl)', () => {
    renderRow(FULL);
    const item = row();

    expect(within(item).getByText('Наушники')).toBeDefined();
    expect(within(item).getByText('Магазин электроники')).toBeDefined();
    expect(visibleText(item.textContent)).toContain(formattedPrice('ru', '12990.00', 'RUB'));
    const anchors = Array.from(item.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe(FULL.url);
    expect(anchors[0]?.getAttribute('rel')?.split(/\s+/).sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);
  });

  it('F5 T023 FR-012, C24, ADR-008: картинка — WishImage: loading="lazy", referrerpolicy="no-referrer", alt=""', () => {
    renderRow(FULL);

    const images = row().querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute('src')).toBe(FULL.imageUrl);
    expect(images[0]?.getAttribute('loading')).toBe('lazy');
    expect(images[0]?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(images[0]?.getAttribute('alt')).toBe('');
  });

  it('F5 T023 FR-012, N-UX-06: без картинки — заглушка aria-hidden без внешних ресурсов', () => {
    renderRow(BARE);
    const item = row();

    expect(item.querySelector('img')).toBeNull();
    expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(item.innerHTML).not.toMatch(/url\(|https?:/);
  });

  it('F5 T023 FR-011: без необязательных полей — только название и заглушка; кнопки описания нет, null не выводится', () => {
    renderRow(BARE);
    const item = row();

    expect(visibleText(item.textContent)).toBe('Что-нибудь к чаю');
    expect(within(item).queryAllByRole('button')).toHaveLength(0);
    expect(item.querySelectorAll('a')).toHaveLength(0);
  });

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-011, ✅ Q-60: описание свёрнуто; кнопка shared.wish.showDescription с aria-expanded="false" раскрывает его на месте, затем shared.wish.hideDescription сворачивает (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRow(FULL);
      const description = FULL.description ?? '';

      const show = within(row()).getByRole('button', {
        name: text(language, 'shared.wish.showDescription'),
      });
      expect(show.getAttribute('aria-expanded')).toBe('false');
      expect(descriptionShown(description)).toBe(false);

      fireEvent.click(show);

      const hide = within(row()).getByRole('button', {
        name: text(language, 'shared.wish.hideDescription'),
      });
      expect(hide.getAttribute('aria-expanded')).toBe('true');
      expect(descriptionShown(description)).toBe(true);
      // На месте: та же строка, переходов нет.
      expect(screen.getAllByRole('listitem')).toHaveLength(1);

      fireEvent.click(hide);

      expect(
        within(row())
          .getByRole('button', { name: text(language, 'shared.wish.showDescription') })
          .getAttribute('aria-expanded'),
      ).toBe('false');
      expect(descriptionShown(description)).toBe(false);
    },
  );

  it('F5 T023 FR-011, FR-015: ссылок на /wishes/:wishId и действий изменения нет', () => {
    renderRow(FULL);
    const item = row();

    expect(item.querySelector('a[href^="/wishes"]')).toBeNull();
    expect(item.querySelector('a[href^="/wishlists"]')).toBeNull();
    // Единственная кнопка — раскрытие описания.
    expect(within(item).getAllByRole('button')).toHaveLength(1);
    for (const key of ['wishes.view.edit', 'wishes.view.delete', 'wishlists.view.removeWish']) {
      expect(within(item).queryByRole('button', { name: text('ru', key) })).toBeNull();
      expect(within(item).queryByRole('link', { name: text('ru', key) })).toBeNull();
    }
  });

  it('F5 T023 S-10, R-17: название и описание с U+202E — в <bdi> или с unicode-bidi: isolate', () => {
    const title = '‮Наушники';
    const description = '‮Описание';
    renderRow({ ...FULL, title, description });

    expectBidiIsolated(title, row());
    fireEvent.click(
      within(row()).getByRole('button', { name: text('ru', 'shared.wish.showDescription') }),
    );
    expectBidiIsolated(description, row());
  });
});

// F6 T028 · строка с бронью (specs/010-reservations/research.md, R-12, R-15; spec.md FR-052).
// Интерфейс (реализует T032): `<SharedWishRow wish reservation={ReactNode} />` — слот состояния и
// действия брони; без него строка прежняя (`/s` в US1), её проверяют тесты F5 выше. Кнопки строки
// с настоящим `WishReservation` — `WishReservation.test.tsx`.
describe('F6 T028 SharedWishRow: слот брони', () => {
  const ACTION = 'действие брони';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each<[string, SharedWish, string[]]>([
    ['без описания', BARE, [ACTION]],
    ['с описанием', FULL, [text('ru', 'shared.wish.showDescription'), ACTION]],
  ])(
    'F6 T028 R-15: %s — слот внутри строки один раз; кнопки — точно по имени',
    (_title, wish, names) => {
      render(
        <MemoryRouter>
          <ul>
            <SharedWishRow wish={wish} reservation={<button type="button">{ACTION}</button>} />
          </ul>
        </MemoryRouter>,
      );

      const buttons = within(row()).getAllByRole('button');
      expect(buttons.map((button) => button.textContent).sort()).toEqual([...names].sort());
      expect(within(row()).getByText(wish.title)).toBeDefined();
    },
  );
});

// F9 T044 · подаренное желание в строке получателя (specs/011-gift-history/spec.md US4.4, FR-017,
// FR-047). Реализует T046.
describe('F9 T044 SharedWishRow: подарено', () => {
  it.each(['ru', 'en'] as const)(
    'F9 T044 US4.4, FR-017: «Подарено:» с именем — текстом рядом с прежними полями; картинка на месте, действий брони нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWithProviders(
        <ul>
          <SharedWishRow
            wish={FULL}
            reservation={
              <WishReservation
                wish={FULL}
                reservation={gifted(takenByMember(FULL.id, 'Борис'))}
                onAnnounce={() => {}}
              />
            }
          />
        </ul>,
      );

      const shown = visibleText(row().textContent);
      expect(shown).toContain(`${text(language, 'history.giftedBy')} Борис`);
      expect(shown).not.toContain(text(language, 'reservations.taken'));
      expect(shown).toContain(FULL.title);
      expect(shown).toContain(FULL.store);
      expect(row().querySelectorAll('img')).toHaveLength(1);
      expect(
        within(row())
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual([text(language, 'shared.wish.showDescription')]);
    },
  );
});
