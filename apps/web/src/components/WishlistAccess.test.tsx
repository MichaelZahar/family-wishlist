import {
  membersResponseSchema,
  wishlistAccessSchema,
  type Me,
  type MembersResponse,
  type WishlistAccess as WishlistAccessData,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import i18n from '../i18n';
import { expectBidiIsolated, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import { jsonResponse, makeMe, renderWithProviders } from '../test/render';
import { WishlistAccess } from './WishlistAccess';

// F5 T022 · User Story 1, блок «Доступ» на странице вишлиста, часть получателей: L-11
// `GET /api/wishlists/:wishlistId/access`, E-4 `GET /api/family/members`, L-12
// `POST /api/wishlists/:wishlistId/shares` (FR-001, FR-002; contracts/api.md, «Страницы web»,
// «Ключи i18n»; research.md R-8, R-17; S-10). Компонент: `<WishlistAccess wishlistId={…} />`;
// владелец — текущий пользователь (E-2 `GET /api/me`). Отзыв доступа и ссылка — US3, US4.
// Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000601';
const ACCESS_PATH = `/api/wishlists/${WISHLIST_ID}/access`;
const SHARES_PATH = `/api/wishlists/${WISHLIST_ID}/shares`;
const ACCESS_KEY = ['wishlists', WISHLIST_ID, 'access'] as const;
const WISHLISTS_KEY = ['wishlists'] as const;

const ME: Me = makeMe({ role: 'member' });
const BORIS = '00000000-0000-4000-8000-000000000612';
const VERA = '00000000-0000-4000-8000-000000000613';
const GLEB = '00000000-0000-4000-8000-000000000614';

// E-4: все взрослые семьи, включая владельца (текущего пользователя).
const MEMBERS: MembersResponse = membersResponseSchema.parse({
  members: [
    { profileId: ME.profile.id, displayName: ME.profile.displayName, role: 'member' },
    { profileId: BORIS, displayName: 'Борис', role: 'admin' },
    { profileId: VERA, displayName: 'Вера', role: 'member' },
    { profileId: GLEB, displayName: 'Глеб', role: 'member' },
  ],
});

function nameOf(profileId: string): string {
  return MEMBERS.members.find((member) => member.profileId === profileId)?.displayName ?? '';
}

// Состояние доступа меняется L-12: перезапрос L-11 видит новых получателей.
function renderBlock(options: { recipients?: string[]; members?: MembersResponse } = {}) {
  const recipients = [...(options.recipients ?? [])];
  const access = (): WishlistAccessData =>
    wishlistAccessSchema.parse({
      recipients: recipients.map((profileId) => ({ profileId, displayName: nameOf(profileId) })),
      link: { active: false },
    });
  return renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
    me: ME,
    handlers: {
      [`GET ${ACCESS_PATH}`]: () => jsonResponse(200, access()),
      'GET /api/family/members': () => jsonResponse(200, options.members ?? MEMBERS),
      [`POST ${SHARES_PATH}`]: (init) => {
        const body = JSON.parse(init?.body as string) as { profileIds: string[] };
        for (const id of body.profileIds) if (!recipients.includes(id)) recipients.push(id);
        return new Response(null, { status: 204 });
      },
    },
  });
}

function checkbox(name: string): HTMLInputElement {
  const box = screen.getByRole('checkbox', { name });
  expect(box).toBeInstanceOf(HTMLInputElement);
  return box as HTMLInputElement;
}

// Флажки — ровно участники `names`, у каждого доступное имя — отображаемое имя.
function expectCandidates(names: string[]): void {
  expect(screen.queryAllByRole('checkbox')).toHaveLength(names.length);
  for (const name of names) checkbox(name);
}

// Ключ запроса покрыт инвалидацией: префикс ключа вызова совпадает, `exact` не задан.
function invalidates(spy: MockInstance<QueryClient['invalidateQueries']>, key: QueryKey): boolean {
  return spy.mock.calls.some(([filters]) => {
    const options: { queryKey?: QueryKey; exact?: boolean } = filters ?? {};
    const prefix = options.queryKey ?? [];
    if (options.exact && prefix.length !== key.length) return false;
    return prefix.every((part, index) => JSON.stringify(part) === JSON.stringify(key[index]));
  });
}

