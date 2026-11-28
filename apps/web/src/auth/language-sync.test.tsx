import type { Me } from '@family-wishlist/shared';
import { act, screen, waitFor } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { text, type Language } from '../test/page';
import { errorResponse, makeMe, renderWithProviders, type FetchHandlers } from '../test/render';
import { meQueryKey } from './use-me';

// T066 · User Story 5: язык интерфейса следует за профилем (FR-028, AC-10), у гостя — за браузером
// (FR-029, N-UX-04). Данные вымышленные (C14).

// Интерфейс модуля `apps/web/src/auth/language-sync.ts` (T068): хук без аргументов читает `useMe()`
// и приводит язык i18n к `profile.language`; без сессии — к языку браузера (`detectLanguage()`).
interface LanguageSyncModule {
  useLanguageSync: () => void;
}

// Модуль создаётся в T068: путь не литерал, чтобы до реализации падали тесты, а не typecheck.
const MODULE_PATH = './language-sync';

async function loadModule(): Promise<LanguageSyncModule> {
  const loaded = (await import(/* @vite-ignore */ MODULE_PATH)) as Partial<LanguageSyncModule>;
  expect(loaded.useLanguageSync, 'language-sync.ts экспортирует useLanguageSync').toBeTypeOf(
    'function',
  );
  return loaded as LanguageSyncModule;
}

function meWithLanguage(language: Language): Me {
  const me = makeMe();
  return { ...me, profile: { ...me.profile, language } };
}

interface RenderOptions {
  me?: Me | null;
  handlers?: FetchHandlers;
}

async function renderSync({ me = null, handlers = {} }: RenderOptions = {}) {
  const { useLanguageSync } = await loadModule();
  function Probe() {
    useLanguageSync();
    const { t } = useTranslation();
    return <p data-testid="probe">{t('app.loading')}</p>;
  }
  const changeLanguage = vi.spyOn(i18n, 'changeLanguage');
  const result = renderWithProviders(<Probe />, { me, handlers });
  return { ...result, changeLanguage };
}

function stubBrowserLanguages(languages: readonly string[]): void {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
}

async function expectLanguage(language: Language): Promise<void> {
  await waitFor(() => {
    expect(i18n.language).toBe(language);
  });
  expect(document.documentElement.lang).toBe(language);
  await waitFor(() => {
    expect(screen.getByTestId('probe').textContent).toBe(text(language, 'app.loading'));
  });
}

// Очередь микрозадач и эффектов React отработала.
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('useLanguageSync', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['ru', 'en'],
    ['en', 'ru'],
  ] as const)(
    'T066, AC-10, US5-1, FR-028: интерфейс на %s, профиль на %s — после загрузки Me вызван i18n.changeLanguage(profile.language)',
    async (initial, profile) => {
      await i18n.changeLanguage(initial);
      const { changeLanguage, fetchMock } = await renderSync({ me: meWithLanguage(profile) });

      await expectLanguage(profile);
      expect(changeLanguage).toHaveBeenCalledWith(profile);
      // Синхронизация только читает `Me`: профиль она не меняет.
      expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(
        true,
      );
    },
  );

  it.each(['ru', 'en'] as const)(
    'T066, FR-028: язык интерфейса уже равен языку профиля (%s) — язык не меняется',
    async (language) => {
      await i18n.changeLanguage(language);
      stubBrowserLanguages(language === 'ru' ? ['en-US'] : ['ru-RU']);
      const { changeLanguage, queryClient } = await renderSync({ me: meWithLanguage(language) });

      await waitFor(() => {
        expect(queryClient.getQueryData(meQueryKey)).toBeTruthy();
      });
      await settle();
      await expectLanguage(language);
      // Язык браузера на вошедшего пользователя не влияет.
      for (const [requested] of changeLanguage.mock.calls) expect(requested).toBe(language);
    },
  );

  it('T066: пока запрос Me идёт, язык не меняется', async () => {
    stubBrowserLanguages(['en-US']);
    const { changeLanguage } = await renderSync({
      handlers: { 'GET /api/me': () => new Promise<Response>(() => {}) },
    });

    await settle();
    expect(i18n.language).toBe('ru');
    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it('T066: ошибка запроса Me язык не меняет', async () => {
    stubBrowserLanguages(['en-US']);
    const { changeLanguage, queryClient } = await renderSync({
      handlers: { 'GET /api/me': () => errorResponse(500, 'INTERNAL_ERROR') },
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('error');
    });
    await settle();
    expect(i18n.language).toBe('ru');
    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it.each([
    ['ru-RU, en-US', ['ru-RU', 'en-US'], 'en', 'ru'],
    ['en-GB', ['en-GB'], 'ru', 'en'],
    ['de-DE, en-US', ['de-DE', 'en-US'], 'ru', 'en'],
    // Язык браузера не поддерживается — `en`.
    ['de-DE, fr-FR', ['de-DE', 'fr-FR'], 'ru', 'en'],
    ['пустой список', [], 'ru', 'en'],
  ] as const)(
    'T066, US5-3, FR-029, N-UX-04: без сессии при языках браузера [%s] интерфейс с %s переходит на %s',
    async (_name, browser, initial, expected) => {
      await i18n.changeLanguage(initial);
      stubBrowserLanguages(browser);
      const { queryClient } = await renderSync({ me: null });

      await waitFor(() => {
        expect(queryClient.getQueryData(meQueryKey)).toBeNull();
      });
      await expectLanguage(expected);
    },
  );

  it('T066, US5-1: обновление Me в кэше (сохранение языка в настройках) меняет язык интерфейса', async () => {
    const { queryClient } = await renderSync({ me: meWithLanguage('ru') });
    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey)).toBeTruthy();
    });
    await expectLanguage('ru');

    act(() => {
      queryClient.setQueryData(meQueryKey, meWithLanguage('en'));
    });

    await expectLanguage('en');
  });

  it('T066, FR-029: после выхода (Me → null) язык снова из браузера', async () => {
    stubBrowserLanguages(['ru-RU']);
    await i18n.changeLanguage('ru');
    const { queryClient } = await renderSync({ me: meWithLanguage('en') });
    await expectLanguage('en');

    act(() => {
      queryClient.setQueryData(meQueryKey, null);
    });

    await expectLanguage('ru');
  });
});
