import {
  GIFT_NOTE_LIMIT,
  GIFT_NOTE_NAMES_MAX,
  giftNoteNameKey,
  type GiftNote,
  type GiftNoteRecipient,
  type GiftNoteRecipientInput,
  type GiftNoteRecipientsResponse,
} from '@family-wishlist/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import type { GiftNoteScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import {
  giftNote,
  giftNoteName,
  giftNoteRecipient,
  profile,
  wishlist,
  wishlistShare,
} from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';

// Идеи подарков (specs/016-gift-notes/plan.md, R-1…R-7). Каждый метод принимает GiftNoteScope первым
// аргументом: чужих идей и имён не видит никто, в том числе admin (D-63, C5). О бронях модуль не читает
// ничего (C13).

export type GiftNoteValues = {
  title: string;
  description: string | null;
  url: string | null;
  imageUrl: string | null;
  recipients: GiftNoteRecipientInput[];
};

type RecipientRow = {
  profileId: string | null;
  // Имя профиля — текущее, введённое — как записано.
  label: string;
  nameKey: string | null;
};

function notesInScope(scope: GiftNoteScope) {
  return and(
    eq(giftNote.familyId, scope.familyId),
    eq(giftNote.authorProfileId, scope.authorProfileId),
  );
}

function namesInScope(scope: GiftNoteScope) {
  return and(
    eq(giftNoteName.familyId, scope.familyId),
    eq(giftNoteName.authorProfileId, scope.authorProfileId),
  );
}

// Идеи области с получателями; новые первыми.
async function selectNotes(
  db: Db | Tx,
  scope: GiftNoteScope,
  condition?: SQL,
): Promise<GiftNote[]> {
  const notes = await db
    .select({
      id: giftNote.id,
      title: giftNote.title,
      description: giftNote.description,
      url: giftNote.url,
      imageUrl: giftNote.imageUrl,
      createdAt: giftNote.createdAt,
    })
    .from(giftNote)
    .where(and(notesInScope(scope), condition))
    .orderBy(desc(giftNote.createdAt), desc(giftNote.id))
    .limit(GIFT_NOTE_LIMIT);
  if (notes.length === 0) return [];

  const rows = await db
    .select({
      noteId: giftNoteRecipient.noteId,
      profileId: giftNoteRecipient.profileId,
      name: giftNoteRecipient.name,
      displayName: profile.displayName,
    })
    .from(giftNoteRecipient)
    .leftJoin(
      profile,
      and(
        eq(profile.id, giftNoteRecipient.profileId),
        eq(profile.familyId, giftNoteRecipient.familyId),
      ),
    )
    .where(
      and(
        eq(giftNoteRecipient.familyId, scope.familyId),
        inArray(
          giftNoteRecipient.noteId,
          notes.map((note) => note.id),
        ),
      ),
    )
    .orderBy(asc(giftNoteRecipient.noteId), asc(giftNoteRecipient.position));

  const recipients = new Map<string, GiftNoteRecipient[]>();
  for (const { noteId, profileId, name, displayName } of rows) {
    const label = name ?? displayName;
    if (label === null) continue;
    const list = recipients.get(noteId) ?? [];
    list.push({ profileId, name: label });
    recipients.set(noteId, list);
  }

  return notes.map((note) => ({
    ...note,
    createdAt: note.createdAt.toISOString(),
    recipients: recipients.get(note.id) ?? [],
  }));
}

// R-5: первая блокировка GN-2 и GN-3 — профиль автора. Упорядочивает предел, состав идеи и имена.
async function lockAuthor(tx: Tx, scope: GiftNoteScope): Promise<void> {
  const [author] = await tx
    .select({ id: profile.id })
    .from(profile)
    .where(and(eq(profile.id, scope.authorProfileId), eq(profile.familyId, scope.familyId)))
    .for('no key update');
  // Профиль удалён, пока запрос ждал: сессии у него уже нет.
  if (!author) throw new AppError('UNAUTHENTICATED');
}

// Получатели без повторов в порядке ввода (D-64). Профили блокируются `FOR KEY SHARE` до записи строк
// идеи (R-5). Вне семьи, сам автор, удалённый — `400` на поле `recipients`.
async function resolveRecipients(
  tx: Tx,
  scope: GiftNoteScope,
  input: readonly GiftNoteRecipientInput[],
): Promise<RecipientRow[]> {
  const profileIds = [
    ...new Set(
      input.flatMap((item) => ('profileId' in item ? [item.profileId.toLowerCase()] : [])),
    ),
  ];
  const members = new Map<string, string>();
  if (profileIds.length > 0) {
    const rows = await tx
      .select({ id: profile.id, displayName: profile.displayName })
      .from(profile)
      .where(
        and(
          eq(profile.familyId, scope.familyId),
          ne(profile.id, scope.authorProfileId),
          inArray(profile.id, profileIds),
        ),
      )
      .orderBy(asc(profile.id))
      .for('key share');
    for (const row of rows) members.set(row.id, row.displayName);
  }

  const result = new Map<string, RecipientRow>();
  for (const item of input) {
    if ('profileId' in item) {
      const profileId = item.profileId.toLowerCase();
      const label = members.get(profileId);
      if (label === undefined) {
        throw new AppError('VALIDATION_ERROR', 'VALIDATION_ERROR', [
          { path: 'recipients', code: 'custom' },
        ]);
      }
      result.set(`profile:${profileId}`, { profileId, label, nameKey: null });
    } else {
      const nameKey = giftNoteNameKey(item.name);
      const key = `name:${nameKey}`;
      if (!result.has(key)) result.set(key, { profileId: null, label: item.name, nameKey });
    }
  }

  return [...result.values()];
}

