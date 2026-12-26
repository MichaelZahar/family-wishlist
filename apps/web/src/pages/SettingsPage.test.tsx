import { displayNameSchema, meSchema, updateMeBodySchema, type Me } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  allRequests,
  deferredResponse,
  fieldErrorText,
  findAlert,
  findButton,
  findInput,
  findStatus,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  jsonBody,
  requestsTo,
  text,
  writeRequests,
  type Language,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { EMAIL_SETTINGS_ROUTE, emailSettingsHandler } from '../test/emails';
import { GOOGLE_STATUS_ROUTE, googleStatusHandler } from '../test/google';
import { SettingsPage } from './SettingsPage';

// T066 · User Story 5, E-3 `PATCH /api/me` (contracts/api.md; research.md, R-11).
// Данные вымышленные (C14).

const LOGIN = 'страница входа';
const ME_PATH = '/api/me';
const UPDATE_ROUTE = `PATCH ${ME_PATH}`;
// Ключ запроса участников семьи (FamilyPage): новое имя должно дойти до списка (US5-2).
const MEMBERS_QUERY_KEY = ['family', 'members'] as const;

const NEW_NAME = 'Анна Новая';

const KEYS = [
  'settings.displayName',
  'settings.language',
  'settings.save',
  'settings.saved',
] as const;

function meWithLanguage(language: Language): Me {
  const me = makeMe();
  return { ...me, profile: { ...me.profile, language } };
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="/login" element={<p>{LOGIN}</p>} />
    </Routes>
  );
}

// Сервер E-3: применяет тело по схеме контракта и отвечает обновлённым `Me`.
function renderSettings(me: Me = meWithLanguage('ru'), update?: FetchHandler) {
  const state = { me };
  const applyUpdate: FetchHandler = (init) => {
    const body = updateMeBodySchema.parse(JSON.parse(init?.body as string));
    state.me = meSchema.parse({ ...state.me, profile: { ...state.me.profile, ...body } });
    return jsonResponse(200, state.me);
  };
  const result = renderWithProviders(<TestRoutes />, {
    route: '/settings',
    handlers: {
      'GET /api/me': () => jsonResponse(200, state.me),
      [UPDATE_ROUTE]: update ?? applyUpdate,
      [EMAIL_SETTINGS_ROUTE]: emailSettingsHandler(),
      [GOOGLE_STATUS_ROUTE]: googleStatusHandler(),
    },
  });
  return { ...result, state, applyUpdate };
}

async function findName(language: Language): Promise<HTMLInputElement> {
  return findInput(text(language, 'settings.displayName'));
}

async function findLanguageSelect(language: Language): Promise<HTMLSelectElement> {
  const select = await screen.findByLabelText(text(language, 'settings.language'));
  expect(select).toBeInstanceOf(HTMLSelectElement);
  return select as HTMLSelectElement;
}

async function findSave(language: Language): Promise<HTMLButtonElement> {
  return findButton(text(language, 'settings.save'));
}

async function saveName(value: string): Promise<{
  input: HTMLInputElement;
  save: HTMLButtonElement;
}> {
  const input = await findName('ru');
  fireEvent.change(input, { target: { value } });
  const save = await findSave('ru');
  fireEvent.click(save);
  return { input, save };
}

