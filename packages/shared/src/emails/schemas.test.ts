import { describe, expect, it } from 'vitest';

import { requestPasswordResetBodySchema, timeZoneSchema } from './schemas.js';

describe('F10 T001 схемы', () => {
  it.each(['Asia/Nicosia', 'Europe/Moscow', 'UTC'])('пояс %s принимается', (zone) => {
    expect(timeZoneSchema.safeParse(zone).success).toBe(true);
  });

  it.each(['', 'Mars/Olympus', 'x'.repeat(65)])('пояс «%s» отклоняется', (zone) => {
    expect(timeZoneSchema.safeParse(zone).success).toBe(false);
  });

  it('email запроса сброса нормализуется', () => {
    expect(requestPasswordResetBodySchema.parse({ email: ' Anna@Example.TEST ' })).toEqual({
      email: 'anna@example.test',
    });
  });
});
