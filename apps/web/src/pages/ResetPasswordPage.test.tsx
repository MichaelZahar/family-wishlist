import { passwordSchema, type ErrorCode, type Me } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import { RequireGuest } from '../auth/RequireGuest';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  deferredResponse,
  expectNotInMarkup,
  expectNotPersisted,
  expectSecretOnlyInBodies,
  fieldErrorText,
  findAlert,
  findButton,
  findInput,
  findStatus,
  jsonBody,
  requestsTo,
  resetWindowLocation,
  setWindowLocation,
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
  type FetchHandlers,
} from '../test/render';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
import { ResetPasswordPage } from './ResetPasswordPage';

// T059 · User Story 4, B-4 `POST /api/auth/reset-password` (contracts/api.md, «Роуты Better Auth»,
// «Код B-4», «Страницы web»; research.md, R-3, R-6, R-19, R-20). Запрос идёт через `authClient`;
// тест перехватывает `fetch`. Данные вымышленные, токен — заведомо фиктивная строка (C14).

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const RESET_PATH = '/api/auth/reset-password';
const RESET_ROUTE = `POST ${RESET_PATH}`;

const FAKE_TOKEN = 'fake-reset-token-DDDDDDDDDDDDDDDDDDDDDDDD';
// Ровно 10 символов одного вида: нижняя граница FR-004.
const NEW_PASSWORD = 'abcdefghij';

const ME: Me = makeMe();

const KEYS = [
  'resetPassword.newPassword',
  'resetPassword.submit',
  'resetPassword.success',
  'resetPassword.loginLink',
] as const;

function resetSuccess(): Response {
  return jsonResponse(200, { status: true });
}

// Формат библиотеки Better Auth: `{ code, message }` без обёртки `error`.
function betterAuthError(status: number, code: string): Response {
  return jsonResponse(status, { code, message: code });
}

function TestRoutes() {
  return (
    <Routes>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireGuest />}>
        <Route path="/login" element={<p>{LOGIN}</p>} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>{HOME}</p>} />
      </Route>
    </Routes>
  );
}

interface RenderOptions {
  // Фрагмент адреса без `#`; `null` — ссылка без токена.
  token?: string | null;
  reset?: FetchHandler;
  handlers?: FetchHandlers;
}

function renderReset({ token = FAKE_TOKEN, reset, handlers = {} }: RenderOptions = {}) {
  const route = token === null ? '/reset-password' : `/reset-password#${token}`;
  // Фрагмент задан и роутеру, и окну: страница читает `location.hash` любым из двух способов.
  setWindowLocation(route);
  return renderWithProviders(<TestRoutes />, {
    route,
    me: null,
    handlers: { ...(reset ? { [RESET_ROUTE]: reset } : {}), ...handlers },
  });
}

async function findPassword(language: Language): Promise<HTMLInputElement> {
  return findInput(text(language, 'resetPassword.newPassword'));
}

async function findSubmit(language: Language): Promise<HTMLButtonElement> {
  return findButton(text(language, 'resetPassword.submit'));
}

async function submitPassword(
  language: Language,
  password: string = NEW_PASSWORD,
): Promise<{ input: HTMLInputElement; submit: HTMLButtonElement }> {
  const input = await findPassword(language);
  fireEvent.change(input, { target: { value: password } });
  const submit = await findSubmit(language);
  fireEvent.click(submit);
  return { input, submit };
}

// Формы нет: ни поля пароля, ни кнопки отправки.
function expectNoForm(language: Language): void {
  expect(screen.queryByLabelText(text(language, 'resetPassword.newPassword'))).toBeNull();
  expect(screen.queryByRole('button', { name: text(language, 'resetPassword.submit') })).toBeNull();
}

