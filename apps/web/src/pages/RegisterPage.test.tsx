import { registerBodySchema, type Me } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import { RequireGuest } from '../auth/RequireGuest';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  expectPreviousSessionCacheRemoved,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  seedPreviousSessionCache,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  translation,
  type FetchHandler,
  type FetchMock,
} from '../test/render';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
import { RegisterPage } from './RegisterPage';

// T030 · User Story 1, E-1 `POST /api/register` (contracts/api.md). Данные вымышленные (C14).

type Language = 'ru' | 'en';
type FieldName = 'email' | 'password' | 'displayName' | 'familyName';

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const REGISTER_ROUTE = 'POST /api/register';

const LABEL_KEYS: Record<FieldName, string> = {
  email: 'register.email',
  password: 'register.password',
  displayName: 'register.displayName',
  familyName: 'register.familyName',
};
const FIELD_NAMES = Object.keys(LABEL_KEYS) as FieldName[];

// Ровно 10 символов одного вида: нижняя граница FR-004, сценарий 3 User Story 1.
const VALID: Record<FieldName, string> = {
  email: 'anna@example.test',
  password: 'abcdefghij',
  displayName: 'Анна',
  familyName: 'Тестовы',
};

// Строка локали по ключу; отсутствие ключа — провал ожидания, а не `undefined` в запросе.
function text(language: Language, key: string): string {
  const value = translation(language, key);
  expect(value, `в ${language}.json нет ключа ${key}`).toBeTruthy();
  return value ?? '';
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireGuest />}>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/login" element={<p>{LOGIN}</p>} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>{HOME}</p>} />
      </Route>
    </Routes>
  );
}

function renderRegister(register?: FetchHandler) {
  return renderWithProviders(<TestRoutes />, {
    route: '/register',
    me: null,
    handlers: register ? { [REGISTER_ROUTE]: register } : {},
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
  const button = await screen.findByRole('button', { name: text(language, 'register.submit') });
  expect(button).toBeInstanceOf(HTMLButtonElement);
  return button as HTMLButtonElement;
}

function pathOf(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost').pathname;
}

function registerCalls(fetchMock: FetchMock): RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && pathOf(input) === '/api/register')
    .map(([, init]) => init ?? {});
}

