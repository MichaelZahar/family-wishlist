import { type LinkParseResult, wishSchema, type Wish } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Link, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { wishesQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, jsonBody, requestsTo, text } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileLabel,
  findProfileLabel,
  MANAGER,
  profileHeaderOf,
} from '../test/profiles';
import { WishCreatePage } from './WishCreatePage';

// T021 · User Story 1, W-2 `POST /api/wishes` (R-15; contracts/api.md, «Страницы web»).
// Данные вымышленные (C14).

const CREATE_ROUTE = 'POST /api/wishes';
const POOL = 'страница пула';

const CREATED: Wish = wishSchema.parse({
  id: '00000000-0000-4000-8000-000000000201',
  title: 'Кружка',
  description: null,
  url: 'https://example.test/mug',
  price: '1500.50',
  currency: 'AED',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
  gifted: false,
});

// Загруженный ранее пул: после W-2 он устарел (R-15).
const CACHED_POOL = { pages: [{ wishes: [], nextCursor: null }], pageParams: [undefined] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes/new" element={<WishCreatePage />} />
      <Route path="/wishes" element={<p>{POOL}</p>} />
    </Routes>
  );
}

function renderCreate(create: FetchHandler) {
  const result = renderWithProviders(<TestRoutes />, {
    route: '/wishes/new',
    handlers: { [CREATE_ROUTE]: create },
  });
  result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
  return result;
}

async function findField(key: string): Promise<HTMLElement> {
  return screen.findByLabelText(text('ru', key));
}

async function fillAndSubmit() {
  fireEvent.change(await findField('wishes.form.title'), { target: { value: '  Кружка ' } });
  fireEvent.change(await findField('wishes.form.url'), {
    target: { value: ' https://example.test/mug ' },
  });
  fireEvent.change(await findField('wishes.form.price'), { target: { value: '1 500,50' } });
  fireEvent.change(await findField('wishes.form.currency'), { target: { value: 'AED' } });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'wishes.form.save') }));
}

describe('WishCreatePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T021, N-UX-04: заголовок страницы — wishes.new.title', async () => {
    renderCreate(() => jsonResponse(201, CREATED));
    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.new.title') }),
    ).toBeDefined();
  });

  it('T021, AC-1, AC-2, W-2: создание отправляет POST /api/wishes с обработанными полями', async () => {
    const { fetchMock } = renderCreate(() => jsonResponse(201, CREATED));
    await fillAndSubmit();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishes')[0]);
    expect(body.title).toBe('Кружка');
    expect(body.url).toBe('https://example.test/mug');
    expect(body.price).toBe('1500.50');
    expect(body.currency).toBe('AED');
  });

  it("T021, R-15, US1-8: успешное создание ведёт на /wishes и инвалидирует ['wishes']", async () => {
    const { queryClient } = renderCreate(() => jsonResponse(201, CREATED));
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);

    await fillAndSubmit();

    expect(await screen.findByText(POOL)).toBeDefined();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it('T021, AC-6, FR-012: 400 VALIDATION_ERROR с fields — ошибка под полем, переход не выполняется', async () => {
    const { fetchMock, queryClient } = renderCreate(() =>
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'url', code: 'invalid_format' }]),
    );
    await fillAndSubmit();

    const url = await findField('wishes.form.url');
    await waitFor(() => {
      expect(fieldErrorText(url)).toBe(text('ru', 'wishes.form.errors.urlInvalid'));
    });
    expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    expect(screen.queryByText(POOL)).toBeNull();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });
});

// F3 T039 · R-5, R-21; FR-006, FR-009, FR-010; US1 сценарии 6–7 (specs/004-link-parsing;
// contracts/api.md, «Страницы web»). W-2 получает `imageUrl`, `store`, `parseStatus` состояния
// формы и ссылку как вставлена; разбор W-6 отменяется только после успешного W-2 (решение M1).

const PARSE_ROUTE = 'POST /api/wishes/parse';
const AWAY = 'Уйти со страницы';
// Ссылка с query и фрагментом: в W-2 — посимвольно как вставлена (FR-009).
const LINK = 'https://www.shop.test/item/1?color=black&size=M#reviews';

const FOUND: Extract<LinkParseResult, { status: 'success' | 'partial' }> = {
  status: 'success',
  title: 'Наушники',
  price: '34990',
  currency: 'RUB',
  imageUrl: 'https://img.shop.test/a.jpg',
  store: 'Shop',
};

type ParseCall = { signal: AbortSignal | null | undefined; respond: (response: Response) => void };