describe('ResetPasswordPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  it('T059, FR-034, N-UX-04: ключи resetPassword.* есть в ru и en и различаются', () => {
    for (const key of KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each(['ru', 'en'] as const)(
    'T059, FR-022, N-UX-04: поле нового пароля имеет подпись (label) в локали %s; открытие страницы запросов не делает',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock, queryClient } = renderReset({ reset: resetSuccess });

      await screen.findByRole('heading', { level: 1, name: text(language, 'resetPassword.title') });
      const input = await findPassword(language);
      expect(input.type).toBe('password');
      expect(input.value).toBe('');
      expect(input.getAttribute('aria-invalid')).not.toBe('true');
      expect((await findSubmit(language)).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
      // Токен расходуется только отправкой формы.
      expect(writeRequests(fetchMock)).toEqual([]);
      expectSecretOnlyInBodies(fetchMock, FAKE_TOKEN, []);
      expectNotInMarkup(FAKE_TOKEN);
      expectNotPersisted(FAKE_TOKEN, queryClient);
    },
  );

  it('T059, B-4, R-3: читает токен из фрагмента и отправляет POST /api/auth/reset-password с JSON-телом { newPassword, token }', async () => {
    const { fetchMock, queryClient } = renderReset({
      reset: () => betterAuthError(400, 'INVALID_TOKEN'),
    });

    // Пароль не обрезается и не меняется (FR-004).
    await submitPassword('ru', ' Pass Word 1 ');

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
    });
    const [request] = requestsTo(fetchMock, 'POST', RESET_PATH);
    const body = jsonBody(request);
    expect(Object.keys(body).sort()).toEqual(['newPassword', 'token']);
    expect(body).toEqual({ newPassword: ' Pass Word 1 ', token: FAKE_TOKEN });
    // Токен — только в теле B-4: не в query, не в разметке, не в хранилищах (N-PRV-03).
    expect(request?.url.search).toBe('');
    expect(writeRequests(fetchMock)).toEqual([RESET_ROUTE]);
    expectSecretOnlyInBodies(fetchMock, FAKE_TOKEN, [RESET_ROUTE]);
    expectNotInMarkup(FAKE_TOKEN);
    expectNotPersisted(FAKE_TOKEN, queryClient);
  });

  it.each(['ru', 'en'] as const)(
    'T059, AC-8, US4-1, FR-022: успех показывает resetPassword.success в role="status" и ссылку на /login (%s); формы больше нет',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderReset({ reset: resetSuccess });

      await submitPassword(language);

      await findStatus(text(language, 'resetPassword.success'));
      const link = await screen.findByRole('link', {
        name: text(language, 'resetPassword.loginLink'),
      });
      expect(link.getAttribute('href')).toBe('/login');
      expectNoForm(language);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
      expectNotInMarkup(FAKE_TOKEN);
      expectNotInMarkup(NEW_PASSWORD);

      fireEvent.click(link);

      expect(await screen.findByText(LOGIN)).toBeDefined();
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
    },
  );

  it('T059, AC-8, US4-2, FR-022: после успеха прежняя сессия в кэше не действует — переход ведёт на /login, не на /', async () => {
    // B-4 завершает все сессии аккаунта: после него `GET /api/me` отвечает 401.
    let reset = false;
    const { queryClient } = renderReset({
      handlers: {
        'GET /api/me': () =>
          reset ? errorResponse(401, 'UNAUTHENTICATED') : jsonResponse(200, ME),
        [RESET_ROUTE]: () => {
          reset = true;
          return resetSuccess();
        },
      },
    });
    queryClient.setQueryData(meQueryKey, ME);

    await submitPassword('ru');
    await findStatus(text('ru', 'resetPassword.success'));
    fireEvent.click(
      await screen.findByRole('link', { name: text('ru', 'resetPassword.loginLink') }),
    );

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(screen.queryByText(HOME)).toBeNull();
    expect(queryClient.getQueryData(meQueryKey) ?? null).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'T059, US4-3, FR-025: 400 INVALID_TOKEN (формат Better Auth) показывает подсказку обратиться к admin (errors.resetLinkInvalid, %s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderReset({ reset: () => betterAuthError(400, 'INVALID_TOKEN') });

      await submitPassword(language);

      await findAlert(text(language, 'errors.resetLinkInvalid'));
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
      expect(screen.queryByText(text(language, 'resetPassword.success'))).toBeNull();
      expect(screen.queryByText(LOGIN)).toBeNull();
      expectNotInMarkup(FAKE_TOKEN);
    },
  );

  it.each([
    ['PASSWORD_TOO_SHORT', 'errors.validation.too_small'],
    ['PASSWORD_TOO_LONG', 'errors.validation.too_big'],
  ] as const)(
    'T059, US4-5, B-4: 400 %s (формат Better Auth) показывает %s в role="alert"; форма готова к повтору',
    async (code, key) => {
      const { fetchMock } = renderReset({ reset: () => betterAuthError(400, code) });

      const { submit } = await submitPassword('ru');

      await findAlert(text('ru', key));
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
      expect(screen.queryByText(text('ru', 'resetPassword.success'))).toBeNull();
      // Ссылка остаётся действующей: поле и кнопка на месте.
      expect(await findPassword('ru')).toBeDefined();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it.each([
    [429, 'RATE_LIMITED', 'errors.rateLimited'],
    [403, 'ORIGIN_NOT_ALLOWED', 'errors.generic'],
    [400, 'VALIDATION_ERROR', 'errors.validation.generic'],
    [404, 'NOT_FOUND', 'errors.notFound'],
    [500, 'INTERNAL_ERROR', 'errors.generic'],
  ] as const satisfies readonly (readonly [number, ErrorCode, string])[])(
    'T059, R-20, FR-033: %i %s в конверте слоя Fastify показывает %s в role="alert"',
    async (status, code, key) => {
      const { fetchMock } = renderReset({
        reset: () => errorResponse(status, code, code === 'VALIDATION_ERROR' ? [] : undefined),
      });

      const { submit } = await submitPassword('ru');

      await findAlert(text('ru', key));
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
      expect(screen.queryByText(text('ru', 'resetPassword.success'))).toBeNull();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it.each([
    ['неизвестный код Better Auth', () => betterAuthError(400, 'SOMETHING_NEW')],
    ['ответ 500 без тела', () => new Response(null, { status: 500 })],
    [
      'сетевая ошибка',
      (): Response => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('T059, B-4: %s показывает errors.generic в role="alert"', async (_name, reset) => {
    const { fetchMock } = renderReset({ reset });

    const { submit } = await submitPassword('ru');

    await findAlert(text('ru', 'errors.generic'));
    expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
    expect(screen.queryByText(text('ru', 'resetPassword.success'))).toBeNull();
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  it.each([
    ['пустой', ''],
    ['9 символов', 'abcdefghi'],
    ['129 символов', 'a'.repeat(129)],
  ])(
    'T059, US4-5, FR-004, R-19: пароль вне 10…128 (%s) показывает ошибку поля без запроса — ссылка остаётся действующей',
    async (_name, password) => {
      expect(passwordSchema.safeParse(password).success).toBe(false);
      const { fetchMock } = renderReset({ reset: resetSuccess });

      const { input } = await submitPassword('ru', password);

      await waitFor(() => {
        expect(fieldErrorText(input)).toBeTruthy();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(screen.queryByText(text('ru', 'resetPassword.success'))).toBeNull();
    },
  );

  it('T059, FR-004: пароль длиннее 128 символов помечен текстом errors.validation.too_big', async () => {
    renderReset({ reset: resetSuccess });

    const { input } = await submitPassword('ru', 'a'.repeat(129));

    await waitFor(() => {
      expect(fieldErrorText(input)).toBe(text('ru', 'errors.validation.too_big'));
    });
  });

  it.each([
    ['10 символов', 'a'.repeat(10)],
    ['128 символов', 'a'.repeat(128)],
  ])('T059, FR-004: пароль на границе (%s) уходит в запрос', async (_name, password) => {
    expect(passwordSchema.safeParse(password).success).toBe(true);
    const { fetchMock } = renderReset({ reset: resetSuccess });

    await submitPassword('ru', password);

    await findStatus(text('ru', 'resetPassword.success'));
    expect(jsonBody(requestsTo(fetchMock, 'POST', RESET_PATH)[0]).newPassword).toBe(password);
  });

  it.each([
    ['ссылка без фрагмента', null],
    ['пустой фрагмент', ''],
  ])(
    'T059, FR-025: %s — errors.resetLinkInvalid в role="alert" без формы и без запросов',
    async (_name, token) => {
      const { fetchMock } = renderReset({ token, reset: resetSuccess });

      await findAlert(text('ru', 'errors.resetLinkInvalid'));
      expectNoForm('ru');
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('T059: ошибка поля снимается после исправления; повторная отправка завершается успехом', async () => {
    const { fetchMock } = renderReset({ reset: resetSuccess });

    const { input, submit } = await submitPassword('ru', 'short');
    await waitFor(() => {
      expect(fieldErrorText(input)).toBeTruthy();
    });
    expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(0);

    fireEvent.change(input, { target: { value: NEW_PASSWORD } });
    fireEvent.click(submit);

    await findStatus(text('ru', 'resetPassword.success'));
    expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('T059: кнопка недоступна во время отправки — повторной отправки нет', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderReset({ reset: () => pending.promise });

    const { submit } = await submitPassword('ru');
    const form = submit.closest('form');
    expect(form).not.toBeNull();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
    });
    expect(submit.disabled).toBe(true);

    fireEvent.click(submit);
    if (form) fireEvent.submit(form);
    expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);

    pending.resolve(betterAuthError(400, 'INVALID_TOKEN'));
    await findAlert(text('ru', 'errors.resetLinkInvalid'));
    expect(requestsTo(fetchMock, 'POST', RESET_PATH)).toHaveLength(1);
  });
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 ResetPasswordPage: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  it('F6 T016 R-13, FR-012: отказ сброса пароля — сигнала нет; успешный сброс — один сигнал changed', async () => {
    let attempts = 0;
    const tab = openOtherTab();
    renderReset({
      reset: () => {
        attempts += 1;
        return attempts === 1 ? errorResponse(500, 'INTERNAL_ERROR') : resetSuccess();
      },
    });

    await submitPassword('ru');
    await findAlert(text('ru', 'errors.generic'));
    await expectNoSignal(tab);

    await submitPassword('ru');
    await findStatus(text('ru', 'resetPassword.success'));
    await expectOneSignal(tab);
  });
});
