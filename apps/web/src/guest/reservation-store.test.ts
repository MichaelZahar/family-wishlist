import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MINUTE,
  OWN_TOKEN,
  record,
  SECOND_OWN_TOKEN,
  seedRecords,
  STORAGE_KEY,
  storedRecords,
  TOKEN_FORMAT,
} from '../test/guest-reservations';
import type * as Store from './reservation-store';

// F6 T049 · записи гостевых броней браузера (specs/010-reservations/research.md, R-3, R-12, таблица
// «Событие · Запись», S-4; spec.md FR-029, FR-030, FR-037). Данные вымышленные (C14).
//
// Интерфейс `apps/web/src/guest/reservation-store.ts` (реализует T057); запись —
// `{ token, sentAt, confirmed }`, `sentAt` — `Date.now()`:
//   `readGuestReservation(wishId)` — запись или `undefined`;
//   `listGuestReservations()` — `{ wishId, token, sentAt, confirmed }[]`, порядок не задан;
//   `startGuestReservation(wishId)` — перед G-3: создаёт запись или обновляет `sentAt`
//     неподтверждённой, возвращает запись;
//   `confirmGuestReservation(wishId, token)` — G-3 `204`, G-4 `200`;
//   `forgetGuestReservation(wishId, token)` — G-3 `409`, G-5 `204` и `404`;
//   `forgetMissingGuestReservation(wishId, token)` — G-4 `404`, порог 1 минута.
// G-3 `404`, `429`, `5xx`, сбой сети функций не вызывают — `api/public.test.ts`.

const WISH_ID = '00000000-0000-4000-8000-000000000f21';
const OTHER_WISH_ID = '00000000-0000-4000-8000-000000000f22';
const NOW = new Date('2027-03-14T09:00:00.000Z').getTime();

// Новый экземпляр модуля — страница открыта заново: память прежней страницы потеряна.
async function openPage(): Promise<typeof Store> {
  vi.resetModules();
  return import('./reservation-store');
}

function breakStorage(...methods: ('getItem' | 'setItem' | 'removeItem')[]): void {
  for (const method of methods) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
  }
}

