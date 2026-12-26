import type { FeedEntry, Reminder } from '@family-wishlist/shared';
import { describe, expect, it } from 'vitest';

import { confirmLetter, digestLetter, resetLetter, UPDATES_MAX } from './letters.js';

// F10 T006: тексты писем (FR-007…FR-009). Данные вымышленные (C14).

const APP = 'https://app.example.test';
const LIST = { id: '00000000-0000-4000-8000-000000000001', title: 'День <b>рождения</b> & "ко"' };

const REMINDER: Reminder = {
  eventId: '00000000-0000-4000-8000-000000000002',
  ownerDisplayName: 'Анна',
  eventTitle: 'Новоселье',
  occurrenceDate: '2027-03-15',
  daysLeft: 3,
  wishlists: [LIST],
} as Reminder;

function entry(patch: object): FeedEntry {
  return {
    id: '00000000-0000-4000-8000-000000000003',
    time: '2027-03-01T10:00:00.000Z',
    ownerDisplayName: 'Борис',
    wishlists: [LIST],
    ...patch,
  } as FeedEntry;
}

describe('F10 T006 тексты писем', () => {
  it('напоминание: владелец, событие, дата и срок на языке профиля, ссылка на вишлист', () => {
    const content = { reminders: [REMINDER], updates: [] };
    const ru = digestLetter('ru', APP, content);
    const en = digestLetter('en', APP, content);

    expect(ru.subject).toBe('Скоро событие');
    expect(ru.text).toContain('Анна: «Новоселье», 15 марта (через 3 дня)');
    expect(en.text).toContain('Анна: “Новоселье”, March 15 (in 3 days)');
    expect(ru.text).toContain(`${APP}/shared/${LIST.id}`);
    expect(ru.text).toContain(`${APP}/settings`);
    expect(ru.text).not.toContain('/feed');
  });

  it.each([
    [{ type: 'wishlist_opened' }, 'Борис: вам открыт вишлист'],
    [
      { type: 'wish_added', wishCount: 5, wishTitles: ['Атлас', 'Лупа', 'Мяч'] },
      'Борис: добавлено «Атлас», «Лупа», «Мяч» и ещё 2',
    ],
    [
      { type: 'wish_updated', wishTitle: 'Атлас', changedFields: ['price'] },
      'Борис: изменено «Атлас»',
    ],
    [{ type: 'wish_removed', wishTitle: 'Атлас' }, 'Борис: убрано «Атлас»'],
  ])('запись ленты %j', (patch, line) => {
    const letter = digestLetter('ru', APP, { reminders: [], updates: [entry(patch)] });

    expect(letter.subject).toBe('Новое в открытых вам вишлистах');
    expect(letter.text).toContain(line);
    expect(letter.text).toContain(`${APP}/feed`);
  });

  it('F12 R-9: письмо одной из семей называет её, ссылки открывают эту семью', () => {
    const family = { id: '00000000-0000-4000-8000-000000000009', name: 'Дача & сад' };
    const content = { reminders: [REMINDER], updates: [entry({ type: 'wishlist_opened' })] };
    const { text, html } = digestLetter('ru', APP, { ...content, family });

    expect(text).toContain('Семья: «Дача & сад»');
    expect(html).toContain('Семья: «Дача &amp; сад»');
    expect(text.match(/https:\S+/g)!.map((url) => new URL(url).search)).toEqual(
      Array<string>(4).fill(`?family=${family.id}`),
    );
    expect(digestLetter('ru', APP, content).text).not.toMatch(/Семья|\?family=/);
  });

  it('FR-007: не больше 20 записей ленты', () => {
    const updates = Array.from({ length: UPDATES_MAX + 5 }, (_, index) =>
      entry({ type: 'wish_removed', wishTitle: `Желание-${index + 1}.` }),
    );
    const { text } = digestLetter('ru', APP, { reminders: [], updates });

    expect(text.match(/Желание-/g)).toHaveLength(20);
    expect(text).toContain('Желание-20.');
  });

  it('FR-009: значения пользователя в HTML экранированы', () => {
    const letter = digestLetter('ru', APP, {
      reminders: [{ ...REMINDER, ownerDisplayName: '<img src=x>' }],
      updates: [entry({ type: 'wish_removed', wishTitle: '<script>alert(1)</script>' })],
    });

    expect(letter.html).not.toMatch(/<(img|script|b)\b/);
    expect(letter.html).toContain('День &lt;b&gt;рождения&lt;/b&gt; &amp; &quot;ко&quot;');
    expect(letter.text).toContain(LIST.title);
  });

  it('N-UX-04: значения справа налево изолированы, прочие — без лишних символов', () => {
    const { text, html } = digestLetter('ru', APP, {
      reminders: [{ ...REMINDER, ownerDisplayName: 'דנה' }],
      updates: [],
    });

    expect(text).toContain('\u2068דנה\u2069: «Новоселье»');
    expect(html).toContain('\u2068דנה\u2069');
  });

  it.each(['ru', 'en'] as const)('подтверждение и сброс на %s содержат ссылку', (language) => {
    for (const letter of [
      confirmLetter(language, `${APP}/email-confirm#t`),
      resetLetter(language, `${APP}/reset-password#t`),
    ]) {
      expect(letter.text).toMatch(/https:\/\/app\.example\.test\/(email-confirm|reset-password)#t/);
      expect(letter.html).toContain('href="https://app.example.test/');
      expect(letter.html).toContain(`lang="${language}"`);
    }
  });
});
