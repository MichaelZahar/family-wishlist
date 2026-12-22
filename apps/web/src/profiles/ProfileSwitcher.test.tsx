import type { ChildProfile } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { childProfilesQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { text, type Language } from '../test/page';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_PATH,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  FOREIGN_CHILD,
  MANAGER,
  requestCount,
  SECOND_CHILD,
  withName,
} from '../test/profiles';
import { jsonResponse, renderWithProviders, type FetchMock } from '../test/render';
import { ProfileSwitcher } from './ProfileSwitcher';

// F8 T032 · переключатель профиля (specs/007-child-profiles/research.md, R-11, R-17;
// contracts/api.md, «Страницы web», «Ключи i18n»; spec.md FR-008, FR-041, SC-002; US2 сценарии 2,
// 3, 5; Edge Cases — одинаковые имена, E2). Данные вымышленные (C14).
//
// Интерфейс (реализует T034): `apps/web/src/profiles/ProfileSwitcher.tsx` — `ProfileSwitcher()`
// без свойств; выбранный профиль и раздел — из адреса. Нативный `<select>` с подписью
// `profiles.switcher.label`; варианты — свой профиль (`profiles.switcher.own`, «{{name}} (я)») и
// детские профили CH-1 с `manager.profileId` = `Me.profile.id` в порядке CH-1; `value` варианта
// ребёнка — его `id`. Нет управляемых — ничего не рендерит. Выбор ведёт в тот же раздел другого
// профиля: пул, вишлисты, события; с прочих страниц — в пул; свой профиль — адрес без префикса.

function Switcher() {
  return (
    <>
      <ProfileSwitcher />
      <LocationProbe />
    </>
  );
}

function TestRoutes() {
  return (
    <Routes>
      <Route path="*" element={<Switcher />} />
    </Routes>
  );
}

function renderSwitcher(route: string, children: ChildProfile[] = [CHILD, SECOND_CHILD]) {
  return renderWithProviders(<TestRoutes />, {
    route,
    me: MANAGER,
    handlers: { [CHILDREN_ROUTE]: childrenHandler(...children) },
  });
}

async function findSwitcher(language: Language = 'ru'): Promise<HTMLSelectElement> {
  const select = await screen.findByRole('combobox', {
    name: text(language, 'profiles.switcher.label'),
  });
  expect(select).toBeInstanceOf(HTMLSelectElement);
  return select as HTMLSelectElement;
}

function optionTexts(select: HTMLSelectElement): string[] {
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent.trim());
}

function ownOption(select: HTMLSelectElement): HTMLOptionElement {
  const name = withName(text('ru', 'profiles.switcher.own'), MANAGER.profile.displayName);
  const option = within(select).getByRole('option', { name });
  return option as HTMLOptionElement;
}

async function waitForChildren(fetchMock: FetchMock) {
  await waitFor(() => {
    expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThan(0);
  });
  // Ответ CH-1 обработан: следующий такт после ответа.
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe('F8 T032 ProfileSwitcher: варианты (FR-008, R-11)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F8 T032 FR-039: ключи profiles.switcher.label и profiles.switcher.own есть в локали %s',
    (language) => {
      expect(text(language, 'profiles.switcher.label')).not.toBe('');
      expect(text(language, 'profiles.switcher.own')).toContain('{{name}}');
    },
  );

  it.each<[string, ChildProfile[]]>([
    ['CH-1 пуст', []],
    ['все дети — под управлением другого', [FOREIGN_CHILD]],
  ])('F8 T032 FR-008, US2 сценарий 5: %s — переключателя нет', async (_title, children) => {
    const { fetchMock } = renderSwitcher('/wishes', children);

    await waitForChildren(fetchMock);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.querySelector('select')).toBeNull();
  });

  it('F8 T032 FR-008: свой профиль «{{name}} (я)» и управляемые дети в порядке CH-1; дети других управляющих не показаны', async () => {
    renderSwitcher('/wishes', [SECOND_CHILD, FOREIGN_CHILD, CHILD]);

    const select = await findSwitcher();
    expect(optionTexts(select)).toEqual([
      withName(text('ru', 'profiles.switcher.own'), MANAGER.profile.displayName),
      SECOND_CHILD.displayName,
      CHILD.displayName,
    ]);
    expect(within(select).queryByRole('option', { name: FOREIGN_CHILD.displayName })).toBeNull();
  });

  it('F8 T032 FR-008: подпись переключателя — на языке en', async () => {
    await i18n.changeLanguage('en');
    renderSwitcher('/wishes');

    expect(await findSwitcher('en')).toBeDefined();
  });

  it('F8 T032 F5 R-17: имена вариантов — после stripInvisible', async () => {
    renderSwitcher('/wishes', [{ ...CHILD, displayName: 'Ма\u202Eш\u200Bа' }]);

    const select = await findSwitcher();
    expect(optionTexts(select)).toContain('Маша');
    expect(select.innerHTML).not.toMatch(/[\u202E\u200B]/);
  });

  it('F8 T032 FR-041: на своей странице выбран свой профиль; на странице ребёнка — ребёнок', async () => {
    const own = renderSwitcher('/wishlists');
    expect(ownOption(await findSwitcher()).selected).toBe(true);
    own.unmount();

    renderSwitcher(`/profiles/${SECOND_CHILD.id}/wishlists`);
    const select = await findSwitcher();
    expect(select.value).toBe(SECOND_CHILD.id);
    expect(ownOption(select).selected).toBe(false);
  });

  it('F8 T032 Edge Cases E2: два ребёнка с одинаковым именем — два варианта с разными value; выбор каждого ведёт в свой профиль', async () => {
    const twin = { ...SECOND_CHILD, displayName: CHILD.displayName };
    renderSwitcher('/wishes', [CHILD, twin]);

    const select = await findSwitcher();
    const twins = within(select).getAllByRole('option', { name: CHILD.displayName });
    expect(twins).toHaveLength(2);
    expect(twins.map((option) => (option as HTMLOptionElement).value)).toEqual([CHILD.id, twin.id]);

    fireEvent.change(select, { target: { value: twin.id } });
    await waitFor(() => {
      expect(currentPath()).toBe(`/profiles/${twin.id}/wishes`);
    });

    fireEvent.change(await findSwitcher(), { target: { value: CHILD.id } });
    await waitFor(() => {
      expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    });
  });
});

