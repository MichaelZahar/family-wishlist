import {
  invitationAcceptBodySchema,
  invitationLookupBodySchema,
  invitationLookupResponseSchema,
  type Me,
} from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  deferredResponse,
  expectNotInMarkup,
  expectPreviousSessionCacheRemoved,
  expectNotPersisted,
  expectSecretOnlyInBodies,
  fieldErrorText,
  findAlert,
  findButton,
  findInput,
  INVISIBLE_MIXED,
  INVISIBLE_MIXED_CLEAN,
  INVISIBLE_ONLY,
  jsonBody,
  requestsTo,
  resetWindowLocation,
  seedPreviousSessionCache,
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
import { InvitePage } from './InvitePage';

// T050 · User Story 3: E-9 `POST /api/invitations/lookup`, E-10 `POST /api/invitations/accept`
// (contracts/api.md); токен — во фрагменте `/invite#<token>` (research.md, R-3).
// Данные вымышленные, токен — заведомо фиктивная строка (C14).

type FieldName = 'email' | 'password' | 'displayName';

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const LOOKUP_PATH = '/api/invitations/lookup';
const ACCEPT_PATH = '/api/invitations/accept';
const LOOKUP_ROUTE = `POST ${LOOKUP_PATH}`;
const ACCEPT_ROUTE = `POST ${ACCEPT_PATH}`;

const FAKE_TOKEN = 'fake-invite-token-BBBBBBBBBBBBBBBBBBBBBBBBBB';
const FAMILY_NAME = 'Семья Тестовых';

const NEW_MEMBER: Me = makeMe({
  user: { id: '00000000-0000-4000-8000-000000000031', email: 'boris@example.test' },
  profile: { id: '00000000-0000-4000-8000-000000000032', displayName: 'Борис', language: 'ru' },
  family: { id: '00000000-0000-4000-8000-000000000003', name: FAMILY_NAME },
  role: 'member',
});

const LABEL_KEYS: Record<FieldName, string> = {
  email: 'invite.email',
  password: 'invite.password',
  displayName: 'invite.displayName',
};
const FIELD_NAMES = Object.keys(LABEL_KEYS) as FieldName[];

// Ровно 10 символов одного вида: нижняя граница FR-004.
const VALID: Record<FieldName, string> = {
  email: 'boris@example.test',
  password: 'abcdefghij',
  displayName: 'Борис',
};

function lookupSuccess(): Response {
  return jsonResponse(200, invitationLookupResponseSchema.parse({ familyName: FAMILY_NAME }));
}

function TestRoutes() {
  return (
    <Routes>
      <Route path="/invite" element={<InvitePage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>{HOME}</p>} />
      </Route>
      <Route path="/login" element={<p>{LOGIN}</p>} />
    </Routes>
  );
}

interface RenderOptions {
  // Фрагмент адреса без `#`; `null` — ссылка без токена.
  token?: string | null;
  me?: Me | null;
  lookup?: FetchHandler;
  accept?: FetchHandler;
  handlers?: FetchHandlers;
}

function renderInvite({
  token = FAKE_TOKEN,
  me = null,
  lookup = lookupSuccess,
  accept,
  handlers = {},
}: RenderOptions = {}) {
  const route = token === null ? '/invite' : `/invite#${token}`;
  // Фрагмент задан и роутеру, и окну: страница читает `location.hash` любым из двух способов.
  setWindowLocation(route);
  return renderWithProviders(<TestRoutes />, {
    route,
    me,
    handlers: {
      [LOOKUP_ROUTE]: lookup,
      ...(accept ? { [ACCEPT_ROUTE]: accept } : {}),
      ...handlers,
    },
  });
}

// Сессия появляется после успешного E-10: до него `GET /api/me` отвечает 401.
function renderInviteWithSession(accept: () => Response) {
  let accepted = false;
  return renderInvite({
    handlers: {
      'GET /api/me': () =>
        accepted ? jsonResponse(200, NEW_MEMBER) : errorResponse(401, 'UNAUTHENTICATED'),
      [ACCEPT_ROUTE]: () => {
        const response = accept();
        accepted = response.ok;
        return response;
      },
    },
  });
}

