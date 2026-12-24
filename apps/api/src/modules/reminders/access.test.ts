import type { Reminder, RemindersResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createShareLink,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestEvent,
  type TestFamily,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';

// F15 T027, RM-1: кому показано напоминание. Источник: specs/008-event-reminders/tasks.md T027;
// spec.md US2 (сценарии 1–3, 5 в части чтения), Edge Cases («открыт и получателю, и по ссылке»),
// FR-002, FR-025, FR-026, SC-004; docs/permissions.md, «События и напоминания» × «Получать
// напоминание»; research.md R-6; D-13, D-27; AC-4, AC-5. Скрытие (RM-2) — US5, T042.
// Реализация уже есть: падение подтверждает временная поломка продукта, T032 (P-8, P-10).
// У каждой проверки «напоминания нет» рядом контроль: то же событие напоминает получателю.

const TODAY = '2027-02-14';
// До события 3 дня.
const EVENT_DATE = '2027-02-17';

// А — владелец, Б — получатель, В — участник без доступа, admin семьи — без доступа.
type Who = 'owner' | 'recipient' | 'outsider' | 'admin';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  event: TestEvent;
};

describe('F15 T027 RM-1: напоминание только получателю', () => {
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
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Новоселье',
      date: EVENT_DATE,
      yearly: false,
    });

    return {
      family,
      users: { owner, recipient, outsider, admin },
      cookies: {
        owner: await sessionCookie(ctx, owner),
        recipient: await sessionCookie(ctx, recipient),
        outsider: await sessionCookie(ctx, outsider),
        admin: await sessionCookie(ctx, admin),
      },
      event,
    };
  }

  function ownerWishlist(
    { family, users }: Setup,
    eventId: string | null,
    title = 'Книги',
  ): Promise<TestWishlist> {
    return createWishlist(ctx, { family, profileId: users.owner.profileId, eventId, title });
  }

  function open({ family, users }: Setup, list: TestWishlist, who: Who) {
    return shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: users[who].profileId,
    });
  }

  async function reminders(cookie: string): Promise<Reminder[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${TODAY}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);

    return response.json<RemindersResponse>().reminders;
  }

  // Событие и вишлисты каждого напоминания: достаточно, чтобы отличить основание.
  async function grounds(cookie: string) {
    return (await reminders(cookie)).map(({ eventId, wishlists }) => ({
      eventId,
      wishlists: wishlists.map(({ id }) => id),
    }));
  }

  describe('основания нет ни у кого (US2.1, FR-002, AC-4)', () => {
    it.each([
      ['к событию не привязан вишлист; вишлист без события открыт Б', 'unlinked'],
      ['вишлист события личный', 'private'],
      ['вишлист события открыт только по ссылке', 'link'],
    ] as const)(
      'F15 T027 US2.1, FR-002, AC-4, D-27: %s → напоминания нет у А, Б, В и admin; контроль: вишлист события открыт Б → есть у Б',
      async (_title, state) => {
        const fixture = await setup();
        const { cookies, event } = fixture;
        const list = await ownerWishlist(fixture, state === 'unlinked' ? null : event.id);
        if (state === 'unlinked') await open(fixture, list, 'recipient');
        if (state === 'link') {
          const { token } = await createShareLink(ctx, {
            family: fixture.family,
            wishlistId: list.id,
          });
          const headers = { authorization: `Bearer ${token}` };

          // Гость: ссылка действует, напоминаний по ней нет (FR-032).
          const guest = await ctx.app.inject({
            method: 'GET',
            url: '/api/public/wishlist',
            headers,
          });
          expect(guest.statusCode).toBe(200);
          expectEnvelope(
            await ctx.app.inject({
              method: 'GET',
              url: `/api/reminders?today=${TODAY}`,
              headers,
            }),
            401,
            'UNAUTHENTICATED',
          );
        }

        for (const who of ['owner', 'recipient', 'outsider', 'admin'] as const) {
          expect(await grounds(cookies[who]), who).toEqual([]);
        }

        // Контроль: то же событие и та же дата напоминают, как только основание появилось.
        const opened = await ownerWishlist(fixture, event.id, 'Открытый');
        await open(fixture, opened, 'recipient');
        expect(await grounds(cookies.recipient)).toEqual([
          { eventId: event.id, wishlists: [opened.id] },
        ]);
      },
    );
  });

  describe('вишлист события открыт Б (US2.2, US2.5, FR-025, AC-5)', () => {
    it.each([
      ['«Владелец» —', 'owner'],
      ['«Член семьи» ❌', 'outsider'],
      ['«admin» без доступа ❌', 'admin'],
    ] as const)(
      'F15 T027 US2.2, US2.5, SC-004, permissions.md «Получать напоминание» × %s: напоминания нет; «Получатель» ✅: у Б есть',
      async (_cell, who) => {
        const fixture = await setup();
        const { cookies, event } = fixture;
        const list = await ownerWishlist(fixture, event.id);
        await open(fixture, list, 'recipient');

        expect(await grounds(cookies[who])).toEqual([]);
        expect(await grounds(cookies.recipient)).toEqual([
          { eventId: event.id, wishlists: [list.id] },
        ]);
      },
    );

    it('F15 T027 US2.3, FR-025, AC-5, permissions.md «Получать напоминание» × «admin» «только если вишлист открыт ему»: А открывает вишлист admin (L-12) → напоминание есть и у admin, и у Б', async () => {
      const fixture = await setup();
      const { users, cookies, event } = fixture;
      const list = await ownerWishlist(fixture, event.id);
      await open(fixture, list, 'recipient');
      expect(await grounds(cookies.admin)).toEqual([]);

      const shared = await ctx.app.inject({
        method: 'POST',
        url: `/api/wishlists/${list.id}/shares`,
        headers: { cookie: cookies.owner, origin: ctx.config.appUrl },
        payload: { profileIds: [users.admin.profileId] },
      });
      expect(shared.statusCode).toBeLessThan(300);

      const expected = [{ eventId: event.id, wishlists: [list.id] }];
      expect(await grounds(cookies.admin)).toEqual(expected);
      expect(await grounds(cookies.recipient)).toEqual(expected);
      expect(await grounds(cookies.outsider)).toEqual([]);
    });

    it('F15 T027 Edge Cases, FR-002: вишлист открыт и Б, и по ссылке → одно напоминание у Б, нет у А, В и admin', async () => {
      const fixture = await setup();
      const { family, cookies, event } = fixture;
      const list = await ownerWishlist(fixture, event.id);
      await open(fixture, list, 'recipient');
      await createShareLink(ctx, { family, wishlistId: list.id });

      expect(await grounds(cookies.recipient)).toEqual([
        { eventId: event.id, wishlists: [list.id] },
      ]);
      for (const who of ['owner', 'outsider', 'admin'] as const) {
        expect(await grounds(cookies[who]), who).toEqual([]);
      }
    });
  });

  // Строки, которых путь записи не создаёт (L-12, L-2, L-4): условия выборки R-6 — второй рубеж.
  describe('условия основания R-6 на нарушенных данных', () => {
    it('F15 T027 R-6, FR-026, AC-5: строка доступа выдана самому владельцу → напоминания у него нет; у Б есть', async () => {
      const fixture = await setup();
      const { cookies, event } = fixture;
      const list = await ownerWishlist(fixture, event.id);
      await open(fixture, list, 'owner');
      await open(fixture, list, 'recipient');

      expect(await grounds(cookies.owner)).toEqual([]);
      expect(await grounds(cookies.recipient)).toEqual([
        { eventId: event.id, wishlists: [list.id] },
      ]);
    });

    it('F15 T027 R-6, D-13, FR-029: вишлист А привязан к событию В → получатель Б о событии В не узнаёт; о событии А — узнаёт', async () => {
      const fixture = await setup();
      const { family, users, cookies, event } = fixture;
      const foreign = await createEvent(ctx, {
        family,
        profileId: users.outsider.profileId,
        date: EVENT_DATE,
        yearly: false,
      });
      const broken = await ownerWishlist(fixture, foreign.id);
      const list = await ownerWishlist(fixture, event.id);
      await open(fixture, broken, 'recipient');
      await open(fixture, list, 'recipient');

      expect(await grounds(cookies.recipient)).toEqual([
        { eventId: event.id, wishlists: [list.id] },
      ]);
    });
  });
});
