import type { ChildProfile, Me } from '@family-wishlist/shared';
import { screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { expectBidiIsolated, text } from '../test/page';
import {
  CHILD,
  CHILDREN_PATH,
  CHILDREN_ROUTE,
  childrenHandler,
  expectNoProfileLabel,
  findProfileLabel,
  FOREIGN_CHILD,
  MANAGER,
  requestCount,
  SECOND_CHILD,
} from '../test/profiles';
import { makeMe, renderWithProviders, type FetchMock } from '../test/render';
import { ProfileLabel } from './ProfileLabel';
import { ProfileRoute } from './ProfileRoute';

// F8 T032 · метка профиля (specs/007-child-profiles/research.md, R-11, R-17; contracts/api.md,
// «Страницы web», «Ключи i18n»; spec.md FR-009; US2 сценарии 2, 5, 10; решение владельца
// 2026-12-22 — метка только у пользователя, управляющего хотя бы одним детским профилем, I1).
// Данные вымышленные (C14).
//
// Интерфейс (реализует T034): `apps/web/src/profiles/ProfileLabel.tsx` — `ProfileLabel()` без
// свойств. Текст `profiles.label` («Профиль: {{name}}»), имя — после `stripInvisible`, в `<bdi>`;
// не заголовок. Показывается, пока у вошедшего есть управляемые детские профили по CH-1: на
// странице ребёнка — имя ребёнка, на своей странице — имя вошедшего. Без управляемых — ничего.

const PAGE = 'страница';

function Page() {
  return (
    <main>
      <h1>{PAGE}</h1>
      <ProfileLabel />
    </main>
  );
}

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<Page />} />
      <Route path="/profiles/:profileId" element={<ProfileRoute />}>
        <Route path="wishes" element={<Page />} />
      </Route>
    </Routes>
  );
}

function renderLabel(route: string, children: ChildProfile[], me: Me = MANAGER) {
  return renderWithProviders(<TestRoutes />, {
    route,
    me,
    handlers: { [CHILDREN_ROUTE]: childrenHandler(...children) },
  });
}

async function waitForChildren(fetchMock: FetchMock) {
  await screen.findByRole('heading', { level: 1, name: PAGE });
  await waitFor(() => {
    expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThan(0);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe('F8 T032 ProfileLabel (FR-009, R-11, R-17)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F8 T032 FR-039: ключ profiles.label с {{name}} есть в локали %s',
    (language) => {
      expect(text(language, 'profiles.label')).toContain('{{name}}');
    },
  );

  it('F8 T032 US2 сценарий 2: на странице ребёнка — «Профиль: <имя ребёнка>», имя в <bdi>, не заголовок', async () => {
    renderLabel(`/profiles/${CHILD.id}/wishes`, [CHILD, SECOND_CHILD]);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
    expectBidiIsolated(CHILD.displayName);
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });

  it('F8 T032 FR-009: метка второго ребёнка — его имя', async () => {
    renderLabel(`/profiles/${SECOND_CHILD.id}/wishes`, [CHILD, SECOND_CHILD]);

    await findProfileLabel(text('ru', 'profiles.label'), SECOND_CHILD.displayName);
    expect(screen.queryByText(CHILD.displayName)).toBeNull();
  });

  it('F8 T032 FR-009, US2 сценарий 10: управляющий на своей странице — метка с его именем', async () => {
    renderLabel('/wishes', [CHILD]);

    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
  });

  it('F8 T032 FR-009: метка на языке en', async () => {
    await i18n.changeLanguage('en');
    renderLabel(`/profiles/${CHILD.id}/wishes`, [CHILD]);

    await findProfileLabel(text('en', 'profiles.label'), CHILD.displayName);
  });

  it.each<[string, ChildProfile[]]>([
    ['CH-1 пуст', []],
    ['все дети — под управлением другого', [FOREIGN_CHILD]],
  ])(
    'F8 T032 FR-009, US2 сценарий 5, I1: %s — на своей странице метки нет',
    async (_title, children) => {
      const { fetchMock } = renderLabel('/wishes', children);

      await waitForChildren(fetchMock);
      expectNoProfileLabel(text('ru', 'profiles.label'));
      expect(screen.queryByText(MANAGER.profile.displayName)).toBeNull();
    },
  );

  it('F8 T032 FR-009: admin без управляемых детей при детях семьи — метки нет', async () => {
    const admin = makeMe({ role: 'admin' });
    const { fetchMock } = renderLabel('/wishes', [FOREIGN_CHILD], admin);

    await waitForChildren(fetchMock);
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });

  it('F8 T032 F5 R-17: имя ребёнка в метке — после stripInvisible, в <bdi>', async () => {
    const dirty = { ...CHILD, displayName: 'Ма\u202Eш\u200Bа' };
    renderLabel(`/profiles/${CHILD.id}/wishes`, [dirty]);

    await findProfileLabel(text('ru', 'profiles.label'), 'Маша');
    expect(document.body.innerHTML).not.toMatch(/[\u202E\u200B]/);
  });
});