async function fillForm(
  language: Language,
  values: Partial<Record<FieldName, string>> = {},
): Promise<Record<FieldName, HTMLInputElement>> {
  const all = { ...VALID, ...values };
  const inputs = {} as Record<FieldName, HTMLInputElement>;
  for (const field of FIELD_NAMES) {
    const input = await findInput(text(language, LABEL_KEYS[field]));
    fireEvent.change(input, { target: { value: all[field] } });
    inputs[field] = input;
  }
  return inputs;
}

async function findSubmit(language: Language): Promise<HTMLButtonElement> {
  return findButton(text(language, 'invite.submit'));
}

// Формы нет: ни полей, ни кнопки отправки.
function expectNoForm(language: Language): void {
  expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  expect(screen.queryByLabelText(text(language, 'invite.password'))).toBeNull();
  expect(screen.queryByRole('button', { name: text(language, 'invite.submit') })).toBeNull();
}

describe('InvitePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  it('T050, FR-034, N-UX-04: ключи invite.* есть в ru и en и различаются', () => {
    for (const key of [...Object.values(LABEL_KEYS), 'invite.submit']) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  describe('проверка токена (E-9)', () => {
    it('T050, R-3, E-9: читает токен из фрагмента и отправляет POST /api/invitations/lookup с телом { token }', async () => {
      const { fetchMock, queryClient } = renderInvite();

      await findSubmit('ru');
      const lookups = requestsTo(fetchMock, 'POST', LOOKUP_PATH);
      expect(lookups).toHaveLength(1);
      const body = jsonBody(lookups[0]);
      expect(body).toEqual({ token: FAKE_TOKEN });
      expect(invitationLookupBodySchema.parse(body)).toEqual({ token: FAKE_TOKEN });
      expect(writeRequests(fetchMock)).toEqual([LOOKUP_ROUTE]);
      // Токен — только в теле E-9: не в адресе запроса, не в разметке, не в хранилищах (N-PRV-03).
      expectSecretOnlyInBodies(fetchMock, FAKE_TOKEN, [LOOKUP_ROUTE]);
      expectNotInMarkup(FAKE_TOKEN);
      expectNotPersisted(FAKE_TOKEN, queryClient);
    });

    it.each(['ru', 'en'] as const)(
      'T050, AC-3, US3-2, FR-007: действующее приглашение показывает название семьи и форму с подписями (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderInvite();

        await screen.findByRole('heading', { level: 1, name: text(language, 'invite.title') });
        for (const field of FIELD_NAMES) {
          const input = await findInput(text(language, LABEL_KEYS[field]));
          expect(input.getAttribute('aria-invalid')).not.toBe('true');
          expect(input.value).toBe('');
        }
        expect((await findInput(text(language, 'invite.password'))).type).toBe('password');
        expect((await findSubmit(language)).disabled).toBe(false);
        expect(screen.getByText((content) => content.includes(FAMILY_NAME))).toBeDefined();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
      },
    );

    it('T050: пока проверка токена идёт — role="status" с app.loading, без формы и ошибки', async () => {
      renderInvite({ lookup: () => new Promise<Response>(() => {}) });

      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe(text('ru', 'app.loading'));
      });
      expectNoForm('ru');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each(['ru', 'en'] as const)(
      'T050, AC-4, US3-3, FR-009: 410 INVITATION_INVALID показывает подсказку обратиться к admin (errors.invitationInvalid, %s) без формы',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvite({
          lookup: () => errorResponse(410, 'INVITATION_INVALID'),
        });

        await findAlert(text(language, 'errors.invitationInvalid'));
        expectNoForm(language);
        expect(screen.queryByText((content) => content.includes(FAMILY_NAME))).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        // Аккаунт не создаётся: E-10 не вызывается.
        expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
        expectNotInMarkup(FAKE_TOKEN);
      },
    );

    it.each(['ru', 'en'] as const)(
      'T050, US3-6, FR-010: 409 ALREADY_IN_FAMILY показывает отказ errors.alreadyInFamily (%s) без формы',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvite({
          me: makeMe(),
          lookup: () => errorResponse(409, 'ALREADY_IN_FAMILY'),
        });

        await findAlert(text(language, 'errors.alreadyInFamily'));
        expectNoForm(language);
        expect(screen.queryByText((content) => content.includes(FAMILY_NAME))).toBeNull();
        expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
        // Состав семей не меняется: на `/` участника никто не переносит.
        expect(screen.queryByText(HOME)).toBeNull();
      },
    );

    it.each([
      ['429 RATE_LIMITED', 'errors.rateLimited', () => errorResponse(429, 'RATE_LIMITED')],
      ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        'errors.generic',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, string, FetchHandler][])(
      'T050, FR-020: ошибка проверки (%s) показывает %s в role="alert" без формы',
      async (_name, key, lookup) => {
        renderInvite({ lookup });

        await findAlert(text('ru', key));
        expectNoForm('ru');
        expect(screen.queryByRole('status')).toBeNull();
      },
    );

    it.each([
      ['ссылка без фрагмента', null],
      ['пустой фрагмент', ''],
    ])(
      'T050, FR-009: %s — errors.invitationInvalid без формы и без запросов',
      async (_name, token) => {
        const { fetchMock } = renderInvite({ token });

        await findAlert(text('ru', 'errors.invitationInvalid'));
        expectNoForm('ru');
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it('T050, FR-009: повреждённый токен длиннее 128 символов — тот же отказ errors.invitationInvalid, что для истёкшего', async () => {
      const broken = `fake-broken-token-${'C'.repeat(120)}`;
      const { fetchMock } = renderInvite({
        token: broken,
        // Сервер отклоняет такой токен схемой; клиент вправе не отправлять запрос вовсе.
        lookup: () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'token', code: 'too_big' }]),
      });

      await findAlert(text('ru', 'errors.invitationInvalid'));
      expectNoForm('ru');
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
      expectNotInMarkup(broken);
    });
  });

  describe('принятие (E-10)', () => {
    it('T050, AC-3, US3-2, FR-007: успешное принятие кладёт Me в кэш ["me"] и ведёт на /', async () => {
      const { fetchMock, queryClient } = renderInviteWithSession(() =>
        jsonResponse(201, NEW_MEMBER),
      );

      await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      expect(await screen.findByText(HOME)).toBeDefined();
      expect(screen.queryByText(LOGIN)).toBeNull();
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([LOOKUP_ROUTE, ACCEPT_ROUTE]);
      expect(queryClient.getQueryData(meQueryKey)).toEqual(NEW_MEMBER);
      expectSecretOnlyInBodies(fetchMock, FAKE_TOKEN, [LOOKUP_ROUTE, ACCEPT_ROUTE]);
      expectNotInMarkup(FAKE_TOKEN);
      expectNotPersisted(FAKE_TOKEN, queryClient);
    });

    // F-28 (ревью T080): кэш прочих запросов прежней сессии удалён до показа страницы семьи.
    it('F-28, FR-031: успешное принятие удаляет кэш ["family","members"] и ["invitations"] прежней сессии', async () => {
      const { queryClient } = renderInviteWithSession(() => jsonResponse(201, NEW_MEMBER));
      seedPreviousSessionCache(queryClient);

      await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      expect(await screen.findByText(HOME)).toBeDefined();
      expectPreviousSessionCacheRemoved(queryClient);
      expect(queryClient.getQueryData(meQueryKey)).toEqual(NEW_MEMBER);
    });

    it.each(['ru', 'en'] as const)(
      'T050, E-10, FR-005, US5-4: тело запроса соответствует invitationAcceptBodySchema, language = %s',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock, queryClient } = renderInvite({
          accept: () => errorResponse(500, 'INTERNAL_ERROR'),
        });

        await fillForm(language, {
          email: '  Boris@Example.TEST ',
          password: ' pass word 1 ',
          displayName: 'Борис',
        });
        fireEvent.click(await findSubmit(language));

        await waitFor(() => {
          expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
        });
        const body = jsonBody(requestsTo(fetchMock, 'POST', ACCEPT_PATH)[0]);
        expect(Object.keys(body).sort()).toEqual(
          ['displayName', 'email', 'language', 'password', 'token'].sort(),
        );
        // Email обрезан и приведён к нижнему регистру до запроса; пароль не обрезается (FR-004).
        expect(body).toEqual({
          token: FAKE_TOKEN,
          email: 'boris@example.test',
          password: ' pass word 1 ',
          displayName: 'Борис',
          language,
        });
        expect(invitationAcceptBodySchema.parse(body)).toEqual(body);
        expectSecretOnlyInBodies(fetchMock, FAKE_TOKEN, [LOOKUP_ROUTE, ACCEPT_ROUTE]);
        expectNotInMarkup(FAKE_TOKEN);
        expectNotPersisted(FAKE_TOKEN, queryClient);
      },
    );

    it.each([
      ['EMAIL_TAKEN', 409, 'errors.emailTaken', 'ru'],
      ['EMAIL_TAKEN', 409, 'errors.emailTaken', 'en'],
      ['RATE_LIMITED', 429, 'errors.rateLimited', 'ru'],
      ['ALREADY_IN_FAMILY', 409, 'errors.alreadyInFamily', 'ru'],
      ['INVITATION_INVALID', 410, 'errors.invitationInvalid', 'ru'],
      ['INTERNAL_ERROR', 500, 'errors.generic', 'ru'],
    ] as const)(
      'T050, US3-11, FR-035, FR-020: ошибка принятия %s (%i) показывает %s (%s) в role="alert"',
      async (code, status, key, language) => {
        await i18n.changeLanguage(language);
        const { fetchMock, queryClient } = renderInvite({
          accept: () => errorResponse(status, code),
        });

        await fillForm(language);
        fireEvent.click(await findSubmit(language));

        await findAlert(text(language, key));
        expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
        expect(screen.queryByText(HOME)).toBeNull();
        expect(queryClient.getQueryData(meQueryKey) ?? null).toBeNull();
      },
    );

    it.each([
      ['EMAIL_TAKEN', 409],
      ['RATE_LIMITED', 429],
    ] as const)(
      'T050, FR-035: после %s форма готова к повтору — значения сохранены, кнопка доступна',
      async (code, status) => {
        renderInvite({ accept: () => errorResponse(status, code) });

        const inputs = await fillForm('ru');
        const submit = await findSubmit('ru');
        fireEvent.click(submit);

        await screen.findByRole('alert');
        expect(inputs.email.value).toBe(VALID.email);
        expect(inputs.displayName.value).toBe(VALID.displayName);
        await waitFor(() => {
          expect(submit.disabled).toBe(false);
        });
      },
    );

    it('U-3, FR-035: EMAIL_TAKEN — ошибка поля email, фокус в нём, общей ошибки формы нет', async () => {
      renderInvite({ accept: () => errorResponse(409, 'EMAIL_TAKEN') });

      const inputs = await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs.email)).toBe(text('ru', 'errors.emailTaken'));
      });
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(document.activeElement).toBe(inputs.email);
    });

    it('T050: сетевая ошибка принятия показывает errors.generic в role="alert"', async () => {
      const { fetchMock } = renderInvite({
        accept: () => {
          throw new TypeError('Failed to fetch');
        },
      });

      await fillForm('ru');
      const submit = await findSubmit('ru');
      fireEvent.click(submit);

      await findAlert(text('ru', 'errors.generic'));
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    });

    it('T050, E-10: VALIDATION_ERROR с fields показывает текст errors.validation.* у своих полей', async () => {
      renderInvite({
        accept: () =>
          errorResponse(400, 'VALIDATION_ERROR', [
            { path: 'email', code: 'invalid_format' },
            { path: 'password', code: 'too_big' },
            // Неизвестный код клиент обязан принять: общий текст (contracts/api.md, «Типы»).
            { path: 'displayName', code: 'some_future_code' },
          ]),
      });

      const inputs = await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs.email)).toBe(text('ru', 'errors.validation.invalid_format'));
      });
      expect(fieldErrorText(inputs.password)).toBe(text('ru', 'errors.validation.too_big'));
      expect(fieldErrorText(inputs.displayName)).toBe(text('ru', 'errors.validation.generic'));
      expect(screen.queryByText(HOME)).toBeNull();
    });

    it('T050, E-10: VALIDATION_ERROR с пустым fields показывает errors.validation.generic в role="alert"', async () => {
      renderInvite({ accept: () => errorResponse(400, 'VALIDATION_ERROR', []) });

      await fillForm('ru');
      fireEvent.click(await findSubmit('ru'));

      await findAlert(text('ru', 'errors.validation.generic'));
      expect(screen.queryByText(HOME)).toBeNull();
    });

    it.each([
      ['password', 'abcdefghi'],
      ['password', ''],
      ['password', 'a'.repeat(129)],
      ['email', ''],
      ['email', 'not-an-email'],
      ['displayName', ''],
      // Имя — 1…80 символов после обрезки пробелов.
      ['displayName', '   '],
      ['displayName', 'я'.repeat(81)],
    ] as const)(
      'T050, US3-7, FR-004: поле %s со значением "%s" показывает ошибку этого поля без запроса E-10',
      async (field, value) => {
        const { fetchMock } = renderInvite({ accept: () => jsonResponse(201, NEW_MEMBER) });

        const inputs = await fillForm('ru', { [field]: value });
        fireEvent.click(await findSubmit('ru'));

        await waitFor(() => {
          expect(fieldErrorText(inputs[field])).toBeTruthy();
        });
        for (const other of FIELD_NAMES.filter((name) => name !== field)) {
          expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
        }
        // Приглашение остаётся действующим: запрос не отправлен.
        expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
        expect(screen.queryByText(HOME)).toBeNull();
      },
    );

    it('T050: ошибка поля снимается после исправления и успешной отправки', async () => {
      const { fetchMock } = renderInviteWithSession(() => jsonResponse(201, NEW_MEMBER));

      const inputs = await fillForm('ru', { password: 'short' });
      const submit = await findSubmit('ru');
      fireEvent.click(submit);
      await waitFor(() => {
        expect(fieldErrorText(inputs.password)).toBeTruthy();
      });
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);

      fireEvent.change(inputs.password, { target: { value: VALID.password } });
      fireEvent.click(submit);

      expect(await screen.findByText(HOME)).toBeDefined();
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
    });

    it('T050: кнопка недоступна во время отправки — повторной отправки нет', async () => {
      const pending = deferredResponse();
      const { fetchMock } = renderInvite({ accept: () => pending.promise });

      await fillForm('ru');
      const submit = await findSubmit('ru');
      const form = submit.closest('form');
      expect(form).not.toBeNull();
      fireEvent.click(submit);

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
      });
      expect(submit.disabled).toBe(true);

      fireEvent.click(submit);
      if (form) fireEvent.submit(form);
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);

      pending.resolve(errorResponse(409, 'EMAIL_TAKEN'));
      await findAlert(text('ru', 'errors.emailTaken'));
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
      // Токен проверяется один раз: повторная отправка формы E-9 не вызывает.
      expect(requestsTo(fetchMock, 'POST', LOOKUP_PATH)).toHaveLength(1);
      await waitFor(() => {
        expect(submit.disabled).toBe(false);
      });
    });
  });
});

