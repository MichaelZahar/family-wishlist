import { MutationObserver, type QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { meQueryKey } from '../auth/use-me';
import { makeMe } from '../test/render';
import { ApiError, type ApiErrorCode } from './client';
import { createQueryClient } from './query-client';
import { familyMembersQueryKey } from './query-keys';

describe('createQueryClient', () => {
  it('T023: повтор запросов выключен', () => {
    expect(createQueryClient().getDefaultOptions().queries?.retry).toBe(false);
  });

  it('T023: каждый вызов создаёт новый QueryClient', () => {
    expect(createQueryClient()).not.toBe(createQueryClient());
  });
});

// F7 T014: глобальный 401 (specs/005-admin-panel/research.md, R-11; FR-012; US4 сценарий 5).
// Отказ `UNAUTHENTICATED` любого запроса или мутации — участник удалён или сессия истекла:
// кэш, кроме `me`, удаляется (как removePreviousSessionCache), `me` = null — RequireAuth ведёт
// на /login. Данные фикстур вымышленные (C14).

const OTHER_KEY = ['wishes', 'pool'] as const;
const FAILING_KEY = ['family', 'members', 'failing'] as const;
const MEMBERS = { members: [{ profileId: 'p-1', displayName: 'Борис', role: 'member' }] };
const POOL = { wishes: [], nextCursor: null };

function seed(queryClient: QueryClient) {
  const me = makeMe();
  queryClient.setQueryData(meQueryKey, me);
  queryClient.setQueryData(familyMembersQueryKey, MEMBERS);
  queryClient.setQueryData(OTHER_KEY, POOL);
  return me;
}

function cachedKeys(queryClient: QueryClient): string[] {
  return queryClient
    .getQueryCache()
    .getAll()
    .map((query) => JSON.stringify(query.queryKey))
    .sort();
}

async function failQuery(queryClient: QueryClient, error: Error): Promise<void> {
  await queryClient
    .fetchQuery({ queryKey: FAILING_KEY, queryFn: () => Promise.reject(error) })
    .catch(() => undefined);
}

async function failMutation(queryClient: QueryClient, error: Error): Promise<void> {
  const observer = new MutationObserver(queryClient, {
    mutationFn: () => Promise.reject(error),
  });
  await observer.mutate().catch(() => undefined);
}

const UNAUTHENTICATED = new ApiError('UNAUTHENTICATED', 401);

const OTHER_API_ERRORS: [ApiErrorCode, number][] = [
  ['FORBIDDEN', 403],
  ['NOT_FOUND', 404],
  ['LAST_ADMIN', 409],
  ['VALIDATION_ERROR', 400],
  ['INVALID_EMAIL_OR_PASSWORD', 401],
];

const UNCHANGED: [string, Error][] = [
  ...OTHER_API_ERRORS.map(([code, status]): [string, Error] => [
    `ApiError ${code}`,
    new ApiError(code, status),
  ]),
  ['сетевой сбой (TypeError)', new TypeError('Failed to fetch')],
  [
    'не ApiError с code UNAUTHENTICATED',
    Object.assign(new Error('UNAUTHENTICATED'), { code: 'UNAUTHENTICATED', status: 401 }),
  ],
];

describe('F7 T014 R-11 глобальный 401: запросы', () => {
  it('F7 T014 R-11 FR-012: запрос с ApiError UNAUTHENTICATED → me = null, кэш остальных запросов удалён', async () => {
    const queryClient = createQueryClient();
    seed(queryClient);

    await failQuery(queryClient, UNAUTHENTICATED);

    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(cachedKeys(queryClient)).toEqual([JSON.stringify(meQueryKey)]);
  });

  it.each(UNCHANGED)('F7 T014 R-11: запрос с ошибкой «%s» кэш не меняет', async (_, error) => {
    const queryClient = createQueryClient();
    const me = seed(queryClient);

    await failQuery(queryClient, error);

    expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
    expect(queryClient.getQueryData(familyMembersQueryKey)).toEqual(MEMBERS);
    expect(queryClient.getQueryData(OTHER_KEY)).toEqual(POOL);
  });
});

describe('F7 T014 R-11 глобальный 401: мутации', () => {
  it('F7 T014 R-11 FR-012: мутация с ApiError UNAUTHENTICATED → me = null, кэш остальных запросов удалён', async () => {
    const queryClient = createQueryClient();
    seed(queryClient);

    await failMutation(queryClient, UNAUTHENTICATED);

    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(cachedKeys(queryClient)).toEqual([JSON.stringify(meQueryKey)]);
  });

  it.each(UNCHANGED)('F7 T014 R-11: мутация с ошибкой «%s» кэш не меняет', async (_, error) => {
    const queryClient = createQueryClient();
    const me = seed(queryClient);

    await failMutation(queryClient, error);

    expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
    expect(queryClient.getQueryData(familyMembersQueryKey)).toEqual(MEMBERS);
    expect(queryClient.getQueryData(OTHER_KEY)).toEqual(POOL);
  });
});

// Сессии в кэше уже нет (`me` = null): повторный 401 ничего не удаляет, иначе удалённый запрос
// с живым наблюдателем (страницы вне RequireAuth) перезапрашивается по кругу.
describe('F7 T014 R-11 глобальный 401 при me = null', () => {
  function seedSignedOut(queryClient: QueryClient) {
    queryClient.setQueryData(meQueryKey, null);
    queryClient.setQueryData(familyMembersQueryKey, MEMBERS);
    queryClient.setQueryData(OTHER_KEY, POOL);
  }

  function expectUntouched(queryClient: QueryClient) {
    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(queryClient.getQueryData(familyMembersQueryKey)).toEqual(MEMBERS);
    expect(queryClient.getQueryData(OTHER_KEY)).toEqual(POOL);
  }

  it('F7 T014 R-11: запрос с ApiError UNAUTHENTICATED при me = null кэш не трогает', async () => {
    const queryClient = createQueryClient();
    seedSignedOut(queryClient);

    await failQuery(queryClient, UNAUTHENTICATED);

    expectUntouched(queryClient);
    expect(queryClient.getQueryCache().find({ queryKey: FAILING_KEY })).toBeDefined();
  });

  it('F7 T014 R-11: мутация с ApiError UNAUTHENTICATED при me = null кэш не трогает', async () => {
    const queryClient = createQueryClient();
    seedSignedOut(queryClient);

    await failMutation(queryClient, UNAUTHENTICATED);

    expectUntouched(queryClient);
  });

  it('F7 T014 R-11: запрос с наблюдателем и 401 при me = null выполняется один раз, цикла нет', async () => {
    const queryClient = createQueryClient();
    seedSignedOut(queryClient);
    let calls = 0;
    const observer = new QueryObserver(queryClient, {
      queryKey: FAILING_KEY,
      queryFn: () => {
        calls += 1;
        return Promise.reject(UNAUTHENTICATED);
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);

    try {
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(calls).toBe(1);
      expect(observer.getCurrentResult().error).toBe(UNAUTHENTICATED);
      expectUntouched(queryClient);
    } finally {
      unsubscribe();
    }
  });
});

// Находка I-2 ревью безопасности T035 (R-11; FR-012): после глобального `UNAUTHENTICATED` в кэше
// мутаций не остаётся мутаций прежней сессии — их переменные (имена, тела запросов) и ошибки
// не доступны следующему пользователю вкладки. Данные вымышленные (C14).
describe('F7 T035 I-2 глобальный 401: кэш мутаций', () => {
  const PREVIOUS_VARIABLES = { displayName: 'данные прежней сессии' };

  async function seedMutation(queryClient: QueryClient): Promise<void> {
    const observer = new MutationObserver(queryClient, {
      mutationFn: (variables: typeof PREVIOUS_VARIABLES) => Promise.resolve(variables),
    });
    await observer.mutate(PREVIOUS_VARIABLES);
    expect(queryClient.getMutationCache().getAll().length).toBeGreaterThan(0);
  }

  it('F7 T035 I-2, R-11: запрос с ApiError UNAUTHENTICATED → кэш мутаций пуст', async () => {
    const queryClient = createQueryClient();
    seed(queryClient);
    await seedMutation(queryClient);

    await failQuery(queryClient, UNAUTHENTICATED);

    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(queryClient.getMutationCache().getAll().length).toBe(0);
  });

  it('F7 T035 I-2, R-11: мутация с ApiError UNAUTHENTICATED → кэш мутаций пуст, включая её саму', async () => {
    const queryClient = createQueryClient();
    seed(queryClient);
    await seedMutation(queryClient);

    await failMutation(queryClient, UNAUTHENTICATED);

    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    expect(queryClient.getMutationCache().getAll().length).toBe(0);
  });

  it.each(UNCHANGED)(
    'F7 T035 I-2, R-11: мутация с ошибкой «%s» кэш мутаций не очищает',
    async (_, error) => {
      const queryClient = createQueryClient();
      seed(queryClient);
      await seedMutation(queryClient);

      await failMutation(queryClient, error);

      expect(queryClient.getMutationCache().getAll().length).toBe(2);
    },
  );
});
