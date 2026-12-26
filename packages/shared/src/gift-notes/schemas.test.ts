import { describe, expect, it } from 'vitest';

import { giftNoteInputSchema, giftNoteNameKey } from '../index.js';

// F16 T001: specs/016-gift-notes/contracts/api.md, «GiftNoteInput»; FR-002.

const PROFILE_ID = '00000000-0000-4000-8000-000000000001';

describe('F16 T001 giftNoteInputSchema', () => {
  it('FR-002: получатель — профиль или имя; пустые ссылка и описание → null; поля вне схемы отброшены', () => {
    expect(
      giftNoteInputSchema.parse({
        title: '  Лыжи ',
        url: '',
        recipients: [{ profileId: PROFILE_ID }, { name: ' Коллега Оля ' }],
        authorProfileId: PROFILE_ID,
      }),
    ).toEqual({
      title: 'Лыжи',
      description: null,
      url: null,
      imageUrl: null,
      recipients: [{ profileId: PROFILE_ID }, { name: 'Коллега Оля' }],
    });
  });

  it.each([
    ['пустое название', { title: ' ', recipients: [{ name: 'Оля' }] }, 'title'],
    [
      'ссылка без http',
      { title: 'Лыжи', url: 'ftp://a.test', recipients: [{ name: 'Оля' }] },
      'url',
    ],
    [
      'картинка без ссылки',
      { title: 'Лыжи', imageUrl: 'https://cdn.example.test/a.jpg', recipients: [{ name: 'Оля' }] },
      'imageUrl',
    ],
    ['нет получателей', { title: 'Лыжи', recipients: [] }, 'recipients'],
    ['пустое имя', { title: 'Лыжи', recipients: [{ name: ' ' }] }, 'recipients'],
    ['не UUID', { title: 'Лыжи', recipients: [{ profileId: 'abc' }] }, 'recipients'],
    [
      'получателей больше 20',
      { title: 'Лыжи', recipients: Array.from({ length: 21 }, (_, i) => ({ name: `Имя ${i}` })) },
      'recipients',
    ],
  ])('FR-002: %s → отказ на поле', (_label, input, path) => {
    const result = giftNoteInputSchema.safeParse(input);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([path]);
  });

  it('Q-151, R-2: ключ имени не зависит от регистра', () => {
    expect(giftNoteNameKey('МИША')).toBe(giftNoteNameKey('Миша'));
    expect(giftNoteNameKey('Миша')).not.toBe(giftNoteNameKey('Маша'));
  });
});