describe('SettingsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T066, FR-034, N-UX-04: ключи settings.* есть в ru и en и различаются', () => {
    for (const key of KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each(['ru', 'en'] as const)(
    'T066, FR-027, FR-028, N-UX-04: поле имени и выбор языка имеют подписи и значения профиля (%s); открытие страницы ничего не сохраняет',
    async (language) => {
      await i18n.changeLanguage(language);
      const me = meWithLanguage(language);
      const { fetchMock } = renderSettings(me);

      await screen.findByRole('heading', { level: 1, name: text(language, 'settings.title') });
      const name = await findName(language);
      expect(name.value).toBe(me.profile.displayName);
      expect(name.getAttribute('aria-invalid')).not.toBe('true');
      const select = await findLanguageSelect(language);
      expect(select.value).toBe(language);
      expect([...select.options].map((option) => option.value).sort()).toEqual(['en', 'ru']);
      for (const option of select.options) expect(option.textContent.trim()).not.toBe('');
      expect((await findSave(language)).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(text(language, 'settings.saved'))).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  describe('имя (FR-027)', () => {
    it('T066, US5-2, E-3: сохранение имени отправляет PATCH /api/me с displayName и обновляет кэш ["me"]', async () => {
      const { fetchMock, queryClient, state } = renderSettings();
      const before = state.me;

      const { input } = await saveName(NEW_NAME);

      await findStatus(text('ru', 'settings.saved'));
      const updates = requestsTo(fetchMock, 'PATCH', ME_PATH);
      expect(updates).toHaveLength(1);
      const body = jsonBody(updates[0]);
      expect(updateMeBodySchema.parse(body)).toEqual(body);
      expect(body.displayName).toBe(NEW_NAME);
      // Кроме имени в теле допустим только текущий язык профиля.
      expect(
        Object.keys(body).filter((key) => key !== 'displayName' && key !== 'language'),
      ).toEqual([]);
      if ('language' in body) expect(body.language).toBe(before.profile.language);
      expect(writeRequests(fetchMock)).toEqual([UPDATE_ROUTE]);

      const expected: Me = { ...before, profile: { ...before.profile, displayName: NEW_NAME } };
      await waitFor(() => {
        expect(queryClient.getQueryData(meQueryKey)).toEqual(expected);
      });
      expect(input.value).toBe(NEW_NAME);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(i18n.language).toBe('ru');
    });

    it('T066, E-3: имя уходит обрезанным по краям (тип DisplayName)', async () => {
      const { fetchMock } = renderSettings();

      await saveName(`  ${NEW_NAME} \t`);

      await findStatus(text('ru', 'settings.saved'));
      const body = jsonBody(requestsTo(fetchMock, 'PATCH', ME_PATH)[0]);
      expect(body.displayName).toBe(NEW_NAME);
      expect(displayNameSchema.parse(body.displayName)).toBe(body.displayName);
    });

    it('T066, US5-2: после сохранения имени список участников семьи в кэше помечен устаревшим', async () => {
      const { queryClient } = renderSettings();
      // F6 R-15: `RequireAuth` удаляет кэш при первом монтировании — данные кладутся после него.
      await findName('ru');
      queryClient.setQueryData(MEMBERS_QUERY_KEY, {
        members: [{ profileId: makeMe().profile.id, displayName: 'Анна', role: 'admin' }],
      });
      expect(queryClient.getQueryState(MEMBERS_QUERY_KEY)?.isInvalidated).toBe(false);

      await saveName(NEW_NAME);

      await findStatus(text('ru', 'settings.saved'));
      await waitFor(() => {
        // Запись удалена либо помечена для повторного запроса.
        expect(queryClient.getQueryState(MEMBERS_QUERY_KEY)?.isInvalidated ?? true).toBe(true);
      });
    });

    it.each([
      ['пустое', ''],
      ['из пробелов', '   '],
      ['81 символ', 'я'.repeat(81)],
    ])(
      'T066, US5-5, FR-027: имя %s показывает ошибку поля без запроса; имя не изменено',
      async (_name, value) => {
        expect(displayNameSchema.safeParse(value).success).toBe(false);
        const { fetchMock, queryClient, state } = renderSettings();

        const { input } = await saveName(value);

        await waitFor(() => {
          expect(fieldErrorText(input)).toBeTruthy();
        });
        expect(writeRequests(fetchMock)).toEqual([]);
        expect(queryClient.getQueryData(meQueryKey)).toEqual(state.me);
        expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();
      },
    );

    it('T066, E-3: VALIDATION_ERROR с fields показывает текст errors.validation.* у поля имени', async () => {
      const { fetchMock } = renderSettings(undefined, () =>
        errorResponse(400, 'VALIDATION_ERROR', [{ path: 'displayName', code: 'too_big' }]),
      );

      const { input } = await saveName(NEW_NAME);

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', 'errors.validation.too_big'));
      });
      expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
      expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();
    });

    it.each([
      [
        '400 VALIDATION_ERROR без fields',
        'errors.validation.generic',
        () => errorResponse(400, 'VALIDATION_ERROR', []),
      ],
      [
        '401 UNAUTHENTICATED',
        'errors.unauthenticated',
        () => errorResponse(401, 'UNAUTHENTICATED'),
      ],
      ['403 ORIGIN_NOT_ALLOWED', 'errors.generic', () => errorResponse(403, 'ORIGIN_NOT_ALLOWED')],
      ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        'errors.generic',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, string, FetchHandler][])(
      'T066, E-3: ошибка сохранения имени (%s) показывает %s в role="alert"; кэш ["me"] прежний, форма готова к повтору',
      async (_name, key, update) => {
        const { fetchMock, queryClient, state } = renderSettings(undefined, update);

        const { input, save } = await saveName(NEW_NAME);

        await findAlert(text('ru', key));
        expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
        expect(queryClient.getQueryData(meQueryKey)).toEqual(state.me);
        expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();
        expect(input.value).toBe(NEW_NAME);
        await waitFor(() => {
          expect(save.disabled).toBe(false);
        });
      },
    );

    it('T066: после ошибки повторное сохранение проходит; сообщение об ошибке снято', async () => {
      let attempts = 0;
      const rendered = renderSettings(undefined, (init) => {
        attempts += 1;
        return attempts === 1 ? errorResponse(500, 'INTERNAL_ERROR') : rendered.applyUpdate(init);
      });

      const { save } = await saveName(NEW_NAME);
      await findAlert(text('ru', 'errors.generic'));
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });

      fireEvent.click(save);

      await findStatus(text('ru', 'settings.saved'));
      expect(requestsTo(rendered.fetchMock, 'PATCH', ME_PATH)).toHaveLength(2);
      expect(screen.queryByText(text('ru', 'errors.generic'))).toBeNull();
    });

    it('T066: кнопка сохранения недоступна во время запроса — повторной отправки нет', async () => {
      const pending = deferredResponse();
      const { fetchMock, state } = renderSettings(undefined, () => pending.promise);

      const { save } = await saveName(NEW_NAME);
      const form = save.closest('form');
      expect(form).not.toBeNull();

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
      });
      expect(save.disabled).toBe(true);
      // До ответа сервера об успехе не сообщается.
      expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();

      fireEvent.click(save);
      if (form) fireEvent.submit(form);
      expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);

      pending.resolve(
        jsonResponse(200, { ...state.me, profile: { ...state.me.profile, displayName: NEW_NAME } }),
      );
      await findStatus(text('ru', 'settings.saved'));
      expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });
    });
  });

  describe('язык (FR-028)', () => {
    it.each([
      ['ru', 'en'],
      ['en', 'ru'],
    ] as const)(
      'T066, AC-10, US5-1: выбор языка %s → %s сразу меняет интерфейс, не дожидаясь ответа E-3',
      async (from, to) => {
        await i18n.changeLanguage(from);
        const pending = deferredResponse();
        const { fetchMock } = renderSettings(meWithLanguage(from), () => pending.promise);

        const select = await findLanguageSelect(from);
        fireEvent.change(select, { target: { value: to } });

        await screen.findByRole('heading', { level: 1, name: text(to, 'settings.title') });
        expect(i18n.language).toBe(to);
        expect(document.documentElement.lang).toBe(to);
        expect(await findName(to)).toBeDefined();
        expect((await findLanguageSelect(to)).value).toBe(to);
        expect(await findSave(to)).toBeDefined();
        expect(screen.queryByRole('heading', { name: text(from, 'settings.title') })).toBeNull();
        // Ответа ещё нет: запрос отправлен один раз.
        expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
      },
    );

    it.each([
      ['ru', 'en'],
      ['en', 'ru'],
    ] as const)(
      'T066, AC-10, US5-1, E-3: выбор языка %s → %s сохраняется: PATCH /api/me с телом { language }, кэш ["me"] обновлён',
      async (from, to) => {
        await i18n.changeLanguage(from);
        const { fetchMock, queryClient, state } = renderSettings(meWithLanguage(from));
        const before = state.me;

        fireEvent.change(await findLanguageSelect(from), { target: { value: to } });

        const expected: Me = { ...before, profile: { ...before.profile, language: to } };
        await waitFor(() => {
          expect(queryClient.getQueryData(meQueryKey)).toEqual(expected);
        });
        const updates = requestsTo(fetchMock, 'PATCH', ME_PATH);
        expect(updates).toHaveLength(1);
        const body = jsonBody(updates[0]);
        expect(body).toEqual({ language: to });
        expect(updateMeBodySchema.parse(body)).toEqual({ language: to });
        expect(writeRequests(fetchMock)).toEqual([UPDATE_ROUTE]);
        expect(i18n.language).toBe(to);
        expect((await findLanguageSelect(to)).value).toBe(to);
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it('T066, FR-027, FR-028: смена языка не сохраняет несохранённое имя и не теряет его в поле', async () => {
      const { fetchMock, queryClient, state } = renderSettings();
      const before = state.me;

      const name = await findName('ru');
      fireEvent.change(name, { target: { value: '   ' } });
      fireEvent.change(await findLanguageSelect('ru'), { target: { value: 'en' } });

      await waitFor(() => {
        expect(queryClient.getQueryData<Me>(meQueryKey)?.profile.language).toBe('en');
      });
      expect(jsonBody(requestsTo(fetchMock, 'PATCH', ME_PATH)[0])).toEqual({ language: 'en' });
      expect(queryClient.getQueryData<Me>(meQueryKey)?.profile.displayName).toBe(
        before.profile.displayName,
      );
      expect((await findName('en')).value).toBe('   ');
    });

    it('T066: выбор языка недоступен во время запроса — второго запроса нет', async () => {
      const pending = deferredResponse();
      const { fetchMock, state } = renderSettings(undefined, () => pending.promise);

      const select = await findLanguageSelect('ru');
      fireEvent.change(select, { target: { value: 'en' } });

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
      });
      expect((await findLanguageSelect('en')).disabled).toBe(true);

      pending.resolve(
        jsonResponse(200, { ...state.me, profile: { ...state.me.profile, language: 'en' } }),
      );
      await waitFor(() => {
        const current = screen.getByLabelText<HTMLSelectElement>(text('en', 'settings.language'));
        expect(current.disabled).toBe(false);
      });
      expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
    });

    it.each([
      ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        '401 UNAUTHENTICATED',
        'errors.unauthenticated',
        () => errorResponse(401, 'UNAUTHENTICATED'),
      ],
      [
        'сетевая ошибка',
        'errors.generic',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, string, FetchHandler][])(
      'T066, FR-028: ошибка сохранения языка (%s) показывает %s в role="alert" и возвращает язык профиля',
      async (_name, key, update) => {
        const { fetchMock, queryClient, state } = renderSettings(undefined, update);

        fireEvent.change(await findLanguageSelect('ru'), { target: { value: 'en' } });

        // Язык не сохранён: интерфейс снова на языке профиля, сообщение — на нём же.
        await findAlert(text('ru', key));
        await screen.findByRole('heading', { level: 1, name: text('ru', 'settings.title') });
        expect(i18n.language).toBe('ru');
        expect((await findLanguageSelect('ru')).value).toBe('ru');
        expect((await findLanguageSelect('ru')).disabled).toBe(false);
        expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(1);
        expect(queryClient.getQueryData(meQueryKey)).toEqual(state.me);
      },
    );
  });
});

