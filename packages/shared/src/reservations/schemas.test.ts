import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  createGuestReservationInputSchema,
  createReservationInputSchema,
  guestNameSchema,
  myReservationsQuerySchema,
  myReservationsResponseSchema,
  reservationTokenSchema,
  reservationViewSchema,
  reservedWishesResponseSchema,
  sharedReservationsResponseSchema,
  wishlistReservationsResponseSchema,
} from './schemas.js';

// F6 T003: specs/010-reservations/contracts/api.md, «Типы», «Ошибки валидации», «Схемы
// `packages/shared`»; research.md, R-5, R-6, R-11; FR-019, FR-020, FR-022, FR-040, N-SEC-03.
// Значения фиктивные (C14).

const WISH_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_WISH_ID = '66666666-6666-4666-8666-666666666666';
const RESERVATION_ID = '77777777-7777-4777-8777-777777777777';
const PROFILE_ID = '88888888-8888-4888-8888-888888888888';
const RESERVED_AT = '2026-01-01T10:00:00.000Z';
// 43 символа алфавита base64url, в том числе `-` и `_`.
const FAKE_TOKEN = `-_${'aZ09'.repeat(10)}x`;

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

function without<T extends Record<string, unknown>>(value: T, key: keyof T): Partial<T> {
  const copy: Partial<T> = { ...value };
  delete copy[key];
  return copy;
}

describe('F6 T003 guestNameSchema (FR-022, R-RES-04)', () => {
  it.each([1, 50])('F6 T003 FR-022: %i символов принимаются', (length) => {
    const name = 'я'.repeat(length);

    expect(guestNameSchema.parse(name)).toBe(name);
  });

  it('F6 T003 FR-022: 51 символ → too_big', () => {
    expect(fieldsOf(guestNameSchema.safeParse('я'.repeat(51)))).toEqual([
      { path: '', code: 'too_big' },
    ]);
  });

  it.each([
    ['пустое', ''],
    ['из пробелов', '   '],
    ['из символов FR-043 F5', '\u200B\u202E'],
    ['из символов FR-043 F5 и пробелов', ' \uFEFF \u2060 '],
  ])('F6 T003 FR-022: имя %s → too_small', (_, name) => {
    expect(fieldsOf(guestNameSchema.safeParse(name))).toEqual([{ path: '', code: 'too_small' }]);
  });

  it('F6 T003 FR-022: невидимые символы удаляются, затем обрезаются пробелы', () => {
    expect(guestNameSchema.parse('\u200B Бо\u202Eрис \uFEFF')).toBe('Борис');
  });

  it('F6 T003 FR-022: длина считается после удаления — 50 видимых символов с невидимыми и пробелами', () => {
    const name = 'я'.repeat(50);

    expect(guestNameSchema.parse(` \u200B${name.slice(0, 20)}\u200E${name.slice(20)} `)).toBe(name);
  });

  it('F6 T003, «Как displayNameSchema»: управляющий символ внутри → invalid_format', () => {
    expect(fieldsOf(guestNameSchema.safeParse('Имя\nФамилия'))).toEqual([
      { path: '', code: 'invalid_format' },
    ]);
  });
});

describe('F6 T003 reservationTokenSchema (R-3, N-SEC-03)', () => {
  it('F6 T003 R-3: 43 символа base64url принимаются без изменений', () => {
    expect(FAKE_TOKEN).toHaveLength(43);
    expect(reservationTokenSchema.parse(FAKE_TOKEN)).toBe(FAKE_TOKEN);
  });

  it.each([
    ['42 символа', FAKE_TOKEN.slice(1)],
    ['44 символа', `${FAKE_TOKEN}a`],
    ['символ +', `+${FAKE_TOKEN.slice(1)}`],
    ['символ /', `/${FAKE_TOKEN.slice(1)}`],
    ['символ =', `${FAKE_TOKEN.slice(1)}=`],
    ['перевод строки в конце', `${FAKE_TOKEN}\n`],
    ['пробел в начале', ` ${FAKE_TOKEN}`],
    ['пустая строка', ''],
  ])('F6 T003 R-3: %s → invalid_format', (_, token) => {
    expect(fieldsOf(reservationTokenSchema.safeParse(token))).toEqual([
      { path: '', code: 'invalid_format' },
    ]);
  });
});

