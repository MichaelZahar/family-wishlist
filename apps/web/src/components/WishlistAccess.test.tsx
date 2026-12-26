import {
  membersResponseSchema,
  wishlistAccessSchema,
  type Me,
  type MembersResponse,
  type WishlistAccess as WishlistAccessData,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  familyMembersQueryKey,
  wishlistAccessQueryKey,
  wishlistsQueryKey,
} from '../api/query-keys';
import { meQueryKey } from '../auth/use-me';
import { ProfileRoute } from '../profiles/ProfileRoute';
import i18n from '../i18n';
import {
  expectBidiIsolated,
  expectNoBody,
  expectNotInMarkup,
  expectNotPersisted,
  findButton,
  findDialog,
  findInput,
  jsonBody,
  queryDialog,
  removeClipboard,
  requestsTo,
  stubClipboard,
  text,
  writeRequests,
  type Language,
} from '../test/page';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  MANAGER,
  profileHeaderOf,
  SECOND_CHILD,
} from '../test/profiles';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { settle } from '../test/reminders';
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
// Ключи кэша — константы query-keys.ts своего профиля (F8 R-11, R-13; tasks.md T033).
const ACCESS_KEY = wishlistAccessQueryKey(undefined, WISHLIST_ID);
const WISHLISTS_KEY = wishlistsQueryKey(undefined);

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

function accessSection(language: Language): HTMLElement {
  const heading = screen.getByRole('heading', {
    name: text(language, 'wishlists.access.title'),
  });
  const section = heading.closest('section');
  expect(section, 'блок «Доступ» — <section>').not.toBeNull();
  return section as HTMLElement;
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

  // F14 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F14 FR-044: 429 на L-12 — errors.rateLimited в блоке «Доступ», получатели и отметка прежние; повтор отправляет тот же выбор, сообщения нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const recipients = [BORIS];
      let limited = true;
      const { fetchMock } = renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
        me: ME,
        handlers: {
          [`GET ${ACCESS_PATH}`]: () =>
            jsonResponse(200, {
              recipients: recipients.map((id) => ({ profileId: id, displayName: nameOf(id) })),
              link: { active: false },
            }),
          'GET /api/family/members': () => jsonResponse(200, MEMBERS),
          [`POST ${SHARES_PATH}`]: () => {
            if (limited) return errorResponse(429, 'RATE_LIMITED');
            recipients.push(VERA);
            return new Response(null, { status: 204 });
          },
        },
      });
      await waitFor(() => {
        expectCandidates(['Вера', 'Глеб']);
      });
      fireEvent.click(checkbox('Вера'));
      const openButton = () =>
        screen.getByRole<HTMLButtonElement>('button', {
          name: text(language, 'wishlists.access.open'),
        });

      fireEvent.click(openButton());

      const message = await screen.findByText(text(language, 'errors.rateLimited'));
      expect(message.closest('[role="alert"]')).not.toBeNull();
      expect(accessSection(language).contains(message)).toBe(true);
      await waitFor(() => {
        expect(openButton().disabled).toBe(false);
      });
      expectCandidates(['Вера', 'Глеб']);
      expect(checkbox('Вера').checked).toBe(true);
      expect(checkbox('Глеб').checked).toBe(false);
      expect(
        screen.getAllByRole('button', { name: text(language, 'wishlists.access.revoke') }),
      ).toHaveLength(1);

      limited = false;
      fireEvent.click(openButton());

      await waitFor(() => {
        expectCandidates(['Глеб']);
      });
      expect(
        requestsTo(fetchMock, 'POST', SHARES_PATH).map((request) => jsonBody(request)),
      ).toEqual([{ profileIds: [VERA] }, { profileIds: [VERA] }]);
      expect(screen.queryByText(text(language, 'errors.rateLimited'))).toBeNull();
    },
  );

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

  // RV-6 (финальное ревью T076): владелец — текущий пользователь из E-2. E-2 упал — владелец
  // неизвестен и не должен попасть в кандидаты (FR-002, «Страницы web»: «без владельца»).
  it('F5 T076 RV-6, FR-002: E-2 GET /api/me отвечает 500 — флажка владельца среди кандидатов нет', async () => {
    const { queryClient } = renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
      me: ME,
      handlers: {
        'GET /api/me': () => errorResponse(500, 'INTERNAL_ERROR'),
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, { recipients: [], link: { active: false } }),
        'GET /api/family/members': () => jsonResponse(200, MEMBERS),
      },
    });

    // Все три запроса завершены: E-2 — ошибкой, L-11 и E-4 — успешно.
    await waitFor(() => {
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('error');
      expect(queryClient.getQueryState(familyMembersQueryKey)?.status).toBe('success');
      expect(queryClient.getQueryState([...ACCESS_KEY])?.status).toBe('success');
    });
    await screen.findByText(text('ru', 'wishlists.access.noRecipients'));

    expect(screen.queryByRole('checkbox', { name: ME.profile.displayName })).toBeNull();
    expect(screen.queryByText(ME.profile.displayName)).toBeNull();
  });
});

