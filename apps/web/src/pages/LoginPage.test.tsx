import { emailSchema, type ErrorCode, type Me } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import { RequireGuest } from '../auth/RequireGuest';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  translation,
  type FetchHandler,
  type FetchMock,
} from '../test/render';
import { GOOGLE_STATUS_ROUTE, googleStatusHandler } from '../test/google';
import { expectPreviousSessionCacheRemoved, seedPreviousSessionCache } from '../test/page';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
import { LoginPage } from './LoginPage';

// T039 · User Story 2, B-1 `POST /api/auth/sign-in/email` (contracts/api.md, «Роуты Better Auth»,
// «Страницы web»; research.md, R-20). Запрос идёт через `authClient`; тест перехватывает `fetch`.
// Данные вымышленные (C14).

type Language = 'ru' | 'en';
type FieldName = 'email' | 'password';

const HOME = 'страница семьи';
const REGISTER = 'страница регистрации';
const SIGN_IN_PATH = '/api/auth/sign-in/email';
const SIGN_IN_ROUTE = `POST ${SIGN_IN_PATH}`;

const LABEL_KEYS: Record<FieldName, string> = {
  email: 'login.email',
  password: 'login.password',
};
const FIELD_NAMES = Object.keys(LABEL_KEYS) as FieldName[];

const VALID: Record<FieldName, string> = {
  email: 'anna@example.test',
  password: 'abcdefghij',
};

const ME: Me = makeMe();

// Строка локали по ключу; отсутствие ключа — провал ожидания, а не `undefined` в запросе.
function text(language: Language, key: string): string {
  const value = translation(language, key);
  expect(value, `в ${language}.json нет ключа ${key}`).toBeTruthy();
  return value ?? '';
}

// Ответ B-1 при успехе: тело Better Auth, значения вымышленные.
function signInSuccess(): Response {
  return jsonResponse(200, {
    redirect: false,
    token: 'test-session-token',
    user: { id: ME.user.id, email: ME.user.email, name: ME.profile.displayName },
  });
}

// Формат библиотеки Better Auth: `{ code, message }` без обёртки `error`.
function betterAuthError(status: number, code: string): Response {
  return jsonResponse(status, { code, message: code });
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireGuest />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<p>{REGISTER}</p>} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>{HOME}</p>} />
      </Route>
    </Routes>
  );
}

function renderLogin(signIn?: FetchHandler) {
  return renderWithProviders(<TestRoutes />, {
    route: '/login',
    me: null,
    handlers: {
      [GOOGLE_STATUS_ROUTE]: googleStatusHandler(),
      ...(signIn ? { [SIGN_IN_ROUTE]: signIn } : {}),
    },
  });
}

// Сессия появляется после успешного B-1: до него `GET /api/me` отвечает 401.
function renderLoginWithSession(signIn: () => Response) {
  let signedIn = false;
  return renderWithProviders(<TestRoutes />, {
    route: '/login',
    handlers: {
      'GET /api/me': () =>
        signedIn ? jsonResponse(200, ME) : errorResponse(401, 'UNAUTHENTICATED'),
      [GOOGLE_STATUS_ROUTE]: googleStatusHandler(),
      [SIGN_IN_ROUTE]: () => {
        const response = signIn();
        signedIn = response.ok;
        return response;
      },
    },
  });
}

async function findField(language: Language, field: FieldName): Promise<HTMLInputElement> {
  const input = await screen.findByLabelText(text(language, LABEL_KEYS[field]));
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

async function fillForm(
  language: Language,
  values: Partial<Record<FieldName, string>> = {},
): Promise<Record<FieldName, HTMLInputElement>> {
  const all = { ...VALID, ...values };
  const inputs = {} as Record<FieldName, HTMLInputElement>;
  for (const field of FIELD_NAMES) {
    const input = await findField(language, field);
    fireEvent.change(input, { target: { value: all[field] } });
    inputs[field] = input;
  }
  return inputs;
}

async function findSubmit(language: Language): Promise<HTMLButtonElement> {
  const button = await screen.findByRole('button', { name: text(language, 'login.submit') });
  expect(button).toBeInstanceOf(HTMLButtonElement);
  return button as HTMLButtonElement;
}

function pathOf(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost').pathname;
}

function signInCalls(fetchMock: FetchMock): RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && pathOf(input) === SIGN_IN_PATH)
    .map(([, init]) => init ?? {});
}

// Запросы, меняющие состояние, кроме B-1: вход не должен идти другим роутом.
function otherWriteCalls(fetchMock: FetchMock): string[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? 'GET') !== 'GET' && pathOf(input) !== SIGN_IN_PATH)
    .map(([input, init]) => `${init?.method ?? 'GET'} ${pathOf(input)}`);
}