// F5 T061 · User Story 6, невидимые символы в отображаемом имени (specs/006-wishlist-access/spec.md
// FR-043…FR-045, Clarifications: имя — при вступлении по приглашению; contracts/api.md,
// «Невидимые символы»; research.md R-16). E-10: `invitationAcceptBodySchema.displayName` —
// `displayNameSchema`.
describe('InvitePage F5 T061: невидимые символы в имени (FR-043…FR-045)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  it.each(INVISIBLE_ONLY)(
    'F5 T061 FR-045: имя только из символов FR-043 (%s) — errors.validation.too_small под полем, запроса E-10 нет',
    async (_name, value) => {
      const { fetchMock } = renderInvite({ accept: () => jsonResponse(201, NEW_MEMBER) });

      const inputs = await fillForm('ru', { displayName: value });
      fireEvent.click(await findSubmit('ru'));

      await waitFor(() => {
        expect(fieldErrorText(inputs.displayName)).toBe(text('ru', 'errors.validation.too_small'));
      });
      for (const other of FIELD_NAMES.filter((name) => name !== 'displayName')) {
        expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
      }
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
    },
  );

  it('F5 T061 AC-18, FR-043: имя «А{U+202E}Б{U+200B}В» уходит в E-10 как «АБВ»', async () => {
    const { fetchMock } = renderInvite({ accept: () => errorResponse(500, 'INTERNAL_ERROR') });

    await fillForm('ru', { displayName: INVISIBLE_MIXED });
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', ACCEPT_PATH)[0]);
    expect(body.displayName).toBe(INVISIBLE_MIXED_CLEAN);
    expect(body.token).toBe(FAKE_TOKEN);
  });
});