// F5 T046 · User Story 3 (сценарий 2), блок ссылки в «Доступе»: L-14
// `POST /api/wishlists/:wishlistId/link`, L-15 `DELETE /api/wishlists/:wishlistId/link`
// (FR-017, FR-020, FR-021; contracts/api.md, «Страницы web», «Ключи i18n» `wishlists.access.link.*`;
// research.md R-9, R-15, R-17; ✅ Q-56, ✅ S-8, S-11). Ссылки нет — «Выпустить ссылку» без
// подтверждения; ссылка активна — «Новая ссылка» и «Отозвать ссылку» через `ConfirmDialog`. Ответ
// L-14 показывается один раз в `SecretLinkPanel` и не остаётся в кэше запросов и мутаций.
// Токен — фиктивный формат R-4 (C14).
describe('WishlistAccess: ссылка для гостя', () => {
  const LINK_PATH = `/api/wishlists/${WISHLIST_ID}/link`;
  const ORIGIN = 'https://app.example.test';
  const TOKEN_1 = 'fake-guest-token-DDDDDDDDDDDDDDDDDDDDDDDDDD';
  const TOKEN_2 = 'fake-guest-token-EEEEEEEEEEEEEEEEEEEEEEEEEE';
  const URL_1 = `${ORIGIN}/s#${TOKEN_1}`;
  const URL_2 = `${ORIGIN}/s#${TOKEN_2}`;

  function link(key: string): string {
    return text('ru', `wishlists.access.link.${key}`);
  }

  // Состояние ссылки меняется L-14 и L-15: перезапрос L-11 видит новое `link.active`.
  function renderLinkBlock(
    options: { active?: boolean; issue?: (call: number) => Response; urls?: string[] } = {},
  ) {
    let active = options.active ?? false;
    let issued = 0;
    const urls = options.urls ?? [URL_1, URL_2];
    const result = renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
      me: ME,
      handlers: {
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, wishlistAccessSchema.parse({ recipients: [], link: { active } })),
        'GET /api/family/members': () => jsonResponse(200, MEMBERS),
        [`POST ${LINK_PATH}`]: () => {
          issued += 1;
          const custom = options.issue?.(issued);
          if (custom) return custom;
          active = true;
          return jsonResponse(201, { url: urls[issued - 1] ?? URL_2 });
        },
        [`DELETE ${LINK_PATH}`]: () => {
          active = false;
          return new Response(null, { status: 204 });
        },
      },
    });
    return result;
  }

  function linkField(): HTMLInputElement | null {
    const field = screen.queryByLabelText(link('panelLink'));
    return field instanceof HTMLInputElement ? field : null;
  }

  // Секрет не остаётся ни в кэше запросов, ни в кэше мутаций (S-11).
  function expectNotCached(secret: string, queryClient: QueryClient): void {
    expectNotPersisted(secret, queryClient);
    const mutations = queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state));
    expect(mutations.join('\n')).not.toContain(secret);
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
    stubClipboard();
  });

  afterEach(() => {
    removeClipboard();
  });

  it.each(['ru', 'en'] as const)(
    'F5 T046 FR-016, «Ключи i18n»: ссылки нет — заголовок link.title, текст link.none и «Выпустить ссылку»; «Новой ссылки» и «Отозвать ссылку» нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLinkBlock();

      expect(await screen.findByText(text(language, 'wishlists.access.link.none'))).toBeDefined();
      expect(
        screen.getByRole('heading', { name: text(language, 'wishlists.access.link.title') }),
      ).toBeDefined();
      expect(
        screen.getByRole('button', { name: text(language, 'wishlists.access.link.issue') }),
      ).toBeDefined();
      for (const key of ['reissue', 'revoke']) {
        expect(
          screen.queryByRole('button', { name: text(language, `wishlists.access.link.${key}`) }),
        ).toBeNull();
      }
      expect(screen.queryByText(text(language, 'wishlists.access.link.active'))).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T046 FR-016, FR-017, SC-001, ✅ Q-56: «Выпустить ссылку» без подтверждения — один POST L-14 без тела; SecretLinkPanel со ссылкой и «Копировать»', async () => {
    expect(TOKEN_1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const clipboard = stubClipboard();
    const { fetchMock } = renderLinkBlock();

    fireEvent.click(await findButton(link('issue')));

    expect(queryDialog()).toBeNull();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', LINK_PATH)).toHaveLength(1);
    });
    expectNoBody(requestsTo(fetchMock, 'POST', LINK_PATH)[0]);
    expect(writeRequests(fetchMock)).toEqual([`POST ${LINK_PATH}`]);

    expect(await screen.findByRole('heading', { name: link('panelTitle') })).toBeDefined();
    const field = await findInput(link('panelLink'));
    expect(field.value).toBe(URL_1);
    expect(field.readOnly).toBe(true);
    expect(screen.getByText(link('panelHint'))).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: link('copy') }));
    await waitFor(() => {
      expect(clipboard).toHaveBeenCalledWith(URL_1);
    });
    expect(await screen.findByText(link('copied'))).toBeDefined();
  });

  it('F5 T046 FR-017, S-11, R-15: закрытие панели — ссылка больше не показывается; адреса нет в QueryCache, MutationCache, хранилищах и разметке; после перезапроса — link.active', async () => {
    const { queryClient } = renderLinkBlock();

    fireEvent.click(await findButton(link('issue')));
    expect((await findInput(link('panelLink'))).value).toBe(URL_1);

    fireEvent.click(screen.getByRole('button', { name: link('close') }));

    await waitFor(() => {
      expect(linkField()).toBeNull();
    });
    expect(await screen.findByText(link('active'))).toBeDefined();
    await waitFor(() => {
      expectNotCached(TOKEN_1, queryClient);
    });
    expectNotInMarkup(TOKEN_1);
  });

  it.each(['ru', 'en'] as const)(
    'F5 T046 FR-020, FR-021: ссылка активна — текст link.active, «Новая ссылка» и «Отозвать ссылку»; «Выпустить ссылку» нет; адреса ссылки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLinkBlock({ active: true });

      expect(await screen.findByText(text(language, 'wishlists.access.link.active'))).toBeDefined();
      expect(
        screen.getByRole('button', { name: text(language, 'wishlists.access.link.reissue') }),
      ).toBeDefined();
      expect(
        screen.getByRole('button', { name: text(language, 'wishlists.access.link.revoke') }),
      ).toBeDefined();
      expect(
        screen.queryByRole('button', { name: text(language, 'wishlists.access.link.issue') }),
      ).toBeNull();
      expect(screen.queryByText(text(language, 'wishlists.access.link.none'))).toBeNull();
      expect(linkField()).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each([
    ['reissue', 'reissueConfirmTitle', 'reissueConfirmText', 'reissueCancel'],
    ['revoke', 'revokeConfirmTitle', 'revokeConfirmText', 'revokeCancel'],
  ] as const)(
    'F5 T046 Clarifications, N-UX-02: «%s» открывает ConfirmDialog; «Отмена» — без запроса, диалог закрыт, фокус на кнопке',
    async (action, titleKey, textKey, cancelKey) => {
      const { fetchMock } = renderLinkBlock({ active: true });
      const opener = await findButton(link(action));
      opener.focus();

      fireEvent.click(opener);

      const dialog = await findDialog(link(titleKey));
      expect(dialog.textContent).toContain(link(textKey));
      expect(writeRequests(fetchMock)).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: link(cancelKey) }));

      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: link(action) }));
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(screen.getByText(link('active'))).toBeDefined();
    },
  );

  it('F5 T046 FR-020, R-9: подтверждение «Новой ссылки» — один POST L-14; новая панель с новой ссылкой', async () => {
    const { fetchMock } = renderLinkBlock({ active: true, urls: [URL_2] });

    fireEvent.click(await findButton(link('reissue')));
    await findDialog(link('reissueConfirmTitle'));
    fireEvent.click(screen.getByRole('button', { name: link('reissueConfirm') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', LINK_PATH)).toHaveLength(1);
    });
    expectNoBody(requestsTo(fetchMock, 'POST', LINK_PATH)[0]);
    expect(writeRequests(fetchMock)).toEqual([`POST ${LINK_PATH}`]);
    expect((await findInput(link('panelLink'))).value).toBe(URL_2);
    await waitFor(() => {
      expect(queryDialog()).toBeNull();
    });
  });

  it('F5 T046 FR-017, S-11: выпуск, закрытие панели, «Новая ссылка» — в панели только новая ссылка; после закрытия обоих адресов нет в кэше', async () => {
    const { queryClient } = renderLinkBlock();

    fireEvent.click(await findButton(link('issue')));
    expect((await findInput(link('panelLink'))).value).toBe(URL_1);
    fireEvent.click(screen.getByRole('button', { name: link('close') }));

    fireEvent.click(await findButton(link('reissue')));
    await findDialog(link('reissueConfirmTitle'));
    fireEvent.click(screen.getByRole('button', { name: link('reissueConfirm') }));

    expect((await findInput(link('panelLink'))).value).toBe(URL_2);
    expectNotInMarkup(TOKEN_1);
    fireEvent.click(screen.getByRole('button', { name: link('close') }));

    await waitFor(() => {
      expect(linkField()).toBeNull();
    });
    await waitFor(() => {
      expectNotCached(TOKEN_1, queryClient);
      expectNotCached(TOKEN_2, queryClient);
    });
  });

  it('F5 T046 FR-021: подтверждение отзыва — один DELETE L-15 без тела; затем link.none и «Выпустить ссылку»', async () => {
    const { fetchMock } = renderLinkBlock({ active: true });

    fireEvent.click(await findButton(link('revoke')));
    await findDialog(link('revokeConfirmTitle'));
    fireEvent.click(screen.getByRole('button', { name: link('revokeConfirm') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'DELETE', LINK_PATH)).toHaveLength(1);
    });
    expectNoBody(requestsTo(fetchMock, 'DELETE', LINK_PATH)[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${LINK_PATH}`]);
    expect(await screen.findByText(link('none'))).toBeDefined();
    expect(await findButton(link('issue'))).toBeDefined();
    expect(linkField()).toBeNull();
  });

  // F9 T044: дефект F5, исправляет T046. «Отозвать ссылку» исчезает только после перезапроса L-11.
  it.each([
    ['L-11 отвечает сразу', false],
    ['L-11 отвечает с задержкой', true],
  ])(
    'F9 T044 FR-021 F5, N-UX-02: после подтверждения отзыва ссылки фокус — на «Выпустить ссылку», не на body (%s)',
    async (_title, slow) => {
      const refreshed = Promise.withResolvers<undefined>();
      let active = true;
      renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
        me: ME,
        handlers: {
          [`GET ${ACCESS_PATH}`]: async () => {
            if (slow && !active) await refreshed.promise;
            return jsonResponse(
              200,
              wishlistAccessSchema.parse({ recipients: [], link: { active } }),
            );
          },
          'GET /api/family/members': () => jsonResponse(200, MEMBERS),
          [`DELETE ${LINK_PATH}`]: () => {
            active = false;
            return new Response(null, { status: 204 });
          },
        },
      });
      const opener = await findButton(link('revoke'));
      opener.focus();
      fireEvent.click(opener);
      const submit = within(await findDialog(link('revokeConfirmTitle'))).getByRole('button', {
        name: link('revokeConfirm'),
      });
      submit.focus();
      fireEvent.click(submit);
      await settle();
      refreshed.resolve(undefined);

      const issue = await findButton(link('issue'));
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
        expect(document.activeElement).toBe(issue);
      });
      await settle();
      expect(document.activeElement).toBe(issue);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F5 T046 ✅ S-8, R-13: 429 L-14 — errors.rateLimited в блоке «Доступ», панели ссылки нет, «Ссылка активна» не меняется (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLinkBlock({
        active: true,
        issue: () => errorResponse(429, 'RATE_LIMITED'),
      });

      fireEvent.click(await findButton(text(language, 'wishlists.access.link.reissue')));
      await findDialog(text(language, 'wishlists.access.link.reissueConfirmTitle'));
      fireEvent.click(
        screen.getByRole('button', {
          name: text(language, 'wishlists.access.link.reissueConfirm'),
        }),
      );

      const message = await screen.findByText(text(language, 'errors.rateLimited'));
      expect(message.closest('[role="alert"]')).not.toBeNull();
      expect(accessSection(language).contains(message)).toBe(true);
      expect(requestsTo(fetchMock, 'POST', LINK_PATH)).toHaveLength(1);
      expect(screen.queryByLabelText(text(language, 'wishlists.access.link.panelLink'))).toBeNull();
      expect(screen.getByText(text(language, 'wishlists.access.link.active'))).toBeDefined();
      expect(
        screen.getByRole('button', { name: text(language, 'wishlists.access.link.reissue') }),
      ).toBeDefined();
    },
  );

  it('F5 T046 ✅ S-8: 429 при первом выпуске — errors.rateLimited, панели нет, link.none остаётся', async () => {
    renderLinkBlock({ issue: () => errorResponse(429, 'RATE_LIMITED') });

    fireEvent.click(await findButton(link('issue')));

    const message = await screen.findByText(text('ru', 'errors.rateLimited'));
    expect(accessSection('ru').contains(message)).toBe(true);
    expect(linkField()).toBeNull();
    expect(screen.getByText(link('none'))).toBeDefined();
  });

  it("F5 T046 R-17: после L-14 инвалидируются ['wishlists'] и ['wishlists', id, 'access']", async () => {
    const { fetchMock, queryClient } = renderLinkBlock();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(await findButton(link('issue')));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', LINK_PATH)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(invalidates(invalidate, WISHLISTS_KEY)).toBe(true);
      expect(invalidates(invalidate, ACCESS_KEY)).toBe(true);
    });
  });

  it("F5 T046 R-17: после L-15 инвалидируются ['wishlists'] и ['wishlists', id, 'access']", async () => {
    const { fetchMock, queryClient } = renderLinkBlock({ active: true });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(await findButton(link('revoke')));
    await findDialog(link('revokeConfirmTitle'));
    fireEvent.click(screen.getByRole('button', { name: link('revokeConfirm') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'DELETE', LINK_PATH)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(invalidates(invalidate, WISHLISTS_KEY)).toBe(true);
      expect(invalidates(invalidate, ACCESS_KEY)).toBe(true);
    });
  });
});

// F5 T054 · User Story 4 (сценарий 1), «Отозвать доступ» в блоке «Доступ»: L-13
// `DELETE /api/wishlists/:wishlistId/shares/:profileId` (FR-006, Clarifications: отзыв доступа —
// без подтверждения; contracts/api.md, «Страницы web», «Ключи i18n» `wishlists.access.revoke`;
// research.md R-8, R-17). Тест падает до T055: кнопки и ключа i18n ещё нет. Данные вымышленные (C14).
describe('WishlistAccess: отзыв доступа', () => {
  function sharePath(profileId: string): string {
    return `${SHARES_PATH}/${profileId}`;
  }

  // Состояние доступа меняется L-13: перезапрос L-11 видит получателей без отозванного.
  // `refuse` — отказ L-13 вместо отзыва, `gate` — L-13 отвечает после него.
  function renderRevokeBlock(
    recipientIds: string[],
    refuse?: () => Response | undefined,
    gate?: Promise<undefined>,
  ) {
    const recipients = [...recipientIds];
    const access = (): WishlistAccessData =>
      wishlistAccessSchema.parse({
        recipients: recipients.map((profileId) => ({ profileId, displayName: nameOf(profileId) })),
        link: { active: false },
      });
    const unshare = (profileId: string) => async () => {
      await gate;
      const refusal = refuse?.();
      if (refusal) return refusal;
      const index = recipients.indexOf(profileId);
      if (index === -1) return errorResponse(404, 'NOT_FOUND');
      recipients.splice(index, 1);
      return new Response(null, { status: 204 });
    };
    return renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} />, {
      me: ME,
      handlers: {
        [`GET ${ACCESS_PATH}`]: () => jsonResponse(200, access()),
        'GET /api/family/members': () => jsonResponse(200, MEMBERS),
        [`DELETE ${sharePath(BORIS)}`]: unshare(BORIS),
        [`DELETE ${sharePath(VERA)}`]: unshare(VERA),
        [`DELETE ${sharePath(GLEB)}`]: unshare(GLEB),
      },
    });
  }

  // Кнопка «Отозвать доступ» строки получателя: ближайший общий предок имени и ровно одной
  // кнопки `wishlists.access.revoke`; имён других получателей в строке нет.
  function revokeButtonOf(name: string, language: Language = 'ru'): HTMLButtonElement {
    const label = text(language, 'wishlists.access.revoke');
    const others = MEMBERS.members
      .map((member) => member.displayName)
      .filter((other) => other !== name);
    let row: HTMLElement | null = screen.getByText(name);
    while (row && within(row).queryAllByRole('button', { name: label }).length === 0) {
      row = row.parentElement;
    }
    expect(row, `у получателя «${name}» нет кнопки «${label}»`).not.toBeNull();
    const buttons = within(row as HTMLElement).getAllByRole('button', { name: label });
    expect(buttons, `строка «${name}» — одна кнопка «${label}»`).toHaveLength(1);
    for (const other of others) {
      expect(within(row as HTMLElement).queryByText(other)).toBeNull();
    }
    expect(buttons[0]).toBeInstanceOf(HTMLButtonElement);
    return buttons[0] as HTMLButtonElement;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T054 FR-006, «Ключи i18n»: у каждого получателя — своя кнопка wishlists.access.revoke; запросов изменения нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRevokeBlock([BORIS, VERA]);

      await screen.findByText('Вера');
      await waitFor(() => {
        expect(
          screen.getAllByRole('button', { name: text(language, 'wishlists.access.revoke') }),
        ).toHaveLength(2);
      });
      revokeButtonOf('Борис', language);
      revokeButtonOf('Вера', language);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T054 FR-006: получателей нет — кнопок wishlists.access.revoke нет', async () => {
    renderRevokeBlock([]);

    expect(await screen.findByText(text('ru', 'wishlists.access.noRecipients'))).toBeDefined();
    expect(
      screen.queryAllByRole('button', { name: text('ru', 'wishlists.access.revoke') }),
    ).toHaveLength(0);
  });

  it("F5 T054 FR-006, Clarifications, AC-4: нажатие без диалога — один DELETE L-13 без тела для этого профиля; инвалидация ['wishlists'] и ['wishlists', id, 'access']; получатель снова в кандидатах, другой получатель остаётся", async () => {
    const { fetchMock, queryClient } = renderRevokeBlock([BORIS, VERA]);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(() => {
      expectCandidates(['Глеб']);
    });

    fireEvent.click(revokeButtonOf('Вера'));

    // Подтверждения нет (Clarifications): запрос уходит сразу.
    expect(queryDialog()).toBeNull();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'DELETE', sharePath(VERA))).toHaveLength(1);
    });
    expect(queryDialog()).toBeNull();
    expectNoBody(requestsTo(fetchMock, 'DELETE', sharePath(VERA))[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${sharePath(VERA)}`]);
    await waitFor(() => {
      expect(invalidates(invalidate, WISHLISTS_KEY)).toBe(true);
      expect(invalidates(invalidate, ACCESS_KEY)).toBe(true);
    });

    // Перезапрос L-11: Вера — снова кандидат с флажком, Борис — получатель с кнопкой.
    await waitFor(() => {
      expectCandidates(['Вера', 'Глеб']);
    });
    expect(checkbox('Вера').checked).toBe(false);
    expect(
      screen.getAllByRole('button', { name: text('ru', 'wishlists.access.revoke') }),
    ).toHaveLength(1);
    revokeButtonOf('Борис');
    expect(requestsTo(fetchMock, 'DELETE', sharePath(BORIS))).toHaveLength(0);
  });

  // F14 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F14 FR-044: 429 на L-13 — errors.rateLimited в блоке «Доступ», получатели и кандидаты прежние; повтор отзывает доступ, сообщения нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      let limited = true;
      const { fetchMock } = renderRevokeBlock([BORIS, VERA], () =>
        limited ? errorResponse(429, 'RATE_LIMITED') : undefined,
      );
      await waitFor(() => {
        expectCandidates(['Глеб']);
      });

      fireEvent.click(revokeButtonOf('Вера', language));

      const message = await screen.findByText(text(language, 'errors.rateLimited'));
      expect(message.closest('[role="alert"]')).not.toBeNull();
      expect(accessSection(language).contains(message)).toBe(true);
      await waitFor(() => {
        expect(revokeButtonOf('Вера', language).disabled).toBe(false);
      });
      revokeButtonOf('Борис', language);
      expectCandidates(['Глеб']);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${sharePath(VERA)}`]);

      limited = false;
      fireEvent.click(revokeButtonOf('Вера', language));

      await waitFor(() => {
        expectCandidates(['Вера', 'Глеб']);
      });
      expect(writeRequests(fetchMock)).toEqual([
        `DELETE ${sharePath(VERA)}`,
        `DELETE ${sharePath(VERA)}`,
      ]);
      expect(screen.queryByText(text(language, 'errors.rateLimited'))).toBeNull();
    },
  );

  // Находка e2e F9 (e2e/history.spec.ts, US1.7): строка исчезает уже после ответа L-13 и перезапроса
  // L-11. `disabled` на время запроса снимает фокус в браузере, но не в jsdom — проверяется атрибут.
  it.each([
    ['последний получатель', [BORIS], 'Борис'],
    ['один из двух', [BORIS, VERA], 'Вера'],
  ])(
    'F9 US1.7, N-UX-02: отзыв доступа с клавиатуры (%s) — на время запроса фокус на кнопке, повтор не уходит; затем фокус на «Кому открыт»',
    async (_case, recipients, name) => {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      const { fetchMock } = renderRevokeBlock(recipients, undefined, promise);
      await screen.findByText(name);
      const button = revokeButtonOf(name);
      button.focus();

      fireEvent.click(button);

      await waitFor(() => {
        expect(button.getAttribute('aria-disabled')).toBe('true');
      });
      expect(button.disabled).toBe(false);
      expect(document.activeElement).toBe(button);
      fireEvent.click(button);
      resolve(undefined);

      await waitFor(() => {
        expect(button.isConnected).toBe(false);
      });
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: text('ru', 'wishlists.access.recipients') }),
      );
      expect(writeRequests(fetchMock)).toHaveLength(1);
    },
  );

  it('F9 US1.7, N-UX-02: фокус, который пользователь увёл с кнопки до ответа L-13, не перехватывается', async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    renderRevokeBlock([BORIS, VERA], undefined, promise);
    await screen.findByText('Вера');
    const button = revokeButtonOf('Вера');
    const other = revokeButtonOf('Борис');

    fireEvent.click(button);
    other.focus();
    resolve(undefined);

    await waitFor(() => {
      expect(button.isConnected).toBe(false);
    });
    await settle();
    expect(document.activeElement).toBe(other);
  });
});

// F8 T045 · User Story 5 (сценарий 5), блок «Доступ» на вишлисте выбранного ребёнка
// (specs/007-child-profiles/research.md, R-7, R-11; spec.md FR-020, D-25; contracts/api.md,
// «Страницы web»). Под `/profiles/:profileId` (`ProfileRoute`) кандидаты — участники E-4 без
// `Me.profile.id` (управляющий) и без текущих получателей; детских профилей среди кандидатов нет.
// На своём вишлисте — как F5: без владельца. Данные вымышленные (C14).
describe('F8 T045 WishlistAccess: вишлист выбранного ребёнка', () => {
  const CHILD_ROUTE = `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`;
  const OWN_ROUTE = `/wishlists/${WISHLIST_ID}`;

  function ProfileRoutes() {
    return (
      <Routes>
        <Route
          path="/wishlists/:wishlistId"
          element={<WishlistAccess wishlistId={WISHLIST_ID} />}
        />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route
            path="wishlists/:wishlistId"
            element={<WishlistAccess wishlistId={WISHLIST_ID} />}
          />
        </Route>
      </Routes>
    );
  }

  // E-4 — взрослые семьи, в том числе управляющий (`MANAGER` = вошедший). CH-1 — два ребёнка
  // управляющего: их имена не должны стать кандидатами.
  function renderChildBlock(route: string, recipientIds: string[]) {
    const recipients = [...recipientIds];
    const handlers: FetchHandlers = {
      [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD),
      [`GET ${ACCESS_PATH}`]: () =>
        jsonResponse(
          200,
          wishlistAccessSchema.parse({
            recipients: recipients.map((profileId) => ({
              profileId,
              displayName: nameOf(profileId),
            })),
            link: { active: false },
          }),
        ),
      'GET /api/family/members': () => jsonResponse(200, MEMBERS),
      [`POST ${SHARES_PATH}`]: (init) => {
        const body = JSON.parse(init?.body as string) as { profileIds: string[] };
        for (const id of body.profileIds) if (!recipients.includes(id)) recipients.push(id);
        return new Response(null, { status: 204 });
      },
    };
    return renderWithProviders(<ProfileRoutes />, { route, me: MANAGER, handlers });
  }

  function expectNoChildCandidates(): void {
    for (const name of [CHILD.displayName, SECOND_CHILD.displayName]) {
      expect(screen.queryByRole('checkbox', { name })).toBeNull();
    }
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T045 FR-020, D-25, US5 сценарий 5: на вишлисте ребёнка кандидаты — E-4 без управляющего (Me.profile.id) и без получателей; детских профилей нет', async () => {
    expect(MANAGER.profile.id).toBe(ME.profile.id);
    const { fetchMock } = renderChildBlock(CHILD_ROUTE, [BORIS]);

    await waitFor(() => {
      expectCandidates(['Вера', 'Глеб']);
    });
    expect(screen.queryByRole('checkbox', { name: MANAGER.profile.displayName })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Борис' })).toBeNull();
    expectNoChildCandidates();
    // L-11 — вишлиста ребёнка: с `X-Profile-Id` ребёнка.
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', ACCESS_PATH)[0])).toBe(CHILD.id);
  });

  it('F8 T045 FR-020, D-25: на вишлисте ребёнка без получателей — все взрослые, кроме управляющего', async () => {
    renderChildBlock(CHILD_ROUTE, []);

    await waitFor(() => {
      expectCandidates(['Борис', 'Вера', 'Глеб']);
    });
    expect(screen.queryByRole('checkbox', { name: MANAGER.profile.displayName })).toBeNull();
    expectNoChildCandidates();
  });

  it('F8 T045 FR-020, D-25: на вишлисте ребёнка в семье только управляющий — wishlists.access.noCandidates', async () => {
    const onlyManager = membersResponseSchema.parse({ members: [MEMBERS.members[0]] });
    renderWithProviders(<ProfileRoutes />, {
      route: CHILD_ROUTE,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD),
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, { recipients: [], link: { active: false } }),
        'GET /api/family/members': () => jsonResponse(200, onlyManager),
      },
    });

    expect(await screen.findByText(text('ru', 'wishlists.access.noCandidates'))).toBeDefined();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('F8 T045 FR-020, R-11: «Открыть» на вишлисте ребёнка — L-12 с X-Profile-Id ребёнка, profileIds без управляющего', async () => {
    const { fetchMock } = renderChildBlock(CHILD_ROUTE, []);
    await waitFor(() => {
      expectCandidates(['Борис', 'Вера', 'Глеб']);
    });

    for (const name of ['Борис', 'Вера', 'Глеб']) {
      fireEvent.click(checkbox(name));
      await waitFor(() => {
        expect(checkbox(name).checked).toBe(true);
      });
    }
    fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishlists.access.open') }));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', SHARES_PATH)).toHaveLength(1);
    });
    const request = requestsTo(fetchMock, 'POST', SHARES_PATH)[0];
    expect(profileHeaderOf(request)).toBe(CHILD.id);
    const body = jsonBody(request);
    expect([...(body.profileIds as string[])].sort()).toEqual([BORIS, VERA, GLEB].sort());
    expect(body.profileIds).not.toContain(MANAGER.profile.id);
  });

  it('F8 T045 FR-011, F5 FR-002: на своём вишлисте — как F5: кандидаты без владельца и получателей, L-11 без X-Profile-Id', async () => {
    const { fetchMock } = renderChildBlock(OWN_ROUTE, [BORIS]);

    await waitFor(() => {
      expectCandidates(['Вера', 'Глеб']);
    });
    expect(screen.queryByRole('checkbox', { name: MANAGER.profile.displayName })).toBeNull();
    expectNoChildCandidates();
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', ACCESS_PATH)[0])).toBeNull();
  });
});

// F8 T052 · FR-043, RK-4 (specs/007-child-profiles/contracts/api.md, «Страницы web», «Ключи i18n»;
// spec.md US6 сценарий 10): на вишлисте выбранного ребёнка с активной ссылкой (L-11
// `link.active: true`) рядом со статусом ссылки — подсказка `wishlists.access.link.childKeptHint`:
// ссылка действует и после смены управляющего, выпущенную прежним стоит перевыпустить или отозвать.
// Без активной ссылки и на своём вишлисте подсказки нет. Данные вымышленные (C14).
describe('F8 T052 WishlistAccess: подсказка о ссылке на вишлисте ребёнка (FR-043, RK-4)', () => {
  const CHILD_ROUTE = `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`;
  const OWN_ROUTE = `/wishlists/${WISHLIST_ID}`;

  function ProfileRoutes() {
    return (
      <Routes>
        <Route
          path="/wishlists/:wishlistId"
          element={<WishlistAccess wishlistId={WISHLIST_ID} />}
        />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route
            path="wishlists/:wishlistId"
            element={<WishlistAccess wishlistId={WISHLIST_ID} />}
          />
        </Route>
      </Routes>
    );
  }

  function renderHintBlock(route: string, active: boolean) {
    return renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD),
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, wishlistAccessSchema.parse({ recipients: [], link: { active } })),
        'GET /api/family/members': () => jsonResponse(200, MEMBERS),
      },
    });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T052 FR-043, C15: ключ wishlists.access.link.childKeptHint есть в ru и en и различается', () => {
    expect(text('ru', 'wishlists.access.link.childKeptHint')).not.toBe(
      text('en', 'wishlists.access.link.childKeptHint'),
    );
  });

  it.each(['ru', 'en'] as const)(
    'F8 T052 FR-043, RK-4, US6 сценарий 10: вишлист ребёнка с активной ссылкой — подсказка childKeptHint рядом со статусом link.active, после него (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderHintBlock(CHILD_ROUTE, true);

      const status = await screen.findByText(text(language, 'wishlists.access.link.active'));
      const hint = await screen.findByText(text(language, 'wishlists.access.link.childKeptHint'));
      // Рядом: общий родитель, подсказка — после статуса.
      expect(hint.parentElement).toBe(status.parentElement);
      expect(status.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(profileHeaderOf(requestsTo(fetchMock, 'GET', ACCESS_PATH)[0])).toBe(CHILD.id);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F8 T052 FR-043: вишлист ребёнка без активной ссылки — link.none, подсказки нет', async () => {
    renderHintBlock(CHILD_ROUTE, false);

    expect(await screen.findByText(text('ru', 'wishlists.access.link.none'))).toBeDefined();
    expect(screen.queryByText(text('ru', 'wishlists.access.link.childKeptHint'))).toBeNull();
  });

  it('F8 T052 FR-043: свой вишлист с активной ссылкой — link.active, подсказки нет', async () => {
    const { fetchMock } = renderHintBlock(OWN_ROUTE, true);

    expect(await screen.findByText(text('ru', 'wishlists.access.link.active'))).toBeDefined();
    expect(screen.queryByText(text('ru', 'wishlists.access.link.childKeptHint'))).toBeNull();
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', ACCESS_PATH)[0])).toBeNull();
  });
});

// F9 T029 · блок «Доступ» архивного вишлиста (specs/011-gift-history/spec.md US1.6, US1.7, FR-028,
// FR-029; contracts/api.md, «Страницы web»). Интерфейс (реализует T031):
// `<WishlistAccess wishlistId archived />`; без `archived` — как прежде. Данные вымышленные (C14).
describe('F9 T029 WishlistAccess: архивный вишлист', () => {
  const REVOKE_PATH = `${SHARES_PATH}/${BORIS}`;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderArchived(initial: string[]) {
    const recipients = [...initial];
    return renderWithProviders(<WishlistAccess wishlistId={WISHLIST_ID} archived />, {
      me: ME,
      handlers: {
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, {
            recipients: recipients.map((profileId) => ({
              profileId,
              displayName: nameOf(profileId),
            })),
            link: { active: false },
          }),
        'GET /api/family/members': () => jsonResponse(200, MEMBERS),
        [`DELETE ${REVOKE_PATH}`]: () => {
          recipients.splice(recipients.indexOf(BORIS), 1);
          return new Response(null, { status: 204 });
        },
      },
    });
  }

  function expectNoOpening(language: Language): void {
    const absent = [
      'wishlists.access.candidates',
      'wishlists.access.open',
      'wishlists.access.noCandidates',
      'wishlists.access.link.title',
      'wishlists.access.link.none',
      'wishlists.access.link.issue',
    ];
    for (const key of absent) expect(screen.queryByText(text(language, key)), key).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  }

  it.each(['ru', 'en'] as const)(
    'F9 T029 US1.6, FR-028: получатели и «Отозвать доступ» есть; открытия участникам и ссылки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderArchived([BORIS, VERA]);

      await screen.findByText('Борис');
      await settle();
      expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
        text(language, 'wishlists.access.revoke'),
        text(language, 'wishlists.access.revoke'),
      ]);
      expectNoOpening(language);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F9 T029 US1.7, FR-029: отзыв доступа в архиве — один L-13; получателей нет — noRecipients, открытие не появилось', async () => {
    const { fetchMock } = renderArchived([BORIS]);

    fireEvent.click(await findButton(text('ru', 'wishlists.access.revoke')));

    expect(await screen.findByText(text('ru', 'wishlists.access.noRecipients'))).toBeDefined();
    await settle();
    expectNoOpening('ru');
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${REVOKE_PATH}`]);
  });
});
