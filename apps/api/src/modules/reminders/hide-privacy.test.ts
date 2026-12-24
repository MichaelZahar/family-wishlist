import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import { addMember, createFamily, resetDb, sessionCookie } from '../../test/factories.js';
import { get } from '../../test/family-requests.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createOpenedEvent,
  hiddenKeys,
  hide,
  remindersAt,
  shown,
} from '../../test/reminder-requests.js';

// F15 T046, RM-2: скрытие видит только скрывший. Источник: specs/008-event-reminders/tasks.md T046;
// spec.md US5 (сценарии 1, 5), FR-023, FR-028, SC-005, SC-007; research.md R-13 (S-4); AC-9, ✅ Q-79.
// Ответы сравниваются целиком, до и после RM-2.

const TODAY = '2027-02-14';
const EVENT_DATE = '2027-02-28';

describe('F15 T046 RM-2: скрытие не видно другим', () => {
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

  // Вишлист А открыт Б и В.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const boris = await addMember(ctx, family, { displayName: 'Борис' });
    const vera = await addMember(ctx, family, { displayName: 'Вера' });
    const { event, list } = await createOpenedEvent(ctx, {
      family,
      ownerProfileId: owner.profileId,
      recipients: [boris, vera],
      date: EVENT_DATE,
    });

    return {
      event,
      list,
      cookies: {
        owner: await sessionCookie(ctx, owner),
        boris: await sessionCookie(ctx, boris),
        vera: await sessionCookie(ctx, vera),
      },
    };
  }

  // Тела ответов по адресам; ответ, отличный от 200, — падение теста.
  async function bodies(cookie: string, urls: string[]): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const url of urls) {
      const response = await get(ctx, url, cookie);
      expect(response.statusCode, url).toBe(200);
      result[url] = response.body;
    }

    return result;
  }

  async function hideByBoris({ event, cookies }: Awaited<ReturnType<typeof setup>>) {
    const response = await hide(ctx, event.id, shown(TODAY, EVENT_DATE), {
      cookie: cookies.boris,
    });
    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe('');
    // Скрытие действует: у Б напоминания нет.
    expect(await remindersAt(ctx, cookies.boris, TODAY)).toEqual([]);
  }

  it('F15 T046 US5.1, FR-023, FR-028, SC-005, AC-9: Б скрыл напоминание → RM-1, SH-1 и SH-2 у В о том же событии и вишлисте не изменились', async () => {
    const fixture = await setup();
    const { event, list, cookies } = fixture;
    const urls = [
      `/api/reminders?today=${TODAY}`,
      '/api/shared-wishlists',
      `/api/shared-wishlists/${list.id}`,
    ];
    const before = await bodies(cookies.vera, urls);
    expect(await remindersAt(ctx, cookies.vera, TODAY)).toMatchObject([{ eventId: event.id }]);

    await hideByBoris(fixture);

    expect(await bodies(cookies.vera, urls)).toEqual(before);
  });

  it('F15 T046 S-4, US5.5, FR-028, SC-007, AC-9: Б скрыл напоминание → ответы владельца EV-1, EV-3, L-3, L-11 и RM-1 не изменились', async () => {
    const fixture = await setup();
    const { event, list, cookies } = fixture;
    const urls = [
      '/api/events',
      `/api/events/${event.id}`,
      `/api/wishlists/${list.id}`,
      `/api/wishlists/${list.id}/access`,
      `/api/reminders?today=${TODAY}`,
    ];
    const before = await bodies(cookies.owner, urls);
    // Контроль: ответы содержат событие и вишлист, а не пустые списки.
    expect(before['/api/events']).toContain(event.id);
    expect(before[`/api/wishlists/${list.id}`]).toContain(event.id);

    await hideByBoris(fixture);

    expect(await bodies(cookies.owner, urls)).toEqual(before);
  });

  it('F15 T046 FR-023: RM-2 меняет только hidden_reminder — вишлист, событие и доступ прежние', async () => {
    const fixture = await setup();
    const { hidden_reminder: hiddenBefore, ...before } = await dbSnapshot(ctx.db);
    expect(hiddenBefore).toEqual([]);

    await hideByBoris(fixture);

    const { hidden_reminder: hiddenAfter, ...after } = await dbSnapshot(ctx.db);
    expect(after).toEqual(before);
    expect(hiddenAfter).toHaveLength(1);
    expect(await hiddenKeys(ctx)).toMatchObject([{ eventId: fixture.event.id }]);
  });
});