async function insertRecipients(
  tx: Tx,
  scope: GiftNoteScope,
  noteId: string,
  recipients: readonly RecipientRow[],
): Promise<void> {
  await tx.insert(giftNoteRecipient).values(
    recipients.map(({ profileId, label, nameKey }, position) => ({
      noteId,
      familyId: scope.familyId,
      position,
      profileId,
      name: nameKey === null ? null : label,
      nameKey,
    })),
  );
}

// R-IDEA-04: введённые имена — в подсказки. Сверх предела забываются давно не использованные (Q-154).
async function rememberNames(
  tx: Tx,
  scope: GiftNoteScope,
  recipients: readonly RecipientRow[],
): Promise<void> {
  const names = recipients.flatMap(({ label, nameKey }) =>
    nameKey === null ? [] : [{ name: label, nameKey }],
  );
  if (names.length === 0) return;

  await tx
    .insert(giftNoteName)
    .values(
      names.map((item) => ({
        ...item,
        familyId: scope.familyId,
        authorProfileId: scope.authorProfileId,
      })),
    )
    .onConflictDoUpdate({
      target: [giftNoteName.authorProfileId, giftNoteName.nameKey],
      set: { name: sql`excluded.name`, usedAt: sql`now()` },
    });

  await tx
    .delete(giftNoteName)
    .where(
      and(
        namesInScope(scope),
        notInArray(
          giftNoteName.id,
          tx
            .select({ id: giftNoteName.id })
            .from(giftNoteName)
            .where(namesInScope(scope))
            .orderBy(desc(giftNoteName.usedAt), desc(giftNoteName.id))
            .limit(GIFT_NOTE_NAMES_MAX),
        ),
      ),
    );
}

async function readNote(tx: Tx, scope: GiftNoteScope, noteId: string): Promise<GiftNote> {
  const [note] = await selectNotes(tx, scope, eq(giftNote.id, noteId));
  if (!note) throw new Error('gift_note: записанная строка не найдена');

  return note;
}

// GN-2: предел считается под блокировкой автора — одновременные запросы его не превысят (D-64).
async function createNote(db: Db, scope: GiftNoteScope, input: GiftNoteValues): Promise<GiftNote> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    await lockAuthor(tx, scope);
    const recipients = await resolveRecipients(tx, scope, input.recipients);
    await restoreStatementTimeout(tx);

    const [counted] = await tx.select({ total: count() }).from(giftNote).where(notesInScope(scope));
    if ((counted?.total ?? 0) >= GIFT_NOTE_LIMIT) throw new AppError('GIFT_NOTE_LIMIT_REACHED');

    const [created] = await tx
      .insert(giftNote)
      .values({
        familyId: scope.familyId,
        authorProfileId: scope.authorProfileId,
        title: input.title,
        description: input.description,
        url: input.url,
        imageUrl: input.imageUrl,
      })
      .returning({ id: giftNote.id });
    if (!created) throw new Error('gift_note: строка не создана');

    await insertRecipients(tx, scope, created.id, recipients);
    await rememberNames(tx, scope, recipients);

    return readNote(tx, scope, created.id);
  });
}

// GN-3: полная замена; `id` и `createdAt` прежние. Вне области — null, обработчик отвечает `404`.
async function updateNote(
  db: Db,
  scope: GiftNoteScope,
  noteId: string,
  input: GiftNoteValues,
): Promise<GiftNote | null> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    await lockAuthor(tx, scope);
    const target = and(notesInScope(scope), eq(giftNote.id, noteId));
    const [found] = await tx.select({ id: giftNote.id }).from(giftNote).where(target);
    if (!found) return null;

    const recipients = await resolveRecipients(tx, scope, input.recipients);

    const updated = await tx
      .update(giftNote)
      .set({
        title: input.title,
        description: input.description,
        url: input.url,
        imageUrl: input.imageUrl,
      })
      .where(target)
      .returning({ id: giftNote.id });
    await restoreStatementTimeout(tx);
    // Идею удалила GN-4, пока запрос ждал.
    if (updated.length === 0) return null;

    const previous = await tx
      .delete(giftNoteRecipient)
      .where(
        and(eq(giftNoteRecipient.familyId, scope.familyId), eq(giftNoteRecipient.noteId, noteId)),
      )
      .returning({ nameKey: giftNoteRecipient.nameKey });
    await insertRecipients(tx, scope, noteId, recipients);

    // Забытое имя правка прежней идеи в подсказки не возвращает (R-1).
    const kept = new Set(previous.map(({ nameKey }) => nameKey));
    await rememberNames(
      tx,
      scope,
      recipients.filter(({ nameKey }) => !kept.has(nameKey)),
    );

    return readNote(tx, scope, noteId);
  });
}

