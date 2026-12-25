import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../db/client.js';
import { reservation } from '../../db/schema/index.js';
import {
  createGuestReservation,
  createReservation,
  createTestContext,
  resetDb,
  type TestContext,
} from '../../test/factories.js';
import {
  createGuestFixture,
  newReservationToken,
  revokeLink,
  sha256Hex,
} from '../../test/guest-reservation-requests.js';
import { createArchive } from '../archive/settle.js';
import { resolveReservationGuest } from './reservation-guest.js';

// F6 T047, `resolveReservationGuest(db, authorization)` — субъект «гость по токену брони». Источник:
// specs/010-reservations/tasks.md T047; research.md R-3, R-7, S-5 F5; contracts/api.md, G-4,
// «Уточнения»; FR-034, FR-037, D-08, D-43, I-5; N-SEC-05; C19. Формат заголовка — как у `resolveGuest`
// (F5 R-4). Токены — случайные значения (C14).

const SRC_DIR = join(import.meta.dirname, '..', '..');
const RESERVATION_GUEST_FILE = 'modules/public/reservation-guest.ts';
const POLICY_FILE = 'authz/policy.ts';
const GUEST_NAME = 'Тётя Зоя';

// БД, к которой нельзя обратиться: любое обращение — ошибка.
const NO_DB = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`resolveReservationGuest обратился к БД (${String(property)})`);
    },
  },
) as Db;

function replaceAt(token: string, index: number, char: string): string {
  return `${token.slice(0, index)}${char}${token.slice(index + 1)}`;
}

const MALFORMED: [string, (token: string) => string | undefined][] = [
  ['нет заголовка', () => undefined],
  ['пустой заголовок', () => ''],
  ['схема Basic', (token) => `Basic ${token}`],
  ['схема без токена', () => 'Bearer'],
  ['пустой токен', () => 'Bearer '],
  ['токен без схемы', (token) => token],
  ['42 символа', (token) => `Bearer ${token.slice(0, 42)}`],
  ['44 символа', (token) => `Bearer ${token}A`],
  ['символ =', (token) => `Bearer ${replaceAt(token, 42, '=')}`],
  ['символ +', (token) => `Bearer ${replaceAt(token, 10, '+')}`],
  ['символ /', (token) => `Bearer ${replaceAt(token, 10, '/')}`],
  ['пробел внутри токена', (token) => `Bearer ${replaceAt(token, 20, ' ')}`],
  ['два пробела после схемы', (token) => `Bearer  ${token}`],
  ['табуляция вместо пробела', (token) => `Bearer\t${token}`],
  ['перевод строки после токена', (token) => `Bearer ${token}\n`],
];

function productFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    if (statSync(path).isDirectory()) return name === 'test' ? [] : productFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

describe('F6 T047 R-7: resolveReservationGuest', () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Первое желание занял участник, второе — гость.
  async function setup() {
    const f = await createGuestFixture(ctx, 2);
    const memberRow = await createReservation(ctx, { wish: f.wishes[0]!, reserver: f.recipient });
    const guest = await createGuestReservation(ctx, {
      wish: f.wishes[1]!,
      link: f.link,
      guestName: GUEST_NAME,
    });

    return { ...f, memberRow, guest };
  }

  it.each(MALFORMED)(
    'F6 T047 FR-034, R-7: %s → null без обращения к БД; действующий токен → субъект',
    async (_title, header) => {
      const { guest } = await setup();

      await expect(
        resolveReservationGuest(NO_DB, createArchive(NO_DB), header(guest.token)),
      ).resolves.toBeNull();
      expect(
        await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
      ).not.toBeNull();
    },
  );

  it('F6 T047 R-7, D-08: действующий токен → ровно { kind, reservationId, familyId } своей брони; у двух семей — своей', async () => {
    const a = await setup();
    const b = await setup();

    for (const { guest, family } of [a, b]) {
      expect(
        await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
      ).toEqual({
        kind: 'reservationGuest',
        reservationId: guest.reservation.id,
        familyId: family.id,
      });
    }
  });

  it.each(['bearer', 'BEARER'])(
    'F6 T047 RFC 9110 11.1: схема %s без учёта регистра → тот же субъект',
    async (scheme) => {
      const { guest } = await setup();

      expect(
        await resolveReservationGuest(ctx.db, createArchive(ctx.db), `${scheme} ${guest.token}`),
      ).toMatchObject({
        reservationId: guest.reservation.id,
      });
    },
  );

  it('F6 T047 FR-034, N-SEC-05: неизвестный токен, токен в другом регистре, токен ссылки, хеш вместо токена → null, хотя брони есть; действующий → субъект', async () => {
    const { guest, link } = await setup();
    const swapped = [...guest.token]
      .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
      .join('');
    expect(swapped).not.toBe(guest.token);

    for (const [title, token] of [
      ['неизвестный', newReservationToken()],
      ['другой регистр', swapped],
      ['токен ссылки', link.token],
      ['начало хеша', sha256Hex(guest.token).slice(0, 43)],
    ] as const) {
      expect(
        await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${token}`),
        title,
      ).toBeNull();
    }
    expect(
      await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
    ).not.toBeNull();
  });

  it('F6 T047 FR-032, R-7: ссылка вишлиста отозвана → субъект прежний: токен брони от ссылки не зависит', async () => {
    const { guest, link } = await setup();
    const before = await resolveReservationGuest(
      ctx.db,
      createArchive(ctx.db),
      `Bearer ${guest.token}`,
    );
    await revokeLink(ctx, link);

    expect(before).not.toBeNull();
    expect(
      await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
    ).toEqual(before);
  });

  it('F6 T047 FR-034, FR-037, D-43, I-5: бронь стёрта после первого вызова → второй даёт null', async () => {
    const { guest } = await setup();
    expect(
      await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
    ).not.toBeNull();

    await ctx.db.delete(reservation).where(eq(reservation.id, guest.reservation.id));

    expect(
      await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`),
    ).toBeNull();
  });

  it('F6 T047 D-08, N-SEC-05: в запросе к БД — SHA-256 токена, самого токена нет', async () => {
    const { guest } = await setup();
    const query = vi.spyOn(ctx.db.$client, 'query');

    await resolveReservationGuest(ctx.db, createArchive(ctx.db), `Bearer ${guest.token}`);

    const sent = JSON.stringify(query.mock.calls);
    expect(sent.includes(sha256Hex(guest.token)), 'хеш в параметрах').toBe(true);
    expect(sent.includes(guest.token), 'токен в запросе к БД').toBe(false);
  });

  it('F6 T047 R-7, S-5 F5: литерал kind: "reservationGuest" и приведение к ReservationGuest в коде продукта — только в modules/public/reservation-guest.ts', () => {
    const files = productFiles(SRC_DIR).map((path) => ({
      file: relative(SRC_DIR, path).split(sep).join('/'),
      text: readFileSync(path, 'utf8'),
    }));
    const casts = files.filter(({ text }) =>
      /\bas\s+ReservationGuest\b|<ReservationGuest>/.test(text),
    );
    // В `authz/policy.ts` — объявление типа, не литерал.
    const literals = files.filter(
      ({ file, text }) => file !== POLICY_FILE && /kind\s*:\s*['"]reservationGuest['"]/.test(text),
    );

    expect(casts.map(({ file }) => file)).toEqual([RESERVATION_GUEST_FILE]);
    expect(literals.map(({ file }) => file)).toEqual([RESERVATION_GUEST_FILE]);
  });
});