function sentBody(fetchMock: FetchMock): Record<string, unknown> {
  const calls = registerCalls(fetchMock);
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

describe('RegisterPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T030, FR-001, N-UX-04: поля email, пароль, имя и название семьи имеют подписи (label) в локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRegister();

      for (const field of FIELD_NAMES) {
        const input = await findField(language, field);
        expect(input.getAttribute('aria-invalid')).not.toBe('true');
      }
      expect((await findField(language, 'password')).type).toBe('password');
      expect((await findSubmit(language)).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('T030, N-UX-04: подписи и кнопка различаются между локалями ru и en', () => {
    for (const key of [...Object.values(LABEL_KEYS), 'register.submit', 'register.loginLink']) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it('T030: есть ссылка на /login', async () => {
    renderRegister();

    const link = await screen.findByRole('link', { name: text('ru', 'register.loginLink') });
    expect(link.getAttribute('href')).toBe('/login');
  });

  it('T030, AC-1, US1-1, US1-3: успешная отправка ведёт на /', async () => {
    let registered = false;
    const me: Me = makeMe();
    const { fetchMock } = renderWithProviders(<TestRoutes />, {
      route: '/register',
      handlers: {
        'GET /api/me': () =>
          registered ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED'),
        [REGISTER_ROUTE]: () => {
          registered = true;
          return jsonResponse(201, me);
        },
      },
    });

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    expect(await screen.findByText(HOME)).toBeDefined();
    expect(screen.queryByText(LOGIN)).toBeNull();
    expect(registerCalls(fetchMock)).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    'T030, E-1, FR-005: тело запроса соответствует registerBodySchema, language = %s',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRegister(() => errorResponse(500, 'INTERNAL_ERROR'));

      await fillForm(language, {
        email: '  Anna@Example.TEST ',
        password: ' pass word 1 ',
        displayName: 'Анна',
        familyName: 'Тестовы',
      });
      fireEvent.click(await findSubmit(language));

      await waitFor(() => {
        expect(registerCalls(fetchMock)).toHaveLength(1);
      });
      const [request] = registerCalls(fetchMock);
      expect(new Headers(request?.headers).get('Content-Type')).toBe('application/json');

      const body = sentBody(fetchMock);
      expect(Object.keys(body).sort()).toEqual(
        ['displayName', 'email', 'familyName', 'language', 'password'].sort(),
      );
      // Email обрезан и приведён к нижнему регистру до запроса; пароль не обрезается (FR-004).
      expect(body.email).toBe('anna@example.test');
      expect(body.password).toBe(' pass word 1 ');
      expect(body.language).toBe(language);
      expect(registerBodySchema.parse(body)).toEqual({
        email: 'anna@example.test',
        password: ' pass word 1 ',
        displayName: 'Анна',
        familyName: 'Тестовы',
        language,
      });
    },
  );

  it.each([
    ['EMAIL_TAKEN', 409, 'errors.emailTaken', 'ru'],
    ['EMAIL_TAKEN', 409, 'errors.emailTaken', 'en'],
    ['ALREADY_IN_FAMILY', 409, 'errors.alreadyInFamily', 'ru'],
    ['RATE_LIMITED', 429, 'errors.rateLimited', 'ru'],
    ['INTERNAL_ERROR', 500, 'errors.generic', 'ru'],
  ] as const)(
    'T030, FR-035, FR-020: ошибка %s (%i) показывает текст %s из i18n (%s) в role="alert"',
    async (code, status, key, language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRegister(() => errorResponse(status, code));

      const inputs = await fillForm(language);
      const submit = await findSubmit(language);
      fireEvent.click(submit);

      await findAlert(text(language, key));
      expect(registerCalls(fetchMock)).toHaveLength(1);
      // Форма остаётся на месте и готова к повтору: значения сохранены, кнопка доступна.
      expect(screen.queryByText(HOME)).toBeNull();
      expect(inputs.email.value).toBe(VALID.email);
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );

  it('U-3, FR-035: EMAIL_TAKEN — ошибка поля email, фокус в нём, общей ошибки формы нет', async () => {
    renderRegister(() => errorResponse(409, 'EMAIL_TAKEN'));

    const inputs = await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(fieldErrorText(inputs.email)).toBe(text('ru', 'errors.emailTaken'));
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(document.activeElement).toBe(inputs.email);
  });

  it('T030: сетевая ошибка показывает errors.generic в role="alert"', async () => {
    const { fetchMock } = renderRegister(() => {
      throw new TypeError('Failed to fetch');
    });

    await fillForm('ru');
    const submit = await findSubmit('ru');
    fireEvent.click(submit);

    await findAlert(text('ru', 'errors.generic'));
    expect(registerCalls(fetchMock)).toHaveLength(1);
    expect(screen.queryByText(HOME)).toBeNull();
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  it('T030, E-1: VALIDATION_ERROR с fields показывает текст errors.validation.* у своих полей', async () => {
    renderRegister(() =>
      errorResponse(400, 'VALIDATION_ERROR', [
        { path: 'email', code: 'invalid_format' },
        { path: 'familyName', code: 'too_big' },
        // Неизвестный код клиент обязан принять: общий текст (contracts/api.md, «Типы»).
        { path: 'displayName', code: 'some_future_code' },
      ]),
    );

    const inputs = await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(fieldErrorText(inputs.email)).toBe(text('ru', 'errors.validation.invalid_format'));
    });
    expect(fieldErrorText(inputs.familyName)).toBe(text('ru', 'errors.validation.too_big'));
    expect(fieldErrorText(inputs.displayName)).toBe(text('ru', 'errors.validation.generic'));
    expect(inputs.password.getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.queryByText(HOME)).toBeNull();
  });

  it('T030, E-1: VALIDATION_ERROR с пустым fields показывает errors.validation.generic в role="alert"', async () => {
    renderRegister(() => errorResponse(400, 'VALIDATION_ERROR', []));

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    await findAlert(text('ru', 'errors.validation.generic'));
    expect(screen.queryByText(HOME)).toBeNull();
  });

  it('T030, US1-2, FR-004: пароль короче 10 символов показывает ошибку поля без запроса', async () => {
    const { fetchMock } = renderRegister(() => jsonResponse(201, makeMe()));

    const inputs = await fillForm('ru', { password: 'abcdefghi' });
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(fieldErrorText(inputs.password)).toBeTruthy();
    });
    for (const field of ['email', 'displayName', 'familyName'] as const) {
      expect(inputs[field].getAttribute('aria-invalid')).not.toBe('true');
    }
    expect(registerCalls(fetchMock)).toHaveLength(0);
    expect(screen.queryByText(HOME)).toBeNull();
  });

  it.each([
    ['email', ''],
    ['password', ''],
    ['displayName', ''],
    ['familyName', ''],
    // Имя и название семьи — 1…80 символов после обрезки пробелов.
    ['displayName', '   '],
    ['familyName', '   '],
    ['email', 'not-an-email'],
  ] as const)(
    'T030, US1-4: поле %s со значением "%s" показывает ошибку этого поля без запроса',
    async (field, value) => {
      const { fetchMock } = renderRegister(() => jsonResponse(201, makeMe()));

      const inputs = await fillForm('ru', { [field]: value });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs[field])).toBeTruthy();
      });
      for (const other of FIELD_NAMES.filter((name) => name !== field)) {
        expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(registerCalls(fetchMock)).toHaveLength(0);
      expect(screen.queryByText(HOME)).toBeNull();
    },
  );

  it('T030: пустая форма показывает ошибку у каждого поля без запроса', async () => {
    const { fetchMock } = renderRegister(() => jsonResponse(201, makeMe()));

    const inputs = {} as Record<FieldName, HTMLInputElement>;
    for (const field of FIELD_NAMES) inputs[field] = await findField('ru', field);
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      for (const field of FIELD_NAMES) expect(fieldErrorText(inputs[field]), field).toBeTruthy();
    });
    expect(registerCalls(fetchMock)).toHaveLength(0);
  });

  it('T030: ошибка поля снимается после исправления и успешной отправки', async () => {
    let registered = false;
    const me = makeMe();
    const { fetchMock } = renderWithProviders(<TestRoutes />, {
      route: '/register',
      handlers: {
        'GET /api/me': () =>
          registered ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED'),
        [REGISTER_ROUTE]: () => {
          registered = true;
          return jsonResponse(201, me);
        },
      },
    });

    const inputs = await fillForm('ru', { password: 'short' });
    const submit = await findSubmit('ru');
    fireEvent.click(submit);
    await waitFor(() => {
      expect(fieldErrorText(inputs.password)).toBeTruthy();
    });
    expect(registerCalls(fetchMock)).toHaveLength(0);

    fireEvent.change(inputs.password, { target: { value: VALID.password } });
    fireEvent.click(submit);

    expect(await screen.findByText(HOME)).toBeDefined();
    expect(registerCalls(fetchMock)).toHaveLength(1);
  });

  it('T030: кнопка недоступна во время отправки — повторной отправки нет', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderRegister(() => pending.promise);

    await fillForm('ru');
    const submit = await findSubmit('ru');
    const form = submit.closest('form');
    expect(form).not.toBeNull();
    fireEvent.click(submit);

    await waitFor(() => {
      expect(registerCalls(fetchMock)).toHaveLength(1);
    });
    expect(submit.disabled).toBe(true);

    fireEvent.click(submit);
    if (form) fireEvent.submit(form);
    expect(registerCalls(fetchMock)).toHaveLength(1);

    pending.resolve(errorResponse(409, 'EMAIL_TAKEN'));
    await findAlert(text('ru', 'errors.emailTaken'));
    expect(registerCalls(fetchMock)).toHaveLength(1);
    await waitFor(() => {
      expect(submit.disabled).toBe(false);
    });
  });

  // F-28 (ревью T080): кэш прочих запросов прежней сессии удалён до показа страницы семьи.
  it('F-28, FR-031: успешная регистрация удаляет кэш ["family","members"] и ["invitations"] прежней сессии', async () => {
    let registered = false;
    const me: Me = makeMe();
    const { queryClient } = renderWithProviders(<TestRoutes />, {
      route: '/register',
      handlers: {
        'GET /api/me': () =>
          registered ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED'),
        [REGISTER_ROUTE]: () => {
          registered = true;
          return jsonResponse(201, me);
        },
      },
    });
    seedPreviousSessionCache(queryClient);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));

    expect(await screen.findByText(HOME)).toBeDefined();
    expectPreviousSessionCacheRemoved(queryClient);
    expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
  });

  // F-35 (ревью T080): ответ E-1 проверяется по `meSchema`, как E-2 и E-10 (contracts/api.md,
  // «Типы», `Me`). Непроверенное тело в кэше `['me']` открыло бы защищённые страницы.
  it.each([
    ['пустой объект', {}],
    ['Me без role', { ...makeMe(), role: undefined }],
    ['неизвестная роль', { ...makeMe(), role: 'owner' }],
    ['Me без profile', { ...makeMe(), profile: undefined }],
    ['id не UUID', makeMe({ user: { ...makeMe().user, id: 'not-a-uuid' } })],
    ['конверт ошибки со статусом 201', { error: { code: 'EMAIL_TAKEN', message: 'EMAIL_TAKEN' } }],
  ])(
    'F-35, E-1: ответ 201 не по meSchema (%s) — errors.generic в role="alert", в кэш ["me"] не кладётся, перехода на / нет',
    async (_title, body) => {
      const { fetchMock, queryClient } = renderRegister(() => jsonResponse(201, body));

      await fillForm('ru');
      const submit = await findSubmit('ru');
      fireEvent.click(submit);

      await findAlert(text('ru', 'errors.generic'));
      expect(registerCalls(fetchMock)).toHaveLength(1);
      expect(screen.queryByText(HOME)).toBeNull();
      // В кэше — прежнее «сессии нет», не тело ответа.
      expect(queryClient.getQueryData(meQueryKey) ?? null).toBeNull();
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    },
  );
});

