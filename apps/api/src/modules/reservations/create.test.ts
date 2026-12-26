import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish as wishTable } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  postReservation,
  reservationRows,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';
import { wishFingerprint } from './fingerprint.js';

// F6 T023, RS-1 `POST /api/reservations`. Источник: specs/010-reservations/tasks.md T023; spec.md US1
// (сценарии 1, 2, 5, 6), FR-001…FR-004, FR-009…FR-011, FR-049, FR-050, AC-1, AC-2; contracts/api.md
// RS-1, «Порядок отказов», «Уточнения», «Ошибки валидации»; research.md R-2, R-4, R-7, S-6;
// data-model.md I-1…I-4; D-05, D-40; docs/permissions.md, «Забронировать»; N-SEC-01, N-SEC-02,
// N-SEC-13. Роута нет — ответ тоже 404: рядом с каждым отказом — 204 тому, у кого право есть.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';

type Who = 'admin' | 'owner' | 'giver' | 'second' | 'manager' | 'outsider';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  // Вишлист `owner`, открыт `giver` и `second`.
  list: TestWishlist;
  wish: TestWish;
  // Ребёнок под управлением `manager`.
  child: TestChildProfile;
};

describe('F6 T023 RS-1: бронь участника', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const second = await addMember(ctx, family, { displayName: 'Вера' });
    const manager = await addMember(ctx, family, { displayName: 'Елена' });
    const outsider = await addMember(ctx, family, { displayName: 'Денис' });
    const cookies = {
      admin: await sessionCookie(ctx, admin),
      owner: await sessionCookie(ctx, owner),
      giver: await sessionCookie(ctx, giver),
      second: await sessionCookie(ctx, second),
      manager: await sessionCookie(ctx, manager),
      outsider: await sessionCookie(ctx, outsider),
    };
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [giver, second],
    });
    const child = await createChildProfile(ctx, family, manager, 'Миша');

    return {
      family,
      users: { admin, owner, giver, second, manager, outsider },
      cookies,
      list,
      wish,
      child,
    };
  }

  function share({ family }: Setup, list: TestWishlist, user: TestUser) {
    return shareWishlist(ctx, { family, wishlistId: list.id, profileId: user.profileId });
  }

  // Строка брони участника целиком: полей гостя нет (D-04), название и отпечаток — желания (R-2).
  function memberRow(wish: TestWish, reserver: TestUser) {
    return {
      id: expect.any(String) as string,
      familyId: wish.familyId,
      wishId: wish.id,
      reserverProfileId: reserver.profileId,
      guestName: null,
      guestTokenHash: null,
      shareLinkId: null,
      wishTitle: wish.title,
      wishFingerprint: wishFingerprint(wish),
      createdAt: expect.any(Date) as Date,
      status: 'active',
    };
  }

  describe('успех (FR-001, FR-002)', () => {
    it.each(['giver', 'admin'] as const)(
      'F6 T023 US1.1, US1.5, AC-1, FR-001, ✅ Q-12: %s-получатель → 204 без тела, no-store; одна строка с дарящим, wish_title и wish_fingerprint; SH-3: ему mine, другому получателю taken',
      async (who) => {
        const s = await setup();
        await share(s, s.list, s.users.admin);

        const response = await reserve(ctx, s.wish.id, { cookie: s.cookies[who] });

        expectNoContent(response);
        expect(response.headers['cache-control']).toBe('no-store');
        const rows = await reservationRows(ctx);
        expect(rows).toEqual([memberRow(s.wish, s.users[who])]);
        expect(await reservationsFor(ctx, s.list.id, s.cookies[who])).toEqual([
          { wishId: s.wish.id, state: 'mine', reservationId: rows[0]?.id, gifted: false },
        ]);
        expect(await reservationsFor(ctx, s.list.id, s.cookies.second)).toEqual([
          { wishId: s.wish.id, state: 'taken', gifted: false },
        ]);
      },
    );

    it.each([
      ['без X-Profile-Id', () => undefined],
      ['с X-Profile-Id ребёнка', (s: Setup) => s.child.profileId],
      ['с X-Profile-Id не UUID', () => 'not-a-uuid'],
    ] as const)(
      'F6 T023 FR-002, R-RES-09, ✅ Q-68: управляющий бронирует желание ребёнка %s → 204; дарящий — его взрослый профиль',
      async (_title, profileIdOf) => {
        const s = await setup();
        const { wish } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
          recipients: [],
        });
        const profileId = profileIdOf(s);

        expectNoContent(
          await reserve(ctx, wish.id, {
            cookie: s.cookies.manager,
            ...(profileId === undefined ? {} : { profileId }),
          }),
        );

        expect(await reservationRows(ctx)).toEqual([memberRow(wish, s.users.manager)]);
      },
    );

    it('F6 T023 FR-002, D-04: лишние поля тела не меняют дарящего и семью', async () => {
      const s = await setup();

      expectNoContent(
        await postReservation(
          ctx,
          {
            wishId: s.wish.id,
            reserverProfileId: s.users.second.profileId,
            familyId: UNKNOWN_ID,
            guestName: 'Тётя Зоя',
          },
          { cookie: s.cookies.giver },
        ),
      );

      expect(await reservationRows(ctx)).toEqual([memberRow(s.wish, s.users.giver)]);
    });

    it('F6 T023 FR-011: 51 бронь одного участника — все 204, 51 строка', async () => {
      const s = await setup();
      const wishIds = [s.wish.id];
      while (wishIds.length < 51) {
        const wish = await createWish(ctx, {
          family: s.family,
          profileId: s.users.owner.profileId,
        });
        await addToWishlist(ctx, {
          wishlistId: s.list.id,
          wishId: wish.id,
          familyId: s.family.id,
        });
        wishIds.push(wish.id);
      }

      for (const wishId of wishIds) {
        expectNoContent(await reserve(ctx, wishId, { cookie: s.cookies.giver }));
      }

      const rows = await reservationRows(ctx);
      expect(rows.map((row) => row.wishId).sort()).toEqual([...wishIds].sort());
      expect(new Set(rows.map((row) => row.reserverProfileId))).toEqual(
        new Set([s.users.giver.profileId]),
      );
    });
  });

  describe('отпечаток значений желания (R-2, FR-044)', () => {
    // Тот же набор и отпечаток, что в `fingerprint.test.ts` (T014): посчитан вне продукта.
    const FIELDS = {
      title: 'Настольная игра',
      description: 'Для четверых',
      url: 'https://example.test/game',
      currency: 'RUB',
    };
    const FINGERPRINT = '5edd59e81d8a4d13ba408bbcff27cb12c17d1e04e924daa70dfdc990b677c283';

    it('F6 T023 R-2: цена 1500 и 1500.00 — один отпечаток: он считается от строки, прочитанной из numeric', async () => {
      const s = await setup();
      const prices = ['1500', '1500.00'];
      for (const price of prices) {
        const wish = await createWish(ctx, {
          family: s.family,
          profileId: s.users.owner.profileId,
          ...FIELDS,
          price,
        });
        await addToWishlist(ctx, {
          wishlistId: s.list.id,
          wishId: wish.id,
          familyId: s.family.id,
        });

        expectNoContent(await reserve(ctx, wish.id, { cookie: s.cookies.giver }));
      }

      expect((await reservationRows(ctx)).map((row) => row.wishFingerprint)).toEqual([
        FINGERPRINT,
        FINGERPRINT,
      ]);
    });

    it('F6 T023 R-2, FR-044: владелец сохранил через W-4 цену 1500 вместо 1500.00 — отпечаток строки желания равен отпечатку брони; 1500.01 — отличается', async () => {
      const s = await setup();
      const put = async (price: string) => {
        const response = await send(
          ctx,
          'PUT',
          `/api/wishes/${s.wish.id}`,
          { ...FIELDS, price },
          { cookie: s.cookies.owner },
        );
        expect(response.statusCode, response.body).toBe(200);
        const [row] = await ctx.db.select().from(wishTable).where(eq(wishTable.id, s.wish.id));
        if (!row) throw new Error('желание не найдено');

        return wishFingerprint(row);
      };
      await put('1500.00');
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
      const [row] = await reservationRows(ctx);

      expect(row?.wishFingerprint).toBe(FINGERPRINT);
      expect(await put('1500')).toBe(row?.wishFingerprint);
      expect(await put('1500.01')).not.toBe(row?.wishFingerprint);
    });
  });

  describe('повтор и занято (FR-003, FR-004, FR-009)', () => {
    it('F6 T023 FR-009, «Уточнения»: повтор своей брони → 204; строка одна и прежняя, даже если желание изменилось', async () => {
      const s = await setup();
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
      await ctx.db
        .update(wishTable)
        .set({ title: 'Новое название' })
        .where(eq(wishTable.id, s.wish.id));
      const before = await reservationRows(ctx);

      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));

      expect(before).toHaveLength(1);
      expect(await reservationRows(ctx)).toEqual(before);
    });

    it('F6 T023 FR-011: бронь двухлетней давности действует: дарящему 204, другому 409', async () => {
      const s = await setup();
      await createReservation(ctx, {
        wish: s.wish,
        reserver: s.users.giver,
        createdAt: new Date('2024-01-02T03:04:05.006Z'),
      });
      const before = await dbSnapshot(ctx.db);

      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
      expectRefusal(
        await reserve(ctx, s.wish.id, { cookie: s.cookies.second }),
        409,
        'WISH_ALREADY_RESERVED',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['участником', 'second'],
      ['участником', 'admin'],
      ['гостем', 'second'],
      ['гостем', 'admin'],
    ] as const)(
      'F6 T023 US1.2, AC-2, FR-004, R-RES-08: занято %s — получателю %s 409 WISH_ALREADY_RESERVED: только код, без имени и времени; БД без изменений',
      async (by, who) => {
        const s = await setup();
        await share(s, s.list, s.users.admin);
        if (by === 'гостем') {
          const link = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
          await createGuestReservation(ctx, { wish: s.wish, link, guestName: 'Тётя Зоя' });
        } else {
          await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        }
        const before = await dbSnapshot(ctx.db);

        const response = await reserve(ctx, s.wish.id, { cookie: s.cookies[who] });

        // Тело равно конверту с кодом: имени, времени и id брони в нём нет.
        expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F6 T023 US1.2, AC-2, FR-003, FR-005: желание в двух вишлистах с разными получателями — первому 204, второму 409; занято в обоих', async () => {
      const s = await setup();
      const other = await createWishlist(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
      });
      await addToWishlist(ctx, {
        wishlistId: other.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      await share(s, other, s.users.outsider);

      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
      expectRefusal(
        await reserve(ctx, s.wish.id, { cookie: s.cookies.outsider }),
        409,
        'WISH_ALREADY_RESERVED',
      );

      expect(await reservationRows(ctx)).toHaveLength(1);
      const taken = [{ wishId: s.wish.id, state: 'taken', gifted: false }];
      expect(await reservationsFor(ctx, s.list.id, s.cookies.second)).toEqual(taken);
      expect(await reservationsFor(ctx, other.id, s.cookies.outsider)).toEqual(taken);
    });
  });

  // Желание не видно: ответ не зависит от брони (US1.6, FR-010, FR-013, FR-049, D-40, N-SEC-01,
  // N-SEC-02). `control` — тот же запрос с правом: 404 выше — из-за области, а не роута.
  type Case = {
    wish: TestWish;
    // Чья бронь стоит у занятого желания: профиль той же семьи, не актор.
    reserver: TestUser;
    cookie: string;
    control: () => Promise<TestResponse>;
  };

  const HIDDEN: readonly (readonly [string, (s: Setup) => Promise<Case>])[] = [
    [
      'member без доступа, US1.6',
      async (s) => {
        await Promise.resolve();
        return {
          wish: s.wish,
          reserver: s.users.second,
          cookie: s.cookies.outsider,
          control: () => reserve(ctx, s.wish.id, { cookie: s.cookies.giver }),
        };
      },
    ],
    [
      'admin без доступа, US1.6, ✅ Q-12',
      async (s) => {
        await Promise.resolve();
        return {
          wish: s.wish,
          reserver: s.users.second,
          cookie: s.cookies.admin,
          control: async () => {
            await share(s, s.list, s.users.admin);
            return reserve(ctx, s.wish.id, { cookie: s.cookies.admin });
          },
        };
      },
    ],
    [
      'своё желание member, D-05',
      async (s) => {
        await Promise.resolve();
        return {
          wish: s.wish,
          reserver: s.users.second,
          cookie: s.cookies.owner,
          control: () => reserve(ctx, s.wish.id, { cookie: s.cookies.giver }),
        };
      },
    ],
    [
      'своё желание admin, D-05',
      async (s) => {
        const { wish } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: s.users.admin.profileId,
          recipients: [s.users.giver, s.users.second],
        });
        return {
          wish,
          reserver: s.users.second,
          cookie: s.cookies.admin,
          control: () => reserve(ctx, wish.id, { cookie: s.cookies.giver }),
        };
      },
    ],
    [
      // Доступ владельца к своему вишлисту L-12 не создаёт (D-07): строка вставлена в обход роута.
      'своё желание в вишлисте, открытом самому владельцу, S-6, I-3',
      async (s) => {
        await share(s, s.list, s.users.owner);
        return {
          wish: s.wish,
          reserver: s.users.second,
          cookie: s.cookies.owner,
          control: () => reserve(ctx, s.wish.id, { cookie: s.cookies.giver }),
        };
      },
    ],
    [
      // Состав вишлиста — только желания владельца вишлиста: строка вставлена в обход L-7.
      'своё желание управляющего в вишлисте его ребёнка, S-6, I-3',
      async (s) => {
        const { list } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
          recipients: [s.users.giver],
        });
        const own = await createWish(ctx, {
          family: s.family,
          profileId: s.users.manager.profileId,
        });
        await addToWishlist(ctx, { wishlistId: list.id, wishId: own.id, familyId: s.family.id });
        const childWish = await createWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
        });
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: childWish.id,
          familyId: s.family.id,
        });
        return {
          wish: own,
          reserver: s.users.second,
          cookie: s.cookies.manager,
          control: () => reserve(ctx, childWish.id, { cookie: s.cookies.manager }),
        };
      },
    ],
    [
      'удалённое желание открытого вишлиста',
      async (s) => {
        const deleted = await createWish(ctx, {
          family: s.family,
          profileId: s.users.owner.profileId,
          deletedAt: new Date(),
        });
        await addToWishlist(ctx, {
          wishlistId: s.list.id,
          wishId: deleted.id,
          familyId: s.family.id,
        });
        return {
          wish: deleted,
          reserver: s.users.second,
          cookie: s.cookies.giver,
          control: () => reserve(ctx, s.wish.id, { cookie: s.cookies.giver }),
        };
      },
    ],
    [
      'желание владельца вне вишлистов, D-40',
      async (s) => {
        const loose = await createWish(ctx, {
          family: s.family,
          profileId: s.users.owner.profileId,
        });
        return {
          wish: loose,
          reserver: s.users.second,
          cookie: s.cookies.giver,
          control: async () => {
            await addToWishlist(ctx, {
              wishlistId: s.list.id,
              wishId: loose.id,
              familyId: s.family.id,
            });
            return reserve(ctx, loose.id, { cookie: s.cookies.giver });
          },
        };
      },
    ],
    [
      'желание ребёнка вне его вишлистов — управляющему, FR-010',
      async (s) => {
        const { list } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
          recipients: [],
        });
        const loose = await createWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
        });
        return {
          wish: loose,
          reserver: s.users.second,
          cookie: s.cookies.manager,
          control: async () => {
            await addToWishlist(ctx, {
              wishlistId: list.id,
              wishId: loose.id,
              familyId: s.family.id,
            });
            return reserve(ctx, loose.id, { cookie: s.cookies.manager });
          },
        };
      },
    ],
    [
      'желание чужого ребёнка — admin без управления и доступа',
      async (s) => {
        const { wish } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: s.child.profileId,
          recipients: [s.users.second],
        });
        return {
          wish,
          reserver: s.users.second,
          cookie: s.cookies.admin,
          control: () => reserve(ctx, wish.id, { cookie: s.cookies.manager }),
        };
      },
    ],
    [
      'желание другой семьи — member, FR-049, D-01',
      async (s) => {
        const b = await createFamily(ctx);
        const recipient = await addMember(ctx, b.family);
        const { wish } = await createOpenedWish(ctx, {
          family: b.family,
          profileId: b.admin.profileId,
          recipients: [recipient],
        });
        const cookie = await sessionCookie(ctx, recipient);
        return {
          wish,
          reserver: recipient,
          cookie: s.cookies.giver,
          control: () => reserve(ctx, wish.id, { cookie }),
        };
      },
    ],
    [
      'желание другой семьи — admin, FR-049, D-01',
      async (s) => {
        const b = await createFamily(ctx);
        const recipient = await addMember(ctx, b.family);
        const { wish } = await createOpenedWish(ctx, {
          family: b.family,
          profileId: b.admin.profileId,
          recipients: [recipient],
        });
        const cookie = await sessionCookie(ctx, recipient);
        return {
          wish,
          reserver: recipient,
          cookie: s.cookies.admin,
          control: () => reserve(ctx, wish.id, { cookie }),
        };
      },
    ],
  ];

  describe('желание не видно: одинаковый 404 (US1.6, FR-010, FR-013, FR-049)', () => {
    it.each(HIDDEN)(
      'F6 T023 %s: свободное и занятое → 404 с одинаковым телом, БД без изменений; с правом → 204',
      async (_title, prepare) => {
        const s = await setup();
        const { wish, reserver, cookie, control } = await prepare(s);
        const attempt = async () => {
          const before = await dbSnapshot(ctx.db);
          const response = await reserve(ctx, wish.id, { cookie });
          expectRefusal(response, 404, 'NOT_FOUND');
          expect(await dbSnapshot(ctx.db)).toEqual(before);
          return response;
        };

        const free = await attempt();
        await createReservation(ctx, { wish, reserver });
        const reserved = await attempt();
        expect(reserved.body).toBe(free.body);

        // Контроль — на свободном желании.
        await resetReservations();
        expectNoContent(await control());
      },
    );

    it('F6 T023 FR-010: несуществующее желание → 404 с тем же телом; существующее → 204', async () => {
      const s = await setup();

      expectRefusal(await reserve(ctx, UNKNOWN_ID, { cookie: s.cookies.giver }), 404, 'NOT_FOUND');
      expect(await reservationRows(ctx)).toEqual([]);
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
    });
  });

  async function resetReservations(): Promise<void> {
    await ctx.db.$client.query('DELETE FROM reservation');
  }

  describe('отказы до желания (FR-050, N-SEC-13, «Порядок отказов»)', () => {
    // Отказ без записи; затем то же желание с правом → 204.
    async function expectRefusedThenAllowed(
      s: Setup,
      attempt: () => Promise<TestResponse>,
      check: (response: TestResponse) => void,
    ): Promise<void> {
      const before = await dbSnapshot(ctx.db);
      check(await attempt());
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }));
    }

    it('F6 T023 «Ошибки валидации»: wishId не UUID → 400, fields: wishId invalid_format; БД без изменений', async () => {
      const s = await setup();

      await expectRefusedThenAllowed(
        s,
        () => reserve(ctx, 'x', { cookie: s.cookies.giver }),
        (response) => {
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(response.json<unknown>()).toMatchObject({
            error: { fields: [{ path: 'wishId', code: 'invalid_format' }] },
          });
        },
      );
    });

    it.each([
      ['без wishId', {}],
      ['wishId: null', { wishId: null }],
      ['wishId — массив', { wishId: [UNKNOWN_ID] }],
    ])('F6 T023 N-SEC-03: тело %s → 400, поле wishId; БД без изменений', async (_title, body) => {
      const s = await setup();

      await expectRefusedThenAllowed(
        s,
        () => postReservation(ctx, body, { cookie: s.cookies.giver }),
        (response) => {
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(
            response
              .json<{ error: { fields: { path: string }[] } }>()
              .error.fields.map((field) => field.path),
          ).toEqual(['wishId']);
        },
      );
    });

    it('F6 T023 FR-050, N-SEC-01: без сессии → 401, брони нет; невалидное тело без сессии → 400', async () => {
      const s = await setup();
      expectEnvelope(await reserve(ctx, 'x'), 400, 'VALIDATION_ERROR');

      await expectRefusedThenAllowed(
        s,
        () => reserve(ctx, s.wish.id),
        (response) => {
          expectRefusal(response, 401, 'UNAUTHENTICATED');
        },
      );
    });

    it.each([
      ['чужой', FOREIGN_ORIGIN],
      ['отсутствует', null],
    ])(
      'F6 T023 FR-050, N-SEC-13: Origin %s → 403 ORIGIN_NOT_ALLOWED раньше 400, брони нет',
      async (_title, origin) => {
        const s = await setup();
        const options = { cookie: s.cookies.giver, origin };
        expectRefusal(await reserve(ctx, 'x', options), 403, 'ORIGIN_NOT_ALLOWED');

        await expectRefusedThenAllowed(
          s,
          () => reserve(ctx, s.wish.id, options),
          (response) => {
            expectRefusal(response, 403, 'ORIGIN_NOT_ALLOWED');
          },
        );
      },
    );
  });
});