describe('F6 T003 createReservationInputSchema (RS-1)', () => {
  it('F6 T003: { wishId } принимается', () => {
    expect(createReservationInputSchema.parse({ wishId: WISH_ID })).toEqual({ wishId: WISH_ID });
  });

  it('F6 T003 N-SEC-03: wishId не uuid → [{ wishId, invalid_format }]', () => {
    expect(fieldsOf(createReservationInputSchema.safeParse({ wishId: 'x' }))).toEqual([
      { path: 'wishId', code: 'invalid_format' },
    ]);
  });

  it('F6 T003 N-SEC-03: тело без wishId отклоняется с полем wishId', () => {
    expect(fieldsOf(createReservationInputSchema.safeParse({}))).toEqual([
      { path: 'wishId', code: 'invalid_type' },
    ]);
  });

  it('F6 T003 FR-002: дарящий и имя из тела отбрасываются', () => {
    expect(
      createReservationInputSchema.parse({
        wishId: WISH_ID,
        reserverProfileId: PROFILE_ID,
        guestName: 'Борис',
      }),
    ).toEqual({ wishId: WISH_ID });
  });
});

describe('F6 T003 createGuestReservationInputSchema (G-3)', () => {
  const input = { wishId: WISH_ID, guestName: 'Борис', reservationToken: FAKE_TOKEN };

  it('F6 T003 FR-022: тело принимается, имя очищается, лишние поля отбрасываются', () => {
    expect(
      createGuestReservationInputSchema.parse({
        ...input,
        guestName: ' Бо\u200Bрис ',
        shareLinkId: PROFILE_ID,
      }),
    ).toEqual(input);
  });

  it.each([
    ['wishId', 'x', 'invalid_format'],
    ['guestName', '', 'too_small'],
    ['guestName', '   ', 'too_small'],
    ['guestName', '\u200B\u202E', 'too_small'],
    ['guestName', 'я'.repeat(51), 'too_big'],
    ['reservationToken', FAKE_TOKEN.slice(1), 'invalid_format'],
    ['reservationToken', `${FAKE_TOKEN}a`, 'invalid_format'],
    ['reservationToken', `+${FAKE_TOKEN.slice(1)}`, 'invalid_format'],
  ])('F6 T003, «Ошибки валидации»: %s = %j → %s', (path, value, code) => {
    expect(
      fieldsOf(createGuestReservationInputSchema.safeParse({ ...input, [path]: value })),
    ).toEqual([{ path, code }]);
  });

  it.each(['wishId', 'guestName', 'reservationToken'] as const)(
    'F6 T003: тело без %s отклоняется',
    (key) => {
      expect(fieldsOf(createGuestReservationInputSchema.safeParse(without(input, key)))).toEqual([
        { path: key, code: 'invalid_type' },
      ]);
    },
  );
});

// F9 T003: gifted — обязательное поле каждого варианта (specs/011-gift-history/contracts/api.md, FR-017).
const mine = { wishId: WISH_ID, state: 'mine', reservationId: RESERVATION_ID, gifted: false };
const taken = { wishId: WISH_ID, state: 'taken', gifted: false };
const takenByMember = {
  wishId: WISH_ID,
  state: 'takenByMember',
  reserverName: 'Борис',
  gifted: false,
};
const takenByGuest = {
  wishId: WISH_ID,
  state: 'takenByGuest',
  reserverName: 'Вера',
  reservationId: RESERVATION_ID,
  gifted: false,
};