// F5 T061 · User Story 6, невидимые символы в отображаемом имени (specs/006-wishlist-access/spec.md
// FR-043…FR-045, Clarifications; contracts/api.md, «Невидимые символы»: название семьи — без
// изменений; research.md R-16; ✅ Q-63). E-1: `registerBodySchema.displayName` — `displayNameSchema`.
describe('RegisterPage F5 T061: невидимые символы в имени (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: имя только из символов FR-043 (%s) — errors.validation.too_small под полем, запроса нет',
    async (_name, value) => {
      const { fetchMock } = renderRegister(() => jsonResponse(201, makeMe()));

      const inputs = await fillForm('ru', { displayName: value });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs.displayName)).toBe(text('ru', 'errors.validation.too_small'));
      });
      for (const other of FIELD_NAMES.filter((name) => name !== 'displayName')) {
        expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(registerCalls(fetchMock)).toHaveLength(0);
    },
  );

  // F7 R-19 (FR-043 F7, 2026-12-10) пересматривает ✅ Q-63 для входа названия семьи: символы
  // FR-043 удаляются и из `familyName`.
  it('F5 T061 AC-18, FR-043; F7 T068 FR-043, R-19: имя «А{U+202E}Б{U+200B}В» уходит в E-1 как «АБВ»; название семьи с символами FR-043 — без них', async () => {
    const familyName = `Тест\u200Bовы\u202E`;
    const { fetchMock } = renderRegister(() => errorResponse(500, 'INTERNAL_ERROR'));

    await fillForm('ru', { displayName: INVISIBLE_MIXED, familyName });
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(registerCalls(fetchMock)).toHaveLength(1);
    });
    const body = sentBody(fetchMock);
    expect(body.displayName).toBe(INVISIBLE_MIXED_CLEAN);
    expect(body.familyName).toBe('Тестовы');
  });
});