// F5 T061 · User Story 6, невидимые символы в отображаемом имени (specs/006-wishlist-access/spec.md
// FR-043…FR-045, Clarifications: имя — при регистрации, вступлении и изменении профиля;
// contracts/api.md, «Невидимые символы»; research.md R-16; AC-18). E-3: `displayNameSchema`.
describe('SettingsPage F5 T061: невидимые символы в имени (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: имя только из символов FR-043 (%s) — errors.validation.too_small под полем, запроса нет',
    async (_name, value) => {
      const { fetchMock, queryClient, state } = renderSettings();

      const { input } = await saveName(value);

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', 'errors.validation.too_small'));
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(queryClient.getQueryData(meQueryKey)).toEqual(state.me);
      expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();
    },
  );

  it('F5 T061 AC-18, FR-043, US6 сценарий 3: имя «А{U+202E}Б{U+200B}В» уходит в PATCH /api/me как «АБВ»', async () => {
    const { fetchMock } = renderSettings();

    await saveName(INVISIBLE_MIXED);

    await findStatus(text('ru', 'settings.saved'));
    const requests = requestsTo(fetchMock, 'PATCH', ME_PATH);
    expect(requests).toHaveLength(1);
    expect(jsonBody(requests[0]).displayName).toBe(INVISIBLE_MIXED_CLEAN);
  });

  it('F5 T061 FR-045: длина имени — после удаления: 80 символов и U+200B уходят 80 символами', async () => {
    const { fetchMock } = renderSettings();

    const { input } = await saveName(`${'я'.repeat(40)}\u200B${'я'.repeat(40)}`);

    await findStatus(text('ru', 'settings.saved'));
    expect(jsonBody(requestsTo(fetchMock, 'PATCH', ME_PATH)[0]).displayName).toBe('я'.repeat(80));
    expect(fieldErrorText(input)).toBeUndefined();
  });
});

