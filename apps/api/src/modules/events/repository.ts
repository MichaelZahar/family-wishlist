import { EVENT_LIMIT, type Event, type EventType } from '@family-wishlist/shared';
import { and, count, desc, eq } from 'drizzle-orm';

import type { ProfileScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { event, profile } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { rejectsEventDate } from './dates.js';

// События (specs/003-wishlists/data-model.md, «event»; research.md, R-1, R-4, R-7, R-8, R-11).
// Каждый метод принимает ProfileScope первым аргументом и фильтрует по family_id и владельцу
// (C5, I-2). family_id и владелец новых строк — только из scope (I-1).

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

export type EventValues = { type: EventType; title: string; date: string; yearly: boolean };

export function eventInScope(scope: ProfileScope) {
  return and(eq(event.familyId, scope.familyId), eq(event.profileId, scope.profileId));
}

// Поля ответа: без familyId, profileId (R-17).
export const eventColumns = {
  id: event.id,
  type: event.type,
  title: event.title,
  date: event.date,
  yearly: event.yearly,
  createdAt: event.createdAt,
};

export type EventRow = {
  id: string;
  type: string;
  title: string;
  date: string;
  yearly: boolean;
  createdAt: Date;
};

// Тип в БД ограничивает CHECK, список — eventSchema при сериализации ответа.
export function toEvent(row: EventRow): Event {
  return {
    id: row.id,
    type: row.type as EventType,
    title: row.title,
    date: row.date,
    yearly: row.yearly,
    createdAt: row.createdAt.toISOString(),
  };
}

// 400 из проверки с часами или БД: date (EV-2, EV-4), newEvent.date и eventId (L-2, L-4); R-3, R-8.
export function customFieldError(path: 'date' | 'newEvent.date' | 'eventId'): AppError {
  return new AppError('VALIDATION_ERROR', 'VALIDATION_ERROR', [{ path, code: 'custom' }]);
}

// R-7: блокировка строки профиля упорядочивает одновременные создания одного профиля
// (события и вишлисты). Профиль вне области — 404.
export async function lockProfile(tx: Tx, scope: ProfileScope): Promise<void> {
  const [owner] = await tx
    .select({ id: profile.id })
    .from(profile)
    .where(and(eq(profile.id, scope.profileId), eq(profile.familyId, scope.familyId)))
    .for('no key update');
  if (!owner) throw new AppError('NOT_FOUND');
}

// Вставка под блокировкой профиля (lockProfile): при 50 событиях — 409, ничего не создано (D-17).
export async function insertEventWithinLimit(
  tx: Tx,
  scope: ProfileScope,
  input: EventValues,
): Promise<Event> {
  const [counted] = await tx.select({ total: count() }).from(event).where(eventInScope(scope));
  if ((counted?.total ?? 0) >= EVENT_LIMIT) throw new AppError('EVENT_LIMIT_REACHED');

  const [row] = await tx
    .insert(event)
    .values({
      familyId: scope.familyId,
      profileId: scope.profileId,
      type: input.type,
      title: input.title,
      date: input.date,
      yearly: input.yearly,
    })
    .returning(eventColumns);
  if (!row) throw new Error('event: строка не создана');

  return toEvent(row);
}

// Событие области для привязки к вишлисту (D-13, R-13). FOR KEY SHARE не даёт EV-5 удалить
// строку до конца транзакции: внешний ключ wishlist.event_id не нарушится. Вне области — null.
export async function findEventForBinding(
  tx: Tx,
  scope: ProfileScope,
  eventId: string,
): Promise<Event | null> {
  const [row] = await tx
    .select(eventColumns)
    .from(event)
    .where(and(eventInScope(scope), eq(event.id, eventId)))
    .for('key share');

  return row ? toEvent(row) : null;
}

// EV-1 (R-4): все события области, ≤ 50 по D-17; createdAt по убыванию, при равенстве — id.
async function listEvents(db: Executor, scope: ProfileScope): Promise<Event[]> {
  const rows = await db
    .select(eventColumns)
    .from(event)
    .where(eventInScope(scope))
    .orderBy(desc(event.createdAt), desc(event.id))
    .limit(EVENT_LIMIT);

  return rows.map(toEvent);
}

// EV-3. Вне области или несуществующее — null; обработчик отвечает 404 (R-2).
async function findEvent(
  db: Executor,
  scope: ProfileScope,
  eventId: string,
): Promise<Event | null> {
  const [row] = await db
    .select(eventColumns)
    .from(event)
    .where(and(eventInScope(scope), eq(event.id, eventId)))
    .limit(1);

  return row ? toEvent(row) : null;
}

// EV-2 (R-7): одна транзакция — блокировка профиля, счёт, вставка.
async function createEvent(db: Db, scope: ProfileScope, input: EventValues): Promise<Event> {
  return db.transaction(async (tx) => {
    await lockProfile(tx, scope);

    return insertEventWithinLimit(tx, scope, input);
  });
}

// EV-4 (R-8): полная замена; id и createdAt прежние. Прошедшее разовое событие отклоняется,
// только если дата изменилась или событие было ежегодным. Вне области — null.
async function updateEvent(
  db: Db,
  scope: ProfileScope,
  eventId: string,
  input: EventValues,
  now: Date,
): Promise<Event | null> {
  return db.transaction(async (tx) => {
    const [previous] = await tx
      .select({ date: event.date, yearly: event.yearly })
      .from(event)
      .where(and(eventInScope(scope), eq(event.id, eventId)))
      .for('no key update');
    if (!previous) return null;

    if (rejectsEventDate(previous, input, now)) throw customFieldError('date');

    const [row] = await tx
      .update(event)
      .set({ type: input.type, title: input.title, date: input.date, yearly: input.yearly })
      .where(and(eventInScope(scope), eq(event.id, eventId)))
      .returning(eventColumns);

    return row ? toEvent(row) : null;
  });
}

// EV-5 (R-11): условный DELETE; wishlist.event_id обнуляет ON DELETE SET NULL. Вне области — false.
async function deleteEvent(db: Db, scope: ProfileScope, eventId: string): Promise<boolean> {
  const deleted = await db
    .delete(event)
    .where(and(eventInScope(scope), eq(event.id, eventId)))
    .returning({ id: event.id });

  return deleted.length > 0;
}

export interface EventRepository {
  listEvents(scope: ProfileScope): Promise<Event[]>;
  findEvent(scope: ProfileScope, eventId: string): Promise<Event | null>;
  createEvent(scope: ProfileScope, input: EventValues): Promise<Event>;
  updateEvent(
    scope: ProfileScope,
    eventId: string,
    input: EventValues,
    now: Date,
  ): Promise<Event | null>;
  deleteEvent(scope: ProfileScope, eventId: string): Promise<boolean>;
}

// Методы принимают ProfileScope первым аргументом; соединение с БД связано заранее.
export function createEventRepository(db: Db): EventRepository {
  return {
    listEvents: (scope) => listEvents(db, scope),
    findEvent: (scope, eventId) => findEvent(db, scope, eventId),
    createEvent: (scope, input) => createEvent(db, scope, input),
    updateEvent: (scope, eventId, input, now) => updateEvent(db, scope, eventId, input, now),
    deleteEvent: (scope, eventId) => deleteEvent(db, scope, eventId),
  };
}
