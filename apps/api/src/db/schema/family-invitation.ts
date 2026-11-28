import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';

// specs/001-auth-family/data-model.md, «family_invitation» (ADR-007, R-1, R-2).
export const familyInvitation = pgTable(
  'family_invitation',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // D-08: хранится только SHA-256 токена.
    tokenHash: text('token_hash').notNull(),
    createdByProfileId: uuid('created_by_profile_id')
      .notNull()
      .references(() => profile.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    usedByProfileId: uuid('used_by_profile_id').references(() => profile.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('family_invitation_token_hash_uidx').on(table.tokenHash),
    index('family_invitation_family_id_created_at_idx').on(table.familyId, table.createdAt),
  ],
);