// F7 T068 · имена на входе (specs/005-admin-panel/spec.md FR-044; contracts/api.md, «Имена на
// входе»; research.md R-19). E-3: поле проверяется `displayNameSchema` до запроса.
describe('SettingsPage F7 T068: управляющие символы в имени (FR-044)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T068 FR-044: имя «Имя{U+001B}[31m» — errors.validation.invalid_format под полем, запроса E-3 нет', async () => {
    const { fetchMock, queryClient, state } = renderSettings();

    const { input } = await saveName('Имя\u001B[31m');

    await waitFor(() => {
      expect(fieldErrorText(input)).toBe(text('ru', 'errors.validation.invalid_format'));
    });
    expect(requestsTo(fetchMock, 'PATCH', ME_PATH)).toHaveLength(0);
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(queryClient.getQueryData(meQueryKey)).toEqual(state.me);
    expect(screen.queryByText(text('ru', 'settings.saved'))).toBeNull();
  });
});

// T052 · F7 User Story 7 (specs/005-admin-panel: FR-031, N-PRV-07; бриф AC-20; contracts/api.md,
// «Страницы web», «Ключи i18n»): на `/settings` у любого вошедшего — блок «Удаление аккаунта» с
// процедурой через admin семьи, без действия самоудаления. Блок — ближайший общий контейнер
// заголовка и текста. Данные вымышленные (C14).
const DELETE_ACCOUNT_KEYS = [
  'settings.deleteAccount.title',
  'settings.deleteAccount.text',
] as const;