// Всё, что могла бы выбрать из БД ошибочная реализация.
const LEAKS = {
  reserverName: 'Борис',
  reservationId: RESERVATION_ID,
  reserverProfileId: PROFILE_ID,
  reservedAt: RESERVED_AT,
  createdAt: RESERVED_AT,
  guestTokenHash: 'a'.repeat(64),
  shareLinkId: PROFILE_ID,
};

describe.each([
  ['sharedReservationsResponseSchema (SH-3)', sharedReservationsResponseSchema],
  ['wishlistReservationsResponseSchema (L-16)', wishlistReservationsResponseSchema],
] as const)('F6 T003 %s: варианты по state', (_name, schema) => {
  type Response = z.input<typeof sharedReservationsResponseSchema>;
  const encode = (value: unknown) =>
    (schema as typeof sharedReservationsResponseSchema).encode(value as Response);

  it('F6 T003 R-5: пустой список принимается', () => {
    expect(schema.parse({ reservations: [] })).toEqual({ reservations: [] });
  });

  it.each([mine, takenByMember, takenByGuest])(
    'F6 T003 R-6: вариант $state кодируется без изменений',
    (item) => {
      expect(encode({ reservations: [item] })).toEqual({ reservations: [item] });
    },
  );

  it.each([mine, takenByMember, takenByGuest])(
    'F6 T003 FR-019 FR-020: $state — время, профиль и поля других вариантов отбрасываются',
    (item) => {
      expect(encode({ reservations: [{ ...LEAKS, ...item }] })).toEqual({ reservations: [item] });
    },
  );

  it.each([
    ['mine без reservationId', without(mine, 'reservationId')],
    ['takenByMember без имени', without(takenByMember, 'reserverName')],
    ['takenByGuest без имени', without(takenByGuest, 'reserverName')],
    ['takenByGuest без reservationId', without(takenByGuest, 'reservationId')],
    ['mine без wishId', without(mine, 'wishId')],
    ['wishId не uuid', { ...mine, wishId: 'x' }],
    ['state вне списка', { ...mine, state: 'free' }],
  ])('F6 T003 R-6: %s отклоняется', (_label, item) => {
    expect(schema.safeParse({ reservations: [item] }).success).toBe(false);
  });

  it('F6 T003 FR-020: имя кодируется как хранится — пробелы по краям, 80 символов', () => {
    for (const reserverName of [' Борис ', '\u200B', 'я'.repeat(80)]) {
      const response = { reservations: [{ ...takenByMember, reserverName }] };

      expect(encode(response)).toEqual(response);
    }
  });

  it('F6 T003 R-5: больше 50 занятых желаний — один ответ без курсора', () => {
    const reservations = Array.from({ length: 51 }, () => mine);

    expect(encode({ reservations, nextCursor: 'c' })).toEqual({ reservations });
  });
});

describe('F6 T003 вариант taken (FR-019)', () => {
  it('F6 T003 FR-019: SH-3 — только wishId, state и gifted, имя и reservationId отбрасываются', () => {
    const encoded = sharedReservationsResponseSchema.encode({
      reservations: [{ ...LEAKS, ...taken }],
    } as z.input<typeof sharedReservationsResponseSchema>);

    expect(encoded).toEqual({ reservations: [taken] });
  });

  // F9 FR-041: обезличенная подаренная бронь — taken и в L-16. Прежнее ожидание «L-16 не принимает
  // taken» заменено контрактом F9, «Схемы `packages/shared`».
  it('F6 T003 R-6, F9 T003 FR-041: L-16 — taken без имени и reservationId', () => {
    const encoded = wishlistReservationsResponseSchema.encode({
      reservations: [{ ...LEAKS, ...taken, gifted: true }],
    } as z.input<typeof wishlistReservationsResponseSchema>);

    expect(encoded).toEqual({ reservations: [{ ...taken, gifted: true }] });
  });
});