function sentBody(fetchMock: FetchMock): Record<string, unknown> {
  const calls = signInCalls(fetchMock);
  expect(calls).toHaveLength(1);
  const body = calls[0]?.body;
  expect(body).toBeTypeOf('string');
  return JSON.parse(body as string) as Record<string, unknown>;
}

// Текст ошибки, связанной с полем: `aria-invalid` + `aria-describedby` на элемент внутри `role="alert"`.
function fieldErrorText(input: HTMLInputElement): string | undefined {
  if (input.getAttribute('aria-invalid') !== 'true') return undefined;
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const described = document.getElementById(id);
    const message = described?.textContent.trim();
    if (described?.closest('[role="alert"]') && message) return message;
  }
  return undefined;
}

// Сообщение объявлено: элемент с текстом лежит в `role="alert"`.
async function findAlert(message: string): Promise<HTMLElement> {
  const element = await screen.findByText(message);
  expect(element.closest('[role="alert"]')).not.toBeNull();
  return element;
}

function deferredResponse() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('LoginPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T039, FR-014, N-UX-04: поля email и пароль имеют подписи (label) в локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLogin();

      for (const field of FIELD_NAMES) {
        const input = await findField(language, field);
        expect(input.getAttribute('aria-invalid')).not.toBe('true');
      }
      expect((await findField(language, 'password')).type).toBe('password');
      expect((await findSubmit(language)).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('T039, N-UX-04: подписи, кнопка и ссылка различаются между локалями ru и en', () => {
    for (const key of [...Object.values(LABEL_KEYS), 'login.submit', 'login.registerLink']) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each(['ru', 'en'] as const)('T041: есть ссылка на /register (%s)', async (language) => {
    await i18n.changeLanguage(language);
    renderLogin();

    const link = await screen.findByRole('link', { name: text(language, 'login.registerLink') });
    expect(link.getAttribute('href')).toBe('/register');
  });

  it('T039, AC-6, US2-1, FR-014: успешный вход обновляет кэш me и ведёт на /', async () => {
    const { fetchMock, queryClient } = renderLoginWithSession(signInSuccess);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    expect(await screen.findByText(HOME)).toBeDefined();
    expect(signInCalls(fetchMock)).toHaveLength(1);
    expect(otherWriteCalls(fetchMock)).toEqual([]);
    // Кэш `['me']` содержит участника, а не прежнее «сессии нет».
    expect(queryClient.getQueryData(meQueryKey)).toEqual(ME);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('T039, B-1: запрос — POST /api/auth/sign-in/email с JSON-телом { email, password }', async () => {
    const { fetchMock } = renderLogin(() => betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD'));

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(signInCalls(fetchMock)).toHaveLength(1);
    });
    const [request] = signInCalls(fetchMock);
    expect(new Headers(request?.headers).get('Content-Type')).toContain('application/json');
    const body = sentBody(fetchMock);
    expect(Object.keys(body).sort()).toEqual(['email', 'password']);
    expect(body).toEqual({ email: VALID.email, password: VALID.password });
    expect(otherWriteCalls(fetchMock)).toEqual([]);
  });

  it.each([
    ['пробелы по краям и верхний регистр', '  Anna@Example.TEST '],
    ['верхний регистр', 'ANNA@EXAMPLE.TEST'],
    ['табуляция и перевод строки по краям', '\tanna@example.test\n'],
  ])(
    'T039, R-20, FR-005: email (%s) уходит обрезанным и в нижнем регистре; пароль не обрезается',
    async (_name, email) => {
      const { fetchMock } = renderLogin(() => betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD'));

      await fillForm('ru', { email, password: ' Pass Word 1 ' });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(signInCalls(fetchMock)).toHaveLength(1);
      });
      const body = sentBody(fetchMock);
      expect(body.email).toBe('anna@example.test');
      // Значение совпадает с типом `Email` контракта: повторное приведение ничего не меняет.
      expect(emailSchema.parse(body.email)).toBe(body.email);
      expect(body.password).toBe(' Pass Word 1 ');
    },
  );

  it.each(['ru', 'en'] as const)(
    'T039, AC-7, US2-5, FR-018: 401 INVALID_EMAIL_OR_PASSWORD (формат Better Auth) показывает errors.invalidCredentials (%s) и не указывает на поле',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLogin(() => betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD'));

      const inputs = await fillForm(language);
      const submit = await findSubmit(language);
      fireEvent.click(submit);

      await findAlert(text(language, 'errors.invalidCredentials'));
      expect(signInCalls(fetchMock)).toHaveLength(1);
      // Один текст на оба случая: ни email, ни пароль не помечены как неверные.
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      for (const field of FIELD_NAMES) {
        expect(inputs[field].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(screen.queryByText(HOME)).toBeNull();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it.each(['ru', 'en'] as const)(
    'T039, AC-7, US2-6, FR-019: 429 RATE_LIMITED (конверт контракта) показывает errors.rateLimited (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLogin(() => {
        const response = errorResponse(429, 'RATE_LIMITED');
        response.headers.set('Retry-After', '60');
        return response;
      });

      const inputs = await fillForm(language);
      const submit = await findSubmit(language);
      fireEvent.click(submit);

      await findAlert(text(language, 'errors.rateLimited'));
      expect(signInCalls(fetchMock)).toHaveLength(1);
      // Текст лимита не зависит от email и не помечает поля (FR-019).
      for (const field of FIELD_NAMES) {
        expect(inputs[field].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(screen.queryByText(HOME)).toBeNull();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it.each([
    [403, 'ORIGIN_NOT_ALLOWED', 'errors.generic'],
    [400, 'VALIDATION_ERROR', 'errors.validation.generic'],
    [404, 'NOT_FOUND', 'errors.notFound'],
    [500, 'INTERNAL_ERROR', 'errors.generic'],
  ] as const satisfies readonly (readonly [number, ErrorCode, string])[])(
    'T039, R-20, FR-033: %i %s в конверте слоя Fastify показывает %s в role="alert"',
    async (status, code, key) => {
      const { fetchMock } = renderLogin(() =>
        errorResponse(status, code, code === 'VALIDATION_ERROR' ? [] : undefined),
      );

      await fillForm('ru');
      const submit = await findSubmit('ru');
      fireEvent.click(submit);

      await findAlert(text('ru', key));
      expect(signInCalls(fetchMock)).toHaveLength(1);
      expect(screen.queryByText(HOME)).toBeNull();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it.each([
    ['400 INVALID_EMAIL в формате Better Auth', () => betterAuthError(400, 'INVALID_EMAIL')],
    ['неизвестный код Better Auth', () => betterAuthError(400, 'SOMETHING_NEW')],
    ['ответ 500 без тела', () => new Response(null, { status: 500 })],
    ['ответ 502 не в JSON', () => new Response('<html>Bad Gateway</html>', { status: 502 })],
  ])('T039, B-1: %s показывает errors.generic в role="alert"', async (_name, respond) => {
    const { fetchMock } = renderLogin(respond);

    await fillForm('ru');
    const submit = await findSubmit('ru');
    fireEvent.click(submit);

    await findAlert(text('ru', 'errors.generic'));
    expect(signInCalls(fetchMock)).toHaveLength(1);
    expect(screen.queryByText(HOME)).toBeNull();
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  it('T039: сетевая ошибка показывает errors.generic в role="alert"', async () => {
    const { fetchMock } = renderLogin(() => {
      throw new TypeError('Failed to fetch');
    });

    await fillForm('ru');
    const submit = await findSubmit('ru');
    fireEvent.click(submit);

    await findAlert(text('ru', 'errors.generic'));
    expect(signInCalls(fetchMock)).toHaveLength(1);
    expect(screen.queryByText(HOME)).toBeNull();
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  it.each([
    ['401 INVALID_EMAIL_OR_PASSWORD', () => betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD')],
    ['429 RATE_LIMITED', () => errorResponse(429, 'RATE_LIMITED')],
    [
      'сетевая ошибка',
      (): Response => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'T039: после ошибки (%s) пароль не остаётся в поле, email сохранён',
    async (_name, respond) => {
      renderLogin(respond);

      const inputs = await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      await screen.findByRole('alert');
      await waitFor(() => {
        expect(inputs.password.value).toBe('');
      });
      expect(inputs.email.value).toBe(VALID.email);
    },
  );

  it.each([
    ['email', ''],
    ['email', '   '],
    ['password', ''],
  ] as const)(
    'T039, FR-014: пустое поле %s ("%s") показывает ошибку этого поля без запроса',
    async (field, value) => {
      const { fetchMock } = renderLogin(signInSuccess);

      const inputs = await fillForm('ru', { [field]: value });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs[field])).toBeTruthy();
      });
      for (const other of FIELD_NAMES.filter((name) => name !== field)) {
        expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(signInCalls(fetchMock)).toHaveLength(0);
      expect(screen.queryByText(HOME)).toBeNull();
    },
  );

  it('T039: пустая форма показывает ошибку у каждого поля без запроса', async () => {
    const { fetchMock } = renderLogin(signInSuccess);

    const inputs = {} as Record<FieldName, HTMLInputElement>;
    for (const field of FIELD_NAMES) inputs[field] = await findField('ru', field);
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      for (const field of FIELD_NAMES) expect(fieldErrorText(inputs[field]), field).toBeTruthy();
    });
    expect(signInCalls(fetchMock)).toHaveLength(0);
  });

  it('T039, R-20: email не формата Email показывает ошибку поля без запроса', async () => {
    const { fetchMock } = renderLogin(signInSuccess);

    const inputs = await fillForm('ru', { email: 'not-an-email' });
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(fieldErrorText(inputs.email)).toBeTruthy();
    });
    expect(inputs.password.getAttribute('aria-invalid')).not.toBe('true');
    expect(signInCalls(fetchMock)).toHaveLength(0);
  });

  it('T039, FR-018: пароль короче 10 символов уходит в запрос — ответ тот же, что для неверного пароля', async () => {
    const { fetchMock } = renderLogin(() => betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD'));

    const inputs = await fillForm('ru', { password: 'abc' });
    fireEvent.click(await findSubmit('ru'));

    await findAlert(text('ru', 'errors.invalidCredentials'));
    expect(sentBody(fetchMock).password).toBe('abc');
    expect(inputs.password.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('T039: после ошибки повторный вход с верными данными ведёт на /, сообщение снято', async () => {
    let attempts = 0;
    const { fetchMock } = renderLoginWithSession(() => {
      attempts += 1;
      return attempts === 1 ? betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD') : signInSuccess();
    });

    const inputs = await fillForm('ru');
    const submit = await findSubmit('ru');
    fireEvent.click(submit);
    await findAlert(text('ru', 'errors.invalidCredentials'));
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });

    fireEvent.change(inputs.password, { target: { value: VALID.password } });
    fireEvent.click(submit);

    expect(await screen.findByText(HOME)).toBeDefined();
    expect(signInCalls(fetchMock)).toHaveLength(2);
    expect(screen.queryByText(text('ru', 'errors.invalidCredentials'))).toBeNull();
  });

  it('T039: кнопка недоступна во время отправки — повторной отправки нет', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderLogin(() => pending.promise);

    await fillForm('ru');
    const submit = await findSubmit('ru');
    const form = submit.closest('form');
    expect(form).not.toBeNull();
    fireEvent.click(submit);

    await waitFor(() => {
      expect(signInCalls(fetchMock)).toHaveLength(1);
    });
    expect(submit.disabled).toBe(true);

    fireEvent.click(submit);
    if (form) fireEvent.submit(form);
    expect(signInCalls(fetchMock)).toHaveLength(1);

    pending.resolve(betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD'));
    await findAlert(text('ru', 'errors.invalidCredentials'));
    expect(signInCalls(fetchMock)).toHaveLength(1);
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  // F-28 (ревью T080): в одной вкладке вошёл другой участник — кэш прочих запросов прежней
  // сессии (E-4, E-7) удалён до показа страницы семьи (FR-031, N-SEC-02).
  it('F-28, FR-031: успешный вход удаляет кэш ["family","members"] и ["invitations"] прежней сессии', async () => {
    const { queryClient } = renderLoginWithSession(signInSuccess);
    seedPreviousSessionCache(queryClient);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    expect(await screen.findByText(HOME)).toBeDefined();
    expectPreviousSessionCacheRemoved(queryClient);
    expect(queryClient.getQueryData(meQueryKey)).toEqual(ME);
  });
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 LoginPage: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F6 T016 R-13, FR-012: отказ входа — сигнала нет; успешный вход — один сигнал changed', async () => {
    let attempts = 0;
    const tab = openOtherTab();
    renderLoginWithSession(() => {
      attempts += 1;
      return attempts === 1 ? betterAuthError(401, 'INVALID_EMAIL_OR_PASSWORD') : signInSuccess();
    });

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    await findAlert(text('ru', 'errors.invalidCredentials'));
    await expectNoSignal(tab);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    expect(await screen.findByText(HOME)).toBeDefined();
    await expectOneSignal(tab);
  });

  it('F13: Google настроен — на странице есть «Войти через Google»', async () => {
    renderWithProviders(<TestRoutes />, {
      me: null,
      route: '/login',
      handlers: { [GOOGLE_STATUS_ROUTE]: googleStatusHandler({ available: true, linked: false }) },
    });

    expect(
      await screen.findByRole('button', { name: text('ru', 'login.google.submit') }),
    ).toBeDefined();
  });
});