describe('WishlistAccess: получатели', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T022 FR-002: заголовок wishlists.access.title; получатели из L-11 — отображаемые имена (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderBlock({ recipients: [BORIS, VERA] });

      expect(
        await screen.findByRole('heading', { name: text(language, 'wishlists.access.title') }),
      ).toBeDefined();
      expect(await screen.findByText('Борис')).toBeDefined();
      expect(screen.getByText('Вера')).toBeDefined();
      expect(screen.queryByText(text(language, 'wishlists.access.noRecipients'))).toBeNull();
      expect(requestsTo(fetchMock, 'GET', ACCESS_PATH)).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F5 T022 FR-002: получателей нет — wishlists.access.noRecipients (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderBlock();

      expect(
        await screen.findByText(text(language, 'wishlists.access.noRecipients')),
      ).toBeDefined();
    },
  );

  it('F5 T022 FR-002, R-8: флажки с подписью — участники E-4 без владельца и текущих получателей', async () => {
    const { fetchMock } = renderBlock({ recipients: [BORIS] });

    await waitFor(() => {
      expectCandidates(['Вера', 'Глеб']);
    });
    expect(screen.queryByRole('checkbox', { name: ME.profile.displayName })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Борис' })).toBeNull();
    expect(checkbox('Вера').checked).toBe(false);
    expect(checkbox('Глеб').checked).toBe(false);
    expect(requestsTo(fetchMock, 'GET', '/api/family/members')).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    'F5 T022 FR-002, «Страницы web»: кандидатов нет — wishlists.access.noCandidates, флажков нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderBlock({ recipients: [BORIS, VERA, GLEB] });

      expect(
        await screen.findByText(text(language, 'wishlists.access.noCandidates')),
      ).toBeDefined();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    },
  );

  it('F5 T022 FR-002: в семье только владелец — wishlists.access.noCandidates', async () => {
    renderBlock({
      members: membersResponseSchema.parse({ members: [MEMBERS.members[0]] }),
    });

    expect(await screen.findByText(text('ru', 'wishlists.access.noCandidates'))).toBeDefined();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it("F5 T022 AC-1, FR-001, R-17: «Открыть» отправляет один L-12 с отмеченными profileIds; инвалидация ['wishlists'] и ['wishlists', id, 'access']; новые получатели в списке", async () => {
    const { fetchMock, queryClient } = renderBlock({ recipients: [BORIS] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(() => {
      expectCandidates(['Вера', 'Глеб']);
    });

    fireEvent.click(checkbox('Вера'));
    await waitFor(() => {
      expect(checkbox('Вера').checked).toBe(true);
    });
    fireEvent.click(checkbox('Глеб'));
    await waitFor(() => {
      expect(checkbox('Глеб').checked).toBe(true);
    });
    expect(writeRequests(fetchMock)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishlists.access.open') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', SHARES_PATH)).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', SHARES_PATH)[0]);
    expect(Object.keys(body)).toEqual(['profileIds']);
    expect([...(body.profileIds as string[])].sort()).toEqual([VERA, GLEB].sort());
    expect(writeRequests(fetchMock)).toEqual([`POST ${SHARES_PATH}`]);
    await waitFor(() => {
      expect(invalidates(invalidate, WISHLISTS_KEY)).toBe(true);
      expect(invalidates(invalidate, ACCESS_KEY)).toBe(true);
    });
    // Перезапрос L-11: открытые участники — среди получателей, флажков больше нет.
    await waitFor(() => {
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });
    expect(screen.getByText('Вера')).toBeDefined();
    expect(screen.getByText('Глеб')).toBeDefined();
  });

  it('F5 T022 FR-001: отмечен один участник — L-12 только с ним', async () => {
    const { fetchMock } = renderBlock();
    await waitFor(() => {
      expectCandidates(['Борис', 'Вера', 'Глеб']);
    });

    fireEvent.click(checkbox('Глеб'));
    await waitFor(() => {
      expect(checkbox('Глеб').checked).toBe(true);
    });
    fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishlists.access.open') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', SHARES_PATH)).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'POST', SHARES_PATH)[0])).toEqual({ profileIds: [GLEB] });
  });

  it('F5 T022 S-10, R-17: имя получателя с U+202E — в <bdi> или с unicode-bidi: isolate', async () => {
    const spoofed = '‮Алиса';
    const members = membersResponseSchema.parse({
      members: [
        ...MEMBERS.members,
        { profileId: '00000000-0000-4000-8000-000000000615', displayName: spoofed, role: 'member' },
      ],
    });
    renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
      me: ME,
      handlers: {
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, {
            recipients: [
              { profileId: '00000000-0000-4000-8000-000000000615', displayName: spoofed },
            ],
            link: { active: false },
          }),
        'GET /api/family/members': () => jsonResponse(200, members),
      },
    });

    await screen.findByText(spoofed);
    expectBidiIsolated(spoofed);
  });
});
