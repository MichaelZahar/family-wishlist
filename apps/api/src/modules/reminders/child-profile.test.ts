import {
  SELECTED_PROFILE_HEADER,
  type Reminder,
  type RemindersResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createEvent,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';

// F15 T030, RM-1: событие детского профиля. Источник: specs/008-event-reminders/tasks.md T030;
// spec.md US2 (сценарий 7), Edge Cases («Управляющий сменён»), FR-026, FR-031, SC-004;
// contracts/api.md, «Общие правила» (`X-Profile-Id` игнорируется); research.md R-6, R-13;
// docs/permissions.md, «Получать напоминание» × «Управляющий» ❌; AC-13, D-25, ✅ Q-81, N-PRV-05.
// Реализация уже есть: падение подтверждает временная поломка продукта, T032 (P-8, P-10).

const TODAY = '2027-02-14';
// До события 14 дней.
const EVENT_DATE = '2027-02-28';
const MANAGER_NAME = 'Борис Управляющий';

describe('F15 T030 RM-1: событие детского профиля', () => {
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

  async function openedEvent(
    family: TestFamily,
    ownerProfileId: string,
    title: string,
    recipientProfileIds: string[],
  ) {
    const event = await createEvent(ctx, {
      family,
      profileId: ownerProfileId,
      title,
      date: EVENT_DATE,
      yearly: false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: ownerProfileId,
      eventId: event.id,
      title: `Вишлист: ${title}`,
    });
    for (const profileId of recipientProfileIds) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
    }

    return { event, list };
  }

  // Б управляет «Машей»; вишлист Маши открыт В и Г, вишлист взрослой А — Б и В: у Б есть своё
  // напоминание, поэтому пустой ответ о ребёнке — не сбой чтения.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: MANAGER_NAME });
    const recipient = await addMember(ctx, family, { displayName: 'Вера' });
    const second = await addMember(ctx, family, { displayName: 'Глеб' });
    const adult = await addMember(ctx, family, { displayName: 'Анна' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const childs = await openedEvent(family, child.profileId, 'Праздник ребёнка', [
      recipient.profileId,
      second.profileId,
    ]);
    const adults = await openedEvent(family, adult.profileId, 'Новоселье', [
      manager.profileId,
      recipient.profileId,
    ]);

    return {
      admin,
      manager,
      recipient,
      child,
      childs,
      adults,
      cookies: {
        admin: await sessionCookie(ctx, admin),
        manager: await sessionCookie(ctx, manager),
        recipient: await sessionCookie(ctx, recipient),
        second: await sessionCookie(ctx, second),
      },
    };
  }

  async function getReminders(cookie: string, profileId?: string): Promise<TestResponse> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${TODAY}`,
      headers: {
        cookie,
        ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      },
    });
    expect(response.statusCode).toBe(200);

    return response;
  }

  function remindersOf(response: TestResponse): Reminder[] {
    return response.json<RemindersResponse>().reminders;
  }

  async function eventIds(cookie: string): Promise<string[]> {
    return remindersOf(await getReminders(cookie))
      .map(({ eventId }) => eventId)
      .sort();
  }

  it('F15 T030 US2.7, FR-031, N-PRV-05, AC-13: вишлист «Маши» открыт В → имя владельца «Маша», имени и идентификаторов управляющего в ответе нет', async () => {
    const { manager, childs, cookies } = await setup();

    const response = await getReminders(cookies.recipient);

    expect(remindersOf(response).find(({ eventId }) => eventId === childs.event.id)).toEqual({
      eventId: childs.event.id,
      eventTitle: 'Праздник ребёнка',
      yearly: false,
      occurrenceDate: EVENT_DATE,
      daysLeft: 14,
      ownerDisplayName: 'Маша',
      wishlists: [{ id: childs.list.id, title: childs.list.title }],
    });
    for (const secret of [MANAGER_NAME, manager.profileId, manager.userId, manager.email]) {
      expect(response.body).not.toContain(secret);
    }
  });

  it('F15 T030 US2.7, FR-026, SC-004, ✅ Q-81, AC-13, permissions.md «Получать напоминание» × «Управляющий» ❌: у управляющего Б напоминания о событии ребёнка нет, об открытом ему вишлисте А — есть; у В — оба', async () => {
    const { childs, adults, cookies } = await setup();

    expect(await eventIds(cookies.manager)).toEqual([adults.event.id]);
    expect(await eventIds(cookies.recipient)).toEqual([childs.event.id, adults.event.id].sort());
  });

  it('F15 T030 Edge Cases «Управляющий сменён», D-25, FR-026: CH-4 на получателя В → его напоминание о событии ребёнка исчезает; прочие напоминания В и напоминание Г остаются, прежний управляющий Б его не получает', async () => {
    const { recipient, child, childs, adults, cookies } = await setup();
    expect(await eventIds(cookies.recipient)).toContain(childs.event.id);

    const changed = await ctx.app.inject({
      method: 'PUT',
      url: `/api/family/children/${child.profileId}/manager`,
      headers: { cookie: cookies.admin, origin: ctx.config.appUrl },
      payload: { managerProfileId: recipient.profileId },
    });
    expect(changed.statusCode).toBe(200);

    expect(await eventIds(cookies.recipient)).toEqual([adults.event.id]);
    expect(await eventIds(cookies.second)).toEqual([childs.event.id]);
    expect(await eventIds(cookies.manager)).toEqual([adults.event.id]);
  });

  it.each([
    ['управляющий Б', 'manager'],
    ['получатель В', 'recipient'],
  ] as const)(
    'F15 T030 R-6: %s — RM-1 с X-Profile-Id ребёнка, другого взрослого, несуществующим и не UUID совпадает с ответом без заголовка',
    async (_title, who) => {
      const { admin, child, adults, cookies } = await setup();
      const expected = (await getReminders(cookies[who])).json<unknown>();
      // Контроль: ответ без заголовка не пуст.
      expect(await eventIds(cookies[who])).toContain(adults.event.id);

      for (const value of [
        child.profileId,
        admin.profileId,
        '00000000-0000-4000-8000-000000000000',
        'not-a-uuid',
      ]) {
        expect((await getReminders(cookies[who], value)).json<unknown>(), value).toEqual(expected);
      }
    },
  );
});