describe('F8 T032 ProfileSwitcher: выбор ведёт в тот же раздел (R-11, SC-002)', () => {
  const WISH_ID = '00000000-0000-4000-8000-000000000b01';
  const WISHLIST_ID = '00000000-0000-4000-8000-000000000b02';
  const EVENT_ID = '00000000-0000-4000-8000-000000000b03';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    ['/wishes', 'wishes'],
    ['/wishes/new', 'wishes'],
    [`/wishes/${WISH_ID}`, 'wishes'],
    [`/wishes/${WISH_ID}/edit`, 'wishes'],
    ['/wishlists', 'wishlists'],
    ['/wishlists/new', 'wishlists'],
    [`/wishlists/${WISHLIST_ID}`, 'wishlists'],
    [`/wishlists/${WISHLIST_ID}/add`, 'wishlists'],
    [`/wishlists/${WISHLIST_ID}/edit`, 'wishlists'],
    ['/events', 'events'],
    ['/events/new', 'events'],
    [`/events/${EVENT_ID}/edit`, 'events'],
    ['/', 'wishes'],
    ['/shared', 'wishes'],
    [`/shared/${WISHLIST_ID}`, 'wishes'],
    ['/settings', 'wishes'],
    ['/invitations', 'wishes'],
  ])('F8 T032 R-11: выбор ребёнка на %s → /profiles/<ребёнок>/%s', async (route, section) => {
    renderSwitcher(route);

    fireEvent.change(await findSwitcher(), { target: { value: CHILD.id } });

    await waitFor(() => {
      expect(currentPath()).toBe(`/profiles/${CHILD.id}/${section}`);
    });
  });

  it.each([
    [`/profiles/${CHILD.id}/wishes/${WISH_ID}`, '/wishes'],
    [`/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}/edit`, '/wishlists'],
    [`/profiles/${CHILD.id}/events/new`, '/events'],
  ])('F8 T032 FR-011: выбор своего профиля на %s → %s без префикса', async (route, target) => {
    renderSwitcher(route);

    const select = await findSwitcher();
    fireEvent.change(select, { target: { value: ownOption(select).value } });

    await waitFor(() => {
      expect(currentPath()).toBe(target);
    });
  });

  it('F8 T032 R-11: выбор другого ребёнка со страницы ребёнка → тот же раздел другого ребёнка', async () => {
    renderSwitcher(`/profiles/${CHILD.id}/events/${EVENT_ID}/edit`);

    fireEvent.change(await findSwitcher(), { target: { value: SECOND_CHILD.id } });

    await waitFor(() => {
      expect(currentPath()).toBe(`/profiles/${SECOND_CHILD.id}/events`);
    });
  });
});

// F8 T052 · US6 сценарий 6 и сценарий 1 (AC-8, FR-016, R-11): после смены управляющего CH-1 отдаёт
// ребёнка с другим `manager.profileId`; после перезапроса CH-1 ребёнок пропадает из переключателя
// прежнего управляющего без перезагрузки и повторного входа. Последний управляемый ребёнок ушёл —
// переключателя нет (FR-008). Данные вымышленные (C14).
describe('F8 T052 ProfileSwitcher: смена управляющего (US6, AC-8)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderWithServer(initial: ChildProfile[]) {
    const state = { children: [...initial] };
    const result = renderWithProviders(<TestRoutes />, {
      route: '/wishes',
      me: MANAGER,
      handlers: { [CHILDREN_ROUTE]: () => jsonResponse(200, { children: state.children }) },
    });
    return { ...result, state };
  }

  function reassigned(child: ChildProfile): ChildProfile {
    return {
      ...child,
      manager: { profileId: FOREIGN_CHILD.manager.profileId, displayName: 'Борис' },
    };
  }

  it('T052 US6 сценарий 1, AC-8, R-11: CH-1 после смены — ребёнок под управлением другого; после перезапроса CH-1 его варианта нет, второй ребёнок на месте', async () => {
    const { queryClient, fetchMock, state } = renderWithServer([CHILD, SECOND_CHILD]);
    const select = await findSwitcher();
    expect(within(select).getByRole('option', { name: CHILD.displayName })).toBeDefined();
    const before = requestCount(fetchMock, 'GET', CHILDREN_PATH);

    state.children = [reassigned(CHILD), SECOND_CHILD];
    await queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });

    await waitFor(() => {
      expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThan(before);
      expect(within(select).queryByRole('option', { name: CHILD.displayName })).toBeNull();
    });
    expect(optionTexts(await findSwitcher())).toEqual([
      withName(text('ru', 'profiles.switcher.own'), MANAGER.profile.displayName),
      SECOND_CHILD.displayName,
    ]);
  });

  it('T052 FR-008, US6 сценарий 1: единственный управляемый ребёнок передан другому — после перезапроса CH-1 переключателя нет', async () => {
    const { queryClient, state } = renderWithServer([CHILD]);
    await findSwitcher();

    state.children = [reassigned(CHILD)];
    await queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });

    await waitFor(() => {
      expect(screen.queryByRole('combobox')).toBeNull();
    });
    expect(document.querySelector('select')).toBeNull();
  });
});
