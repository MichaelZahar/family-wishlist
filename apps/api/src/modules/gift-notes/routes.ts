import {
  giftNoteInputSchema,
  giftNoteRecipientsResponseSchema,
  giftNoteSchema,
  giftNotesResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, giftNotesOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { createGiftNoteRepository } from './repository.js';

// Идеи подарков: specs/016-gift-notes/contracts/api.md, GN-1…GN-7. Порядок в обработчике:
// requireActor → assertCan → формат параметра пути (isUuid, иначе 404) → репозиторий (C12, C19).
// Область — только giftNotesOf(actor): `X-Profile-Id` не читается, идеи — всегда вошедшего взрослого
// (FR-001).
const noteParamsSchema = z.object({ noteId: z.string() });
const nameParamsSchema = z.object({ nameId: z.string() });
const wishlistParamsSchema = z.object({ wishlistId: z.string() });

export const giftNoteRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const giftNotes = createGiftNoteRepository(db);

  // GN-1.
  app.get(
    '/api/gift-notes',
    { schema: { response: { 200: giftNotesResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.view');

      return { notes: await giftNotes.listNotes(giftNotesOf(actor)) };
    },
  );

  // GN-2.
  app.post(
    '/api/gift-notes',
    { schema: { body: giftNoteInputSchema, response: { 201: giftNoteSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.edit');

      return reply.code(201).send(await giftNotes.createNote(giftNotesOf(actor), request.body));
    },
  );

  // GN-3. Чужая, несуществующая идея и не-UUID — один ответ 404.
  app.put(
    '/api/gift-notes/:noteId',
    {
      schema: {
        params: noteParamsSchema,
        body: giftNoteInputSchema,
        response: { 200: giftNoteSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.edit');

      const { noteId } = request.params;
      if (!isUuid(noteId)) throw new AppError('NOT_FOUND');

      const updated = await giftNotes.updateNote(giftNotesOf(actor), noteId, request.body);
      if (!updated) throw new AppError('NOT_FOUND');

      return updated;
    },
  );

  // GN-4.
  app.delete(
    '/api/gift-notes/:noteId',
    { schema: { params: noteParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.edit');

      const { noteId } = request.params;
      if (!isUuid(noteId)) throw new AppError('NOT_FOUND');
      if (!(await giftNotes.deleteNote(giftNotesOf(actor), noteId))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(204).send();
    },
  );

  // GN-5.
  app.get(
    '/api/gift-notes/recipients',
    { schema: { response: { 200: giftNoteRecipientsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.view');

      return giftNotes.listRecipients(giftNotesOf(actor));
    },
  );

  // GN-6.
  app.delete(
    '/api/gift-notes/names/:nameId',
    { schema: { params: nameParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.edit');

      const { nameId } = request.params;
      if (!isUuid(nameId)) throw new AppError('NOT_FOUND');
      if (!(await giftNotes.forgetName(giftNotesOf(actor), nameId))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(204).send();
    },
  );

  // GN-7. Вишлист без доступа, свой, несуществующий — один ответ 404.
  app.get(
    '/api/gift-notes/for-wishlist/:wishlistId',
    { schema: { params: wishlistParamsSchema, response: { 200: giftNotesResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'giftNote.view');

      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const notes = await giftNotes.listForWishlist(giftNotesOf(actor), wishlistId);
      if (!notes) throw new AppError('NOT_FOUND');

      return { notes };
    },
  );

  done();
};