// F7 T068 · имена на входе (specs/005-admin-panel/spec.md FR-043, FR-044; contracts/api.md,
// «Имена на входе»; research.md R-19). E-1: форма проверяется `registerBodySchema` до запроса;
// ошибки — `fieldErrorKey` F1 (`errors.validation.*`); в теле — значение после удаления и обрезки.
describe('RegisterPage F7 T068: имена на входе (FR-043, FR-044)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    ['FR-044: имя «a{U+0000}b»', 'displayName', 'a\u0000b', 'errors.validation.invalid_format'],
    [
      'FR-043: название семьи «{U+200B}{U+2060}»',
      'familyName',
      '\u200B\u2060',
      'errors.validation.too_small',
    ],
  ] as const)(
    'T068 %s (поле %s, %j) → %s под полем, запроса E-1 нет',
    async (_title, field, value, key) => {
      const { fetchMock } = renderRegister(() => jsonResponse(201, makeMe()));

      const inputs = await fillForm('ru', { [field]: value });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs[field])).toBe(text('ru', key));
      });
      for (const other of FIELD_NAMES.filter((name) => name !== field)) {
        expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(registerCalls(fetchMock)).toHaveLength(0);
    },
  );

  it('T068 FR-043, US6 сценарий 3: название семьи «Семья{U+200B}» уходит в E-1 как «Семья»', async () => {
    const { fetchMock } = renderRegister(() => errorResponse(500, 'INTERNAL_ERROR'));

    await fillForm('ru', { familyName: 'Семья\u200B' });
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(registerCalls(fetchMock)).toHaveLength(1);
    });
    expect(sentBody(fetchMock).familyName).toBe('Семья');
  });
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 RegisterPage: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F6 T016 R-13, FR-012: отказ регистрации — сигнала нет; успешная регистрация — один сигнал changed', async () => {
    let attempts = 0;
    const tab = openOtherTab();
    renderRegister(() => {
      attempts += 1;
      return attempts === 1 ? errorResponse(409, 'EMAIL_TAKEN') : jsonResponse(201, makeMe());
    });

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    await findAlert(text('ru', 'errors.emailTaken'));
    await expectNoSignal(tab);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    await waitFor(() => {
      expect(attempts).toBe(2);
    });
    await expectOneSignal(tab);
  });

  it('F6 T043-1, R-13: успешный ответ не по контракту — сигнал отправлен: cookie уже сменилась', async () => {
    const tab = openOtherTab();
    renderRegister(() => jsonResponse(201, {}));

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    await findAlert(text('ru', 'errors.generic'));
    await expectOneSignal(tab);
  });
});