const available = {
  status: 'available',
  changed: false,
  title: 'Настольная игра',
  price: '1500.00',
  currency: 'RUB',
  store: 'Example',
  url: 'https://example.test/game',
  ownerDisplayName: 'Анна',
  reservedAt: RESERVED_AT,
  gifted: false,
} as const;

const unavailable = {
  status: 'unavailable',
  title: 'Настольная игра',
  ownerDisplayName: 'Анна',
  reservedAt: RESERVED_AT,
  gifted: false,
} as const;

const deleted = { ...unavailable, status: 'deleted' } as const;

// Поля, которых нет ни в одном варианте ReservationView.
const VIEW_LEAKS = {
  imageUrl: 'https://cdn.example.test/game.png',
  description: 'Для четверых',
  parseStatus: 'success',
  wishId: WISH_ID,
  ...LEAKS,
};

function encodeView(value: unknown) {
  return reservationViewSchema.encode(value as z.input<typeof reservationViewSchema>);
}

describe('F6 T003 reservationViewSchema (G-4, R-11)', () => {
  it.each([available, unavailable, deleted])(
    'F6 T003 R-11: $status кодируется без изменений',
    (view) => {
      expect(encodeView(view)).toEqual(view);
    },
  );

  it('F6 T003 R-11: available — цена, валюта, магазин и ссылка могут быть null', () => {
    const view = { ...available, price: null, currency: null, store: null, url: null };

    expect(encodeView(view)).toEqual(view);
  });

  it.each([available, unavailable, deleted])(
    'F6 T003 FR-040, FR-033: $status — адрес картинки, id, имя гостя и wishId отбрасываются',
    (view) => {
      expect(encodeView({ ...VIEW_LEAKS, id: RESERVATION_ID, guestName: 'Вера', ...view })).toEqual(
        view,
      );
    },
  );

  it.each([unavailable, deleted])(
    'F6 T003 FR-043, N-SEC-06: $status — цена, валюта, магазин, ссылка и changed отбрасываются',
    (view) => {
      expect(encodeView({ ...available, changed: true, ...view })).toEqual(view);
    },
  );

  it.each(['changed', 'price', 'currency', 'store', 'url', 'title', 'ownerDisplayName'] as const)(
    'F6 T003 R-11: available без %s отклоняется',
    (key) => {
      expect(reservationViewSchema.safeParse(without(available, key)).success).toBe(false);
    },
  );

  it.each([
    ['цена без двух знаков', { ...available, price: '1500' }],
    ['валюта вне списка', { ...available, currency: 'XXXX' }],
    ['reservedAt не ISO 8601', { ...unavailable, reservedAt: '01.01.2026' }],
    [
      'reservedAt со смещением, не UTC',
      { ...unavailable, reservedAt: '2026-01-01T10:00:00+03:00' },
    ],
    ['status вне списка', { ...unavailable, status: 'cancelled' }],
  ])('F6 T003 R-11: %s отклоняется', (_label, view) => {
    expect(reservationViewSchema.safeParse(view).success).toBe(false);
  });
});

describe('F6 T003 myReservationsResponseSchema (RS-2)', () => {
  const items = [available, unavailable, deleted].map((view) => ({ id: RESERVATION_ID, ...view }));

  it('F6 T003: три варианта с id кодируются без изменений', () => {
    const page = { reservations: items, nextCursor: 'c'.repeat(128) };

    expect(myReservationsResponseSchema.encode(page)).toEqual(page);
  });

  it('F6 T003 FR-040, FR-043: лишние поля элемента отбрасываются', () => {
    const encoded = myReservationsResponseSchema.encode({
      reservations: items.map((item) => ({ ...VIEW_LEAKS, ...item })),
      nextCursor: null,
    });

    expect(encoded).toEqual({ reservations: items, nextCursor: null });
  });

  it('F6 T003: элемент без id отклоняется', () => {
    expect(
      myReservationsResponseSchema.safeParse({ reservations: [available], nextCursor: null })
        .success,
    ).toBe(false);
  });

  it('F6 T003: 50 броней принимаются, 51 — нет', () => {
    const page = (length: number) => ({
      reservations: Array.from({ length }, () => items[0]),
      nextCursor: null,
    });

    expect(myReservationsResponseSchema.safeParse(page(50)).success).toBe(true);
    expect(myReservationsResponseSchema.safeParse(page(51)).success).toBe(false);
  });
});