// GN-4. Запомненные имена остаются (D-65). Вне области — false.
async function deleteNote(db: Db, scope: GiftNoteScope, noteId: string): Promise<boolean> {
  const deleted = await db
    .delete(giftNote)
    .where(and(notesInScope(scope), eq(giftNote.id, noteId)))
    .returning({ id: giftNote.id });

  return deleted.length > 0;
}

// GN-5: взрослые, затем детские профили; имена — недавние первыми.
async function listRecipients(db: Db, scope: GiftNoteScope): Promise<GiftNoteRecipientsResponse> {
  const members = await db
    .select({ profileId: profile.id, displayName: profile.displayName })
    .from(profile)
    .where(and(eq(profile.familyId, scope.familyId), ne(profile.id, scope.authorProfileId)))
    .orderBy(asc(isNull(profile.userId)), asc(profile.createdAt), asc(profile.id));
  const names = await db
    .select({ id: giftNoteName.id, name: giftNoteName.name })
    .from(giftNoteName)
    .where(namesInScope(scope))
    .orderBy(desc(giftNoteName.usedAt), asc(giftNoteName.name))
    .limit(GIFT_NOTE_NAMES_MAX);

  return { members, names };
}

// GN-6. Идеи с этим именем не меняются (R-1). Вне области — false.
async function forgetName(db: Db, scope: GiftNoteScope, nameId: string): Promise<boolean> {
  const deleted = await db
    .delete(giftNoteName)
    .where(and(namesInScope(scope), eq(giftNoteName.id, nameId)))
    .returning({ id: giftNoteName.id });

  return deleted.length > 0;
}

// GN-7 (R-3): идеи для владельца вишлиста, доступного автору: открыт ему или принадлежит ребёнку под его
// управлением; активный или архивный. Нет доступа, свой вишлист — null. Введённое имя, равное имени
// владельца, — тоже он (Q-151).
async function listForWishlist(
  db: Db,
  scope: GiftNoteScope,
  wishlistId: string,
): Promise<GiftNote[] | null> {
  const [owner] = await db
    .select({ profileId: profile.id, displayName: profile.displayName })
    .from(wishlist)
    .innerJoin(
      profile,
      and(eq(profile.id, wishlist.ownerProfileId), eq(profile.familyId, wishlist.familyId)),
    )
    .where(
      and(
        eq(wishlist.id, wishlistId),
        eq(wishlist.familyId, scope.familyId),
        ne(wishlist.ownerProfileId, scope.authorProfileId),
        or(
          eq(profile.managedByProfileId, scope.authorProfileId),
          exists(
            db
              .select({ id: wishlistShare.wishlistId })
              .from(wishlistShare)
              .where(
                and(
                  eq(wishlistShare.wishlistId, wishlist.id),
                  eq(wishlistShare.familyId, scope.familyId),
                  eq(wishlistShare.recipientProfileId, scope.authorProfileId),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  if (!owner) return null;

  return selectNotes(
    db,
    scope,
    exists(
      db
        .select({ noteId: giftNoteRecipient.noteId })
        .from(giftNoteRecipient)
        .where(
          and(
            eq(giftNoteRecipient.noteId, giftNote.id),
            eq(giftNoteRecipient.familyId, scope.familyId),
            or(
              eq(giftNoteRecipient.profileId, owner.profileId),
              eq(giftNoteRecipient.nameKey, giftNoteNameKey(owner.displayName)),
            ),
          ),
        ),
    ),
  );
}

export interface GiftNoteRepository {
  listNotes(scope: GiftNoteScope): Promise<GiftNote[]>;
  createNote(scope: GiftNoteScope, input: GiftNoteValues): Promise<GiftNote>;
  updateNote(scope: GiftNoteScope, noteId: string, input: GiftNoteValues): Promise<GiftNote | null>;
  deleteNote(scope: GiftNoteScope, noteId: string): Promise<boolean>;
  listRecipients(scope: GiftNoteScope): Promise<GiftNoteRecipientsResponse>;
  forgetName(scope: GiftNoteScope, nameId: string): Promise<boolean>;
  listForWishlist(scope: GiftNoteScope, wishlistId: string): Promise<GiftNote[] | null>;
}

export function createGiftNoteRepository(db: Db): GiftNoteRepository {
  return {
    listNotes: (scope) => selectNotes(db, scope),
    createNote: (scope, input) => createNote(db, scope, input),
    updateNote: (scope, noteId, input) => updateNote(db, scope, noteId, input),
    deleteNote: (scope, noteId) => deleteNote(db, scope, noteId),
    listRecipients: (scope) => listRecipients(db, scope),
    forgetName: (scope, nameId) => forgetName(db, scope, nameId),
    listForWishlist: (scope, wishlistId) => listForWishlist(db, scope, wishlistId),
  };
}