describe('F6 T049 reservation-store', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  describe('отправка G-3', () => {
    it('F6 T049 R-3, R-12: записи нет — новый токен из 32 байт crypto.getRandomValues, base64url; запись уже в localStorage', async () => {
      const random = vi
        .spyOn(crypto, 'getRandomValues')
        .mockImplementation(<T extends ArrayBufferView | null>(bytes: T): T => {
          // 0xFB, 0xFF, … дают в base64 `+`, `/` и `=`: проверяется замена на base64url.
          if (bytes instanceof Uint8Array) bytes.set(bytes.map((_, i) => (i % 2 ? 0xff : 0xfb)));
          return bytes;
        });
      const store = await openPage();

      const started = store.startGuestReservation(WISH_ID);

      expect(random).toHaveBeenCalledTimes(1);
      expect(random.mock.calls[0]?.[0]?.byteLength).toBe(32);
      // 0xFB, 0xFF × 16 в base64url без дополнения.
      const expected = '-__7__v_-__7__v_-__7__v_-__7__v_-__7__v_-_8';
      expect(started).toEqual({ token: expected, sentAt: NOW, confirmed: false });
      expect(started.token).toMatch(TOKEN_FORMAT);
      expect(storedRecords()).toEqual({ [WISH_ID]: started });
    });

    it('F6 T049 R-3: у каждого желания свой токен', async () => {
      const store = await openPage();

      const first = store.startGuestReservation(WISH_ID);
      const second = store.startGuestReservation(OTHER_WISH_ID);

      expect(first.token).not.toBe(second.token);
      expect(storedRecords()).toEqual({ [WISH_ID]: first, [OTHER_WISH_ID]: second });
    });

    it('F6 T049 R-3, FR-030: не подтверждена — прежний токен и после перезагрузки страницы, sentAt обновлён', async () => {
      const first = (await openPage()).startGuestReservation(WISH_ID);
      vi.setSystemTime(NOW + 5 * MINUTE);

      const repeated = (await openPage()).startGuestReservation(WISH_ID);

      expect(repeated).toEqual({ token: first.token, sentAt: NOW + 5 * MINUTE, confirmed: false });
      expect(storedRecords()).toEqual({ [WISH_ID]: repeated });
    });

    it('F6 T049 R-3, S-4: запись подтверждена — прежний токен не повторяется', async () => {
      seedRecords({ [WISH_ID]: record() });
      const store = await openPage();

      const next = store.startGuestReservation(WISH_ID);

      expect(next.token).toMatch(TOKEN_FORMAT);
      expect(next.token).not.toBe(OWN_TOKEN);
      expect(storedRecords()).toEqual({ [WISH_ID]: next });
      expect(next.confirmed).toBe(false);
    });

    it('F6 T049 S-4, FR-037: после подтверждённой и снятой брони — новый токен', async () => {
      const store = await openPage();
      const first = store.startGuestReservation(WISH_ID);
      store.confirmGuestReservation(WISH_ID, first.token);
      store.forgetMissingGuestReservation(WISH_ID, first.token);

      const next = store.startGuestReservation(WISH_ID);

      expect(next.token).toMatch(TOKEN_FORMAT);
      expect(next.token).not.toBe(first.token);
      expect(next.confirmed).toBe(false);
    });
  });

  describe('ответы G-3, G-4, G-5', () => {
    it('F6 T049 R-12: G-3 204, G-4 200 — confirmed: true, токен и sentAt прежние', async () => {
      const store = await openPage();
      const started = store.startGuestReservation(WISH_ID);
      vi.setSystemTime(NOW + MINUTE);

      store.confirmGuestReservation(WISH_ID, started.token);

      expect(storedRecords()).toEqual({ [WISH_ID]: { ...started, confirmed: true } });
      expect((await openPage()).readGuestReservation(WISH_ID)).toEqual({
        ...started,
        confirmed: true,
      });
    });

    it.each([true, false])(
      'F6 T049 R-12, FR-037: G-3 409, G-5 204 и 404 — запись удалена, запись другого желания прежняя (confirmed: %s)',
      async (confirmed) => {
        const other = record({ token: SECOND_OWN_TOKEN });
        seedRecords({ [WISH_ID]: record({ confirmed, sentAt: NOW }), [OTHER_WISH_ID]: other });
        const store = await openPage();

        store.forgetGuestReservation(WISH_ID, OWN_TOKEN);

        expect(store.readGuestReservation(WISH_ID)).toBeUndefined();
        expect(storedRecords()).toEqual({ [OTHER_WISH_ID]: other });
      },
    );

    it.each<[string, boolean, number, boolean]>([
      ['подтверждена, отправлена только что — удалена', true, 0, false],
      ['не подтверждена, 59 999 мс — остаётся: G-3 может быть в полёте', false, MINUTE - 1, true],
      ['не подтверждена, ровно 1 минута — удалена', false, MINUTE, false],
      ['не подтверждена, час — удалена', false, 60 * MINUTE, false],
    ])('F6 T049 R-12: G-4 404 — %s', async (_title, confirmed, age, stays) => {
      const own = record({ confirmed, sentAt: NOW - age });
      seedRecords({ [WISH_ID]: own });
      const store = await openPage();

      store.forgetMissingGuestReservation(WISH_ID, OWN_TOKEN);

      expect(storedRecords()).toEqual(stays ? { [WISH_ID]: own } : {});
    });
  });

  describe('другая вкладка завела новую бронь', () => {
    it.each([
      'confirmGuestReservation',
      'forgetGuestReservation',
      'forgetMissingGuestReservation',
    ] as const)('F6 T049 R-12: %s с прежним токеном запись не меняет', async (action) => {
      const store = await openPage();
      store.startGuestReservation(WISH_ID);
      const foreign = record({
        token: SECOND_OWN_TOKEN,
        confirmed: action !== 'confirmGuestReservation',
      });
      // Записала другая вкладка: этот экземпляр модуля о записи не знает.
      seedRecords({ [WISH_ID]: foreign });

      store[action](WISH_ID, OWN_TOKEN);

      expect(storedRecords()).toEqual({ [WISH_ID]: foreign });
      expect(store.readGuestReservation(WISH_ID)).toEqual(foreign);
    });

    it('F6 T049 R-12: запись другого желания, которую добавила другая вкладка, не теряется', async () => {
      const store = await openPage();
      const own = store.startGuestReservation(WISH_ID);
      const foreign = record({ token: SECOND_OWN_TOKEN });
      seedRecords({ [WISH_ID]: own, [OTHER_WISH_ID]: foreign });

      store.confirmGuestReservation(WISH_ID, own.token);

      expect(storedRecords()).toEqual({
        [WISH_ID]: { ...own, confirmed: true },
        [OTHER_WISH_ID]: foreign,
      });
    });

    it('F6 T049 R-12: ответ пришёл после удаления записи — запись не создаётся', async () => {
      const store = await openPage();

      store.confirmGuestReservation(WISH_ID, OWN_TOKEN);

      expect(store.readGuestReservation(WISH_ID)).toBeUndefined();
      expect(storedRecords()).toEqual({});
    });
  });

  it('F6 T049 FR-030: listGuestReservations — все записи с wishId; записей нет — пустой список', async () => {
    const store = await openPage();
    expect(store.listGuestReservations()).toEqual([]);
    const first = record({ sentAt: NOW });
    const second = record({ token: SECOND_OWN_TOKEN, confirmed: false });
    seedRecords({ [WISH_ID]: first, [OTHER_WISH_ID]: second });

    const list = store.listGuestReservations();

    expect(list).toHaveLength(2);
    expect(list).toEqual(
      expect.arrayContaining([
        { wishId: WISH_ID, ...first },
        { wishId: OTHER_WISH_ID, ...second },
      ]),
    );
  });

  it('F6 T049 R-12, FR-031: в localStorage — один ключ; в записи только token, sentAt, confirmed', async () => {
    const store = await openPage();
    const { token } = store.startGuestReservation(WISH_ID);
    store.confirmGuestReservation(WISH_ID, token);

    expect(Object.keys(window.localStorage)).toEqual([STORAGE_KEY]);
    expect(Object.keys(storedRecords()[WISH_ID] ?? {}).sort()).toEqual([
      'confirmed',
      'sentAt',
      'token',
    ]);
    expect(window.sessionStorage).toHaveLength(0);
    expect(document.cookie).toBe('');
  });

  // Полный цикл записи: чтение, подтверждение, повтор, удаление.
  function expectWorks(store: typeof Store): void {
    const started = store.startGuestReservation(WISH_ID);
    expect(started.token).toMatch(TOKEN_FORMAT);
    expect(store.readGuestReservation(WISH_ID)).toEqual(started);
    expect(store.startGuestReservation(WISH_ID).token).toBe(started.token);
    store.confirmGuestReservation(WISH_ID, started.token);
    expect(store.listGuestReservations()).toEqual([
      { wishId: WISH_ID, ...started, confirmed: true },
    ]);
    store.forgetGuestReservation(WISH_ID, started.token);
    expect(store.readGuestReservation(WISH_ID)).toBeUndefined();
    expect(store.listGuestReservations()).toEqual([]);
  }

  describe('хранилище недоступно или испорчено', () => {
    it.each<[string, () => void]>([
      [
        'доступ запрещён',
        () => {
          breakStorage('getItem', 'setItem', 'removeItem');
        },
      ],
      [
        'запись не проходит (квота)',
        () => {
          breakStorage('setItem');
        },
      ],
      [
        'само свойство window.localStorage бросает',
        () => {
          vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError');
          });
        },
      ],
    ])('F6 T049 R-12: %s — работа из памяти страницы', async (_title, breakIt) => {
      breakIt();
      expectWorks(await openPage());
    });

    it.each([
      ['не JSON', '{"'],
      ['null', 'null'],
      ['массив', '[1]'],
      ['строка', '"текст"'],
    ])('F6 T049 R-12: значение испорчено (%s) — записей нет, новая работает', async (_t, value) => {
      window.localStorage.setItem(STORAGE_KEY, value);
      const store = await openPage();
      expect(store.listGuestReservations()).toEqual([]);

      expectWorks(store);
    });

    it.each<[string, unknown]>([
      ['не объект', 7],
      ['null', null],
      ['нет токена', { sentAt: NOW, confirmed: true }],
      ['токен не формата R-3', { token: 'короткий', sentAt: NOW, confirmed: true }],
      ['нет sentAt', { token: OWN_TOKEN, confirmed: true }],
      ['confirmed — не boolean', { token: OWN_TOKEN, sentAt: NOW, confirmed: 'да' }],
    ])(
      'F6 T049 R-12: одна запись испорчена (%s) — её нет, соседняя цела',
      async (_title, broken) => {
        const good = record({ token: SECOND_OWN_TOKEN });
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ [WISH_ID]: broken, [OTHER_WISH_ID]: good }),
        );
        const store = await openPage();

        expect(store.readGuestReservation(WISH_ID)).toBeUndefined();
        expect(store.listGuestReservations()).toEqual([{ wishId: OTHER_WISH_ID, ...good }]);
        expect(store.startGuestReservation(WISH_ID).token).toMatch(TOKEN_FORMAT);
        expect(storedRecords()[OTHER_WISH_ID]).toEqual(good);
      },
    );
  });
});