describe('F6 T003 myReservationsQuerySchema (RS-2), как у W-1', () => {
  it('F6 T003: без cursor и с cursor длиной 1 и 128 принимается', () => {
    expect(myReservationsQuerySchema.parse({})).toEqual({});
    for (const cursor of ['c', 'c'.repeat(128)]) {
      expect(myReservationsQuerySchema.parse({ cursor })).toEqual({ cursor });
    }
  });

  it.each([
    ['', 'too_small'],
    ['c'.repeat(129), 'too_big'],
  ])('F6 T003: cursor %j → %s', (cursor, code) => {
    expect(fieldsOf(myReservationsQuerySchema.safeParse({ cursor }))).toEqual([
      { path: 'cursor', code },
    ]);
  });
});

describe('F6 T003 reservedWishesResponseSchema (G-2)', () => {
  it('F6 T003 FR-019: только wishIds; имена и состояния отбрасываются', () => {
    const encoded = reservedWishesResponseSchema.encode({
      wishIds: [WISH_ID, OTHER_WISH_ID],
      reservations: [takenByGuest],
    } as z.input<typeof reservedWishesResponseSchema>);

    expect(encoded).toEqual({ wishIds: [WISH_ID, OTHER_WISH_ID] });
  });

  it('F6 T003: пустой список принимается, не uuid отклоняется', () => {
    expect(reservedWishesResponseSchema.parse({ wishIds: [] })).toEqual({ wishIds: [] });
    expect(reservedWishesResponseSchema.safeParse({ wishIds: ['x'] }).success).toBe(false);
  });
});

// F9 T003: specs/011-gift-history/contracts/api.md, «Типы»; FR-017, FR-037, FR-041.
describe('F9 T003 gifted в SH-3 и L-16 (FR-017)', () => {
  it.each([mine, taken, takenByMember, takenByGuest])(
    'F9 T003 FR-017: $state — gifted true кодируется, без gifted отклоняется',
    (item) => {
      const gifted = { reservations: [{ ...item, gifted: true }] };

      for (const schema of [
        sharedReservationsResponseSchema,
        wishlistReservationsResponseSchema,
      ] as const) {
        expect(schema.parse(gifted)).toEqual(gifted);
        expect(schema.safeParse({ reservations: [without(item, 'gifted')] }).success).toBe(false);
      }
    },
  );
});

describe('F9 T003 gifted в RS-2, RS-4 и G-4 (FR-037)', () => {
  it.each([available, unavailable, deleted])(
    'F9 T003 FR-037: $status — gifted true кодируется, без gifted отклоняется',
    (view) => {
      const gifted = { ...view, gifted: true };

      expect(encodeView(gifted)).toEqual(gifted);
      expect(reservationViewSchema.safeParse(without(view, 'gifted')).success).toBe(false);

      const page = { reservations: [{ id: RESERVATION_ID, ...gifted }], nextCursor: null };
      expect(myReservationsResponseSchema.parse(page)).toEqual(page);
      expect(
        myReservationsResponseSchema.safeParse({
          reservations: [{ id: RESERVATION_ID, ...without(view, 'gifted') }],
          nextCursor: null,
        }).success,
      ).toBe(false);
    },
  );

  it('F9 T003 FR-016: дата перевода в «подарено» отбрасывается', () => {
    expect(encodeView({ ...unavailable, gifted: true, giftedAt: RESERVED_AT })).toEqual({
      ...unavailable,
      gifted: true,
    });
  });
});
