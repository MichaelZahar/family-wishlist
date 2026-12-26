import type { GiftNote, GiftNoteInput } from '@family-wishlist/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { giftNoteListQueryKey } from '../api/query-keys';
import { GiftIdeas } from '../components/GiftIdeas';
import i18n from '../i18n';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { clear, click, type } from '../test/user';
import { GiftNoteCreatePage } from './GiftNoteCreatePage';
import { GiftNoteEditPage } from './GiftNoteEditPage';
import { GiftNotesPage } from './GiftNotesPage';

// F16 T005, T006: specs/016-gift-notes/spec.md, US1…US3.

const IMAGE = 'https://cdn.example.test/ski.jpg';
const NOTES = 'GET /api/gift-notes';
const RECIPIENTS = 'GET /api/gift-notes/recipients';
const WISHLIST_ID = '00000000-0000-4000-8000-0000000000d1';
const IDEAS = `GET /api/gift-notes/for-wishlist/${WISHLIST_ID}`;

function note(index: number, overrides: Partial<GiftNote> = {}): GiftNote {
  return {
    id: `00000000-0000-4000-8000-0000000000c${index}`,
    title: `Идея ${index}`,
    description: null,
    url: null,
    imageUrl: null,
    recipients: [{ profileId: null, name: 'Оля' }],
    createdAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
}

// Сервер в памяти: список и имена меняются запросами страниц.
function setup(route: string, initial: GiftNote[], extra: FetchHandlers = {}) {
  const state = {
    notes: initial,
    names: [{ id: '00000000-0000-4000-8000-0000000000b1', name: 'Оля' }],
  };
  const saved = (init: RequestInit | undefined, id: string) => {
    const input = JSON.parse(init?.body as string) as GiftNoteInput;
    return note(9, { id, title: input.title });
  };
  const first = initial[0]?.id ?? '';
  const handlers: FetchHandlers = {
    [NOTES]: () => jsonResponse(200, { notes: state.notes }),
    [RECIPIENTS]: () => jsonResponse(200, { members: [], names: state.names }),
    'POST /api/gift-notes': (init) => {
      const created = saved(init, note(9).id);
      state.notes = [created, ...state.notes];
      return jsonResponse(201, created);
    },
    [`PUT /api/gift-notes/${first}`]: (init) => {
      const updated = saved(init, first);
      state.notes = state.notes.map((item) => (item.id === first ? updated : item));
      return jsonResponse(200, updated);
    },
    [`DELETE /api/gift-notes/${first}`]: () => {
      state.notes = state.notes.filter(({ id }) => id !== first);
      return new Response(null, { status: 204 });
    },
    'DELETE /api/gift-notes/names/00000000-0000-4000-8000-0000000000b1': () => {
      state.names = [];
      return new Response(null, { status: 204 });
    },
    ...extra,
  };
  renderWithProviders(
    <Routes>
      <Route path="/gift-notes" element={<GiftNotesPage />} />
      <Route path="/gift-notes/new" element={<GiftNoteCreatePage />} />
      <Route path="/gift-notes/:noteId/edit" element={<GiftNoteEditPage />} />
    </Routes>,
    { route, handlers },
  );
}

const titles = () =>
  screen.queryAllByText(/^(Идея \d|Лыжи|Санки)$/).map((item) => item.textContent);

describe('F16 страницы идей', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('список: поля, получатели в <bdi>, удалённый получатель (Q-153)', async () => {
    setup('/gift-notes', [
      note(1, {
        description: 'Беговые',
        url: 'https://shop.example.test/ski',
        imageUrl: IMAGE,
        recipients: [
          { profileId: null, name: 'Оля' },
          { profileId: null, name: 'Петя' },
        ],
      }),
      note(2, { recipients: [] }),
    ]);
    expect(await screen.findByText('Беговые')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://shop.example.test/ski' })).toBeTruthy();
    expect(
      [...document.querySelectorAll('li img')].map((item) => item.getAttribute('src')),
    ).toEqual([IMAGE]);
    expect(document.querySelectorAll('li .wish-image-placeholder')).toHaveLength(1);
    expect(screen.getByText(/^Кому:/).textContent).toContain('Кому: Оля, Петя');
    expect(screen.getByText('Петя').tagName).toBe('BDI');
    expect(screen.getByText('Получателя больше нет в семье.')).toBeTruthy();
  });

  it('пустой список и ошибка загрузки', async () => {
    setup('/gift-notes', []);
    expect(await screen.findByText(/^Идей пока нет/)).toBeTruthy();
  });

  it('ошибка загрузки списка', async () => {
    setup('/gift-notes', [], { [NOTES]: () => errorResponse(500, 'INTERNAL_ERROR') });
    expect((await screen.findByRole('alert')).textContent).toContain('Что-то пошло не так');
  });

  it('US1.3: новая идея первая в списке', async () => {
    setup('/gift-notes', [note(1)]);
    click(await screen.findByRole('link', { name: 'Записать идею' }));
    type(screen.getByRole('textbox', { name: 'Название' }), 'Лыжи');
    type(screen.getByRole('combobox', { name: 'Кому' }), 'Оля');
    click(screen.getByRole('button', { name: 'Сохранить идею' }));
    await screen.findByText('Лыжи');
    expect(titles()).toEqual(['Лыжи', 'Идея 1']);
  });

  it('US1.5: изменение и удаление с подтверждением', async () => {
    setup('/gift-notes', [note(1), note(2)]);
    click((await screen.findAllByRole('link', { name: 'Изменить' }))[0] as HTMLElement);
    const title = await screen.findByRole('textbox', { name: 'Название' });
    clear(title);
    type(title, 'Санки');
    click(screen.getByRole('button', { name: 'Сохранить идею' }));
    await screen.findByText('Санки');
    expect(titles()).toEqual(['Санки', 'Идея 2']);

    click(screen.getAllByRole('button', { name: 'Удалить' })[0] as HTMLElement);
    const dialog = screen.getByRole('alertdialog', { name: 'Удалить идею?' });
    click(within(dialog).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => {
      expect(titles()).toEqual(['Идея 2']);
    });
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('US1.5: идея уже удалена в другой вкладке — итог тот же; сбой — ошибка, идея на месте', async () => {
    const respond = vi
      .fn<() => Response>()
      .mockReturnValueOnce(errorResponse(500, 'INTERNAL_ERROR'))
      .mockReturnValueOnce(errorResponse(404, 'NOT_FOUND'));
    let gone = false;
    setup('/gift-notes', [note(1)], {
      [NOTES]: () => jsonResponse(200, { notes: gone ? [] : [note(1)] }),
      [`DELETE /api/gift-notes/${note(1).id}`]: respond,
    });
    const confirm = async () => {
      click(await screen.findByRole('button', { name: 'Удалить' }));
      click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить' }));
    };
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toContain('Что-то пошло не так');
    expect(titles()).toEqual(['Идея 1']);
    gone = true;
    await confirm();
    expect(await screen.findByText(/^Идей пока нет/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('US2.7, AC-8: «Забыть» убирает имя, идея не меняется', async () => {
    setup('/gift-notes', [note(1)]);
    click(await screen.findByRole('button', { name: 'Забыть имя Оля' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Запомненные имена' })).toBeNull();
    });
    expect(screen.getByText(/^Кому:/).textContent).toContain('Кому: Оля');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('изменение: идеи нет — сообщение и возврат', async () => {
    setup('/gift-notes/unknown/edit', [note(1)]);
    expect((await screen.findByRole('alert')).textContent).toContain('Идея не найдена');
    expect(screen.getByRole('link', { name: 'Вернуться к идеям' }).getAttribute('href')).toBe(
      '/gift-notes',
    );
  });

  it('US2.7: «Забыть» одно из имён — фокус на заголовке имён', async () => {
    const names = ['Оля', 'Петя'].map((name, index) => ({
      id: `00000000-0000-4000-8000-0000000000b${index + 1}`,
      name,
    }));
    let forgotten = false;
    setup('/gift-notes', [], {
      [RECIPIENTS]: () =>
        jsonResponse(200, { members: [], names: forgotten ? names.slice(1) : names }),
      [`DELETE /api/gift-notes/names/${names[0]?.id ?? ''}`]: () => {
        forgotten = true;
        return new Response(null, { status: 204 });
      },
    });
    click(await screen.findByRole('button', { name: 'Забыть имя Оля' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Запомненные имена' }),
      );
    });
  });

  it('S-1: поздний ответ GN-2 не попадает в список следующей сессии', async () => {
    let respond: ((response: Response) => void) | undefined;
    const { queryClient } = renderWithProviders(<GiftNoteCreatePage />, {
      handlers: {
        [RECIPIENTS]: () => jsonResponse(200, { members: [], names: [] }),
        'POST /api/gift-notes': () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      },
    });
    type(screen.getByRole('textbox', { name: 'Название' }), 'Лыжи');
    type(screen.getByRole('combobox', { name: 'Кому' }), 'Оля');
    click(screen.getByRole('button', { name: 'Сохранить идею' }));
    await waitFor(() => {
      expect(respond).toBeDefined();
    });
    queryClient.setQueryData(giftNoteListQueryKey, { notes: [] });
    respond?.(jsonResponse(201, note(1)));
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });
    expect(queryClient.getQueryData(giftNoteListQueryKey)).toEqual({ notes: [] });
  });

  it('US1.5: форма изменения ждёт свежий список, а не берёт идею из кэша', async () => {
    const stale = note(1);
    let answers = 0;
    setup('/gift-notes', [stale], {
      [NOTES]: () => {
        answers += 1;
        return jsonResponse(200, { notes: [answers === 1 ? stale : note(1, { title: 'Санки' })] });
      },
    });
    click(await screen.findByRole('link', { name: 'Изменить' }));
    const title = await screen.findByRole('textbox', { name: 'Название' });
    expect((title as HTMLInputElement).value).toBe('Санки');
  });
});

describe('F16 T006 блок «Ваши идеи»', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  const render = (respond: () => Response) =>
    renderWithProviders(<GiftIdeas wishlistId={WISHLIST_ID} />, { handlers: { [IDEAS]: respond } });

  it('US3.1, US3.5: все идеи в ряду: картинка или заглушка, название — ссылка, если она есть', async () => {
    render(() =>
      jsonResponse(200, {
        notes: [
          note(1, {
            url: 'https://shop.example.test/ski',
            imageUrl: IMAGE,
            description: 'Беговые',
          }),
          note(2, { url: 'https://shop.example.test/sled' }),
          ...[3, 4, 5].map((index) => note(index)),
        ],
      }),
    );
    const block = await screen.findByRole('region', { name: 'Ваши идеи' });
    const items = within(block).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([1, 2, 3, 4, 5].map((n) => `Идея ${n}`));

    const link = within(block).getByRole('link', { name: 'Идея 1' });
    expect(link.getAttribute('href')).toBe('https://shop.example.test/ski');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(within(block).getAllByRole('link')).toHaveLength(2);

    const images = block.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(items[0]?.contains(images[0] ?? null)).toBe(true);
    expect(images[0]?.getAttribute('src')).toBe(IMAGE);
    expect(images[0]?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(block.querySelectorAll('.wish-image-placeholder')).toHaveLength(4);
    // N-UX-02: ряд прокручивается с клавиатуры.
    expect(within(block).getByRole('group', { name: 'Ваши идеи' }).tabIndex).toBe(0);
  });

  it.each([
    ['идей нет', () => jsonResponse(200, { notes: [] })],
    ['сбой загрузки', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])('US3.2, Edge Cases: %s — блока нет', async (_case, respond) => {
    const { fetchMock, container } = render(respond);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    await Promise.all(fetchMock.mock.results.map(({ value }) => value as Promise<Response>));
    expect(container.innerHTML).toBe('');
  });
});