function renderCreateWithParse(create: FetchHandler) {
  const calls: ParseCall[] = [];
  const result = renderWithProviders(
    <>
      <Link to="/wishes">{AWAY}</Link>
      <TestRoutes />
    </>,
    {
      route: '/wishes/new',
      handlers: {
        [CREATE_ROUTE]: create,
        [PARSE_ROUTE]: (init) =>
          new Promise<Response>((resolve) => {
            calls.push({ signal: init?.signal, respond: resolve });
          }),
      },
    },
  );
  return { ...result, calls };
}

async function pasteLink(value: string = LINK) {
  const input = await findField('wishes.form.url');
  fireEvent.paste(input, { clipboardData: { getData: () => value, types: ['text/plain'] } });
  fireEvent.change(input, { target: { value } });
}

async function waitForParse(calls: ParseCall[]) {
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
}

function save() {
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishes.form.save') }));
}

function expectEmpty(value: unknown) {
  expect([undefined, null, '']).toContain(value);
}

describe('WishCreatePage F3 T039: разбор и W-2', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('R-5, FR-009: тело W-2 — поля ответа разбора, imageUrl, store, parseStatus и ссылка как вставлена', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() => jsonResponse(201, CREATED));
    await pasteLink();
    await waitForParse(calls);
    calls[0]?.respond(jsonResponse(200, FOUND));
    await waitFor(async () => {
      expect((await findField('wishes.form.title')) as HTMLInputElement).toHaveProperty(
        'value',
        FOUND.title,
      );
    });

    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishes')[0]);
    expect(body).toMatchObject({
      title: FOUND.title,
      url: LINK,
      price: FOUND.price,
      currency: FOUND.currency,
      imageUrl: FOUND.imageUrl,
      store: FOUND.store,
      parseStatus: 'success',
    });
    expect(await screen.findByText(POOL)).toBeDefined();
  });

  it('R-5: ответ failed — W-2 с parseStatus failed, без картинки и магазина', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() => jsonResponse(201, CREATED));
    fireEvent.change(await findField('wishes.form.title'), { target: { value: 'Кружка' } });
    await pasteLink();
    await waitForParse(calls);
    calls[0]?.respond(jsonResponse(200, { status: 'failed' }));
    await screen.findByText(text('ru', 'wishes.form.parseFailed'));

    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishes')[0]);
    expect(body.url).toBe(LINK);
    expect(body.parseStatus).toBe('failed');
    expectEmpty(body.imageUrl);
    expectEmpty(body.store);
  });

  it('FR-006, US1 сценарий 6: сохранение до ответа W-6 — parseStatus not_parsed, картинки нет, W-6 отменён', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() => jsonResponse(201, CREATED));
    fireEvent.change(await findField('wishes.form.title'), { target: { value: 'Кружка' } });
    await pasteLink();
    await waitForParse(calls);

    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishes')[0]);
    expect(body.title).toBe('Кружка');
    expect(body.url).toBe(LINK);
    expect(body.parseStatus).toBe('not_parsed');
    expectEmpty(body.imageUrl);
    expectEmpty(body.store);
    await waitFor(() => {
      expect(calls[0]?.signal?.aborted).toBe(true);
    });
    expect(await screen.findByText(POOL)).toBeDefined();
  });

  it('M1, FR-006: W-2 с ответом 400 — W-6 не отменён, ответ разбора заполняет пустые поля', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() =>
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'title', code: 'too_big' }]),
    );
    fireEvent.change(await findField('wishes.form.title'), { target: { value: 'Кружка' } });
    await pasteLink();
    await waitForParse(calls);

    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    await waitFor(() => {
      expect(fieldErrorText(screen.getByLabelText(text('ru', 'wishes.form.title')))).toBe(
        text('ru', 'errors.validation.too_big'),
      );
    });
    expect(calls[0]?.signal?.aborted).toBe(false);

    calls[0]?.respond(jsonResponse(200, FOUND));

    await waitFor(async () => {
      expect((await findField('wishes.form.price')) as HTMLInputElement).toHaveProperty(
        'value',
        FOUND.price,
      );
    });
    expect(screen.queryByText(POOL)).toBeNull();
  });

  it('US1 сценарий 7: уход со страницы без сохранения — W-2 не отправлен, W-6 отменён', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() => jsonResponse(201, CREATED));
    await pasteLink();
    await waitForParse(calls);

    fireEvent.click(screen.getByRole('link', { name: AWAY }));

    expect(await screen.findByText(POOL)).toBeDefined();
    expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(0);
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  it('US1 сценарий 7: разбор заполнил форму, уход без сохранения — W-2 не отправлен', async () => {
    const { fetchMock, calls } = renderCreateWithParse(() => jsonResponse(201, CREATED));
    await pasteLink();
    await waitForParse(calls);
    calls[0]?.respond(jsonResponse(200, FOUND));
    await waitFor(async () => {
      expect((await findField('wishes.form.title')) as HTMLInputElement).toHaveProperty(
        'value',
        FOUND.title,
      );
    });

    fireEvent.click(screen.getByRole('link', { name: AWAY }));

    expect(await screen.findByText(POOL)).toBeDefined();
    expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(0);
  });
});