// F7 T068 · имена на входе (specs/005-admin-panel/spec.md FR-044; contracts/api.md, «Имена на
// входе»; research.md R-19). E-10: форма проверяется `invitationAcceptBodySchema` до запроса.
describe('InvitePage F7 T068: управляющие символы в имени (FR-044)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  // tasks.md T068 задаёт «Имя\nФамилия», но `<input type="text">` удаляет переводы строки из
  // значения (HTML, санитизация значения; jsdom так же): в форму доходит «ИмяФамилия». Тот же
  // случай «управляющий символ внутри» проверяется табуляцией — она в значении остаётся.
  it('T068 FR-044: имя «Имя{U+0009}Фамилия» — errors.validation.invalid_format под полем, запроса E-10 нет', async () => {
    const { fetchMock } = renderInvite({ accept: () => jsonResponse(201, NEW_MEMBER) });

    const inputs = await fillForm('ru', { displayName: 'Имя\tФамилия' });
    expect(inputs.displayName.value).toBe('Имя\tФамилия');
    fireEvent.click(await findSubmit('ru'));

    await waitFor(() => {
      expect(fieldErrorText(inputs.displayName)).toBe(
        text('ru', 'errors.validation.invalid_format'),
      );
    });
    for (const other of FIELD_NAMES.filter((name) => name !== 'displayName')) {
      expect(inputs[other].getAttribute('aria-invalid')).not.toBe('true');
    }
    expect(requestsTo(fetchMock, 'POST', ACCEPT_PATH)).toHaveLength(0);
  });
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 InvitePage: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
  });

  it('F6 T016 R-13, FR-012: проверка токена и отказ принятия — сигнала нет; успешное принятие — один сигнал changed', async () => {
    let attempts = 0;
    const tab = openOtherTab();
    renderInviteWithSession(() => {
      attempts += 1;
      return attempts === 1 ? errorResponse(409, 'EMAIL_TAKEN') : jsonResponse(201, NEW_MEMBER);
    });

    await fillForm('ru');
    await expectNoSignal(tab);
    fireEvent.click(await findSubmit('ru'));
    await findAlert(text('ru', 'errors.emailTaken'));
    await expectNoSignal(tab);

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    expect(await screen.findByText(HOME)).toBeDefined();
    await expectOneSignal(tab);
  });

  it('F6 T043-1, R-13: успешный ответ не по контракту — сигнал отправлен: cookie уже сменилась', async () => {
    const tab = openOtherTab();
    renderInviteWithSession(() => jsonResponse(201, {}));

    await fillForm('ru');
    fireEvent.click(await findSubmit('ru'));
    await findAlert(text('ru', 'errors.generic'));
    await expectOneSignal(tab);
  });
});