function deleteAccountBlock(language: Language): HTMLElement {
  const heading = screen.getByRole('heading', {
    name: text(language, 'settings.deleteAccount.title'),
  });
  const description = screen.getByText(text(language, 'settings.deleteAccount.text'));
  let block: HTMLElement | null = heading.parentElement;
  while (block && !block.contains(description)) block = block.parentElement;
  if (!block) throw new Error('Нет общего блока заголовка и текста удаления аккаунта');
  return block;
}

describe('SettingsPage: удаление аккаунта (F7 US7)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T052 FR-040, C15, N-UX-04: ключи settings.deleteAccount.* есть в ru и en и различаются', () => {
    for (const key of DELETE_ACCOUNT_KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each([
    ['member', 'ru'],
    ['member', 'en'],
    ['admin', 'ru'],
    ['admin', 'en'],
  ] as const)(
    'T052 AC-20, FR-031, N-PRV-07, US7 сценарий 1: me — %s (%s): блок с заголовком settings.deleteAccount.title и текстом settings.deleteAccount.text, без кнопок и ссылок; запросов удаления нет',
    async (role, language) => {
      await i18n.changeLanguage(language);
      const me: Me = { ...meWithLanguage(language), role };
      const { fetchMock } = renderSettings(me);

      await screen.findByRole('heading', { level: 1, name: text(language, 'settings.title') });
      await screen.findByRole('heading', { name: text(language, 'settings.deleteAccount.title') });
      const block = deleteAccountBlock(language);

      expect(block.textContent).toContain(text(language, 'settings.deleteAccount.text'));
      expect(within(block).queryAllByRole('button')).toHaveLength(0);
      expect(within(block).queryAllByRole('link')).toHaveLength(0);
      expect(block.querySelectorAll('button, a, input, select, textarea, form')).toHaveLength(0);
      // Блок не содержит поля имени и кнопки сохранения формы настроек.
      expect(block.contains(await findName(language))).toBe(false);
      expect(block.contains(await findSave(language))).toBe(false);
      // Действия самоудаления нет: страница не отправляет запросов удаления и записи.
      expect(allRequests(fetchMock).filter((request) => request.method === 'DELETE')).toEqual([]);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('T052 FR-031: текст процедуры одинаков для member и admin', async () => {
    const memberView = renderSettings({ ...meWithLanguage('ru'), role: 'member' });
    await screen.findByRole('heading', { name: text('ru', 'settings.deleteAccount.title') });
    const memberText = deleteAccountBlock('ru').textContent;
    memberView.unmount();

    renderSettings({ ...meWithLanguage('ru'), role: 'admin' });
    await screen.findByRole('heading', { name: text('ru', 'settings.deleteAccount.title') });

    expect(deleteAccountBlock('ru').textContent).toBe(memberText);
  });

  it('F13: Google настроен — на странице есть «Привязать Google»', async () => {
    renderWithProviders(<TestRoutes />, {
      me: meWithLanguage('ru'),
      route: '/settings',
      handlers: {
        [EMAIL_SETTINGS_ROUTE]: emailSettingsHandler(),
        [GOOGLE_STATUS_ROUTE]: googleStatusHandler({ available: true, linked: false }),
      },
    });

    expect(
      await screen.findByRole('button', { name: text('ru', 'settings.google.link') }),
    ).toBeDefined();
  });
});