// F8 T033 · создание желания в пуле выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-009, FR-012, FR-041; US2 сценарии 1, 8). Страница
// под `/profiles/:profileId` (`ProfileRoute`) отправляет W-2 с `X-Profile-Id`, после `201` ведёт в
// пул того же профиля и инвалидирует его ключ; W-6 заголовок не получает (R-2, FR-017).
// Данные вымышленные (C14).
describe('F8 T033 WishCreatePage: выбранный профиль', () => {
  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishes/new" element={<WishCreatePage />} />
          <Route path="/wishes" element={<p>{POOL}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishes/new" element={<WishCreatePage />} />
            <Route path="wishes" element={<p>{POOL}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileCreate(route: string, children = [CHILD]) {
    const parses: ParseCall[] = [];
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        [CREATE_ROUTE]: () => jsonResponse(201, CREATED),
        [PARSE_ROUTE]: (init) =>
          new Promise<Response>((resolve) => {
            parses.push({ signal: init?.signal, respond: resolve });
          }),
      },
    });
    result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
    result.queryClient.setQueryData(wishesQueryKey(CHILD.id), CACHED_POOL);
    return { ...result, parses };
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T033 FR-012, US2 сценарий 1: W-2 со страницы ребёнка — с X-Profile-Id; переход в /profiles/<ребёнок>/wishes; инвалидирован пул ребёнка, свой — нет', async () => {
    const { fetchMock, queryClient } = renderProfileCreate(`/profiles/${CHILD.id}/wishes/new`);

    await fillAndSubmit();

    expect(await screen.findByText(POOL)).toBeDefined();
    const created = requestsTo(fetchMock, 'POST', '/api/wishes');
    expect(created).toHaveLength(1);
    expect(profileHeaderOf(created[0])).toBe(CHILD.id);
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    expect(queryClient.getQueryState(wishesQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T033 FR-011: W-2 со своей страницы — без X-Profile-Id; переход на /wishes; пул ребёнка не инвалидирован', async () => {
    const { fetchMock, queryClient } = renderProfileCreate('/wishes/new');

    await fillAndSubmit();

    expect(await screen.findByText(POOL)).toBeDefined();
    expect(profileHeaderOf(requestsTo(fetchMock, 'POST', '/api/wishes')[0])).toBeNull();
    expect(currentPath()).toBe('/wishes');
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishesQueryKey(CHILD.id))?.isInvalidated).toBe(false);
  });

  it('F8 T033 FR-041, US2 сценарий 8: две вкладки — своя и ребёнка; каждое желание уходит в профиль своей вкладки', async () => {
    const own = renderProfileCreate('/wishes/new');
    await fillAndSubmit();
    expect(await screen.findByText(POOL)).toBeDefined();
    const ownCreate = requestsTo(own.fetchMock, 'POST', '/api/wishes')[0];
    own.unmount();

    const child = renderProfileCreate(`/profiles/${CHILD.id}/wishes/new`);
    await fillAndSubmit();
    expect(await screen.findByText(POOL)).toBeDefined();
    const childCreate = requestsTo(child.fetchMock, 'POST', '/api/wishes')[0];

    expect(profileHeaderOf(ownCreate)).toBeNull();
    expect(profileHeaderOf(childCreate)).toBe(CHILD.id);
  });

  it('F8 T033 R-2, FR-017: разбор ссылки W-6 со страницы ребёнка — без X-Profile-Id', async () => {
    const { fetchMock, parses } = renderProfileCreate(`/profiles/${CHILD.id}/wishes/new`);
    await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.new.title') });

    await pasteLink();
    await waitForParse(parses);

    expect(profileHeaderOf(requestsTo(fetchMock, 'POST', '/api/wishes/parse')[0])).toBeNull();
    parses[0]?.respond(jsonResponse(200, { status: 'failed' }));
  });

  it('F8 T033 FR-009: на странице ребёнка — метка «Профиль: <имя ребёнка>»', async () => {
    renderProfileCreate(`/profiles/${CHILD.id}/wishes/new`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T033 FR-009, I1: без управляемых детей на своей странице метки нет, как в F2', async () => {
    renderProfileCreate('/wishes/new', []);

    await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.new.title') });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});
