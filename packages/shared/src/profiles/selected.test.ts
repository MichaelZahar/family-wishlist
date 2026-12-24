import { describe, expect, it } from 'vitest';

import * as shared from '../index.js';
import { SELECTED_PROFILE_HEADER } from './selected.js';

// F8 T003: specs/007-child-profiles/contracts/api.md, «Выбранный профиль», «Схемы `packages/shared`»;
// research.md, R-2. Имя заголовка — одно значение для web и API.

describe('F8 T003 SELECTED_PROFILE_HEADER (R-2)', () => {
  it("F8 T003, R-2: SELECTED_PROFILE_HEADER === 'x-profile-id'", () => {
    expect(SELECTED_PROFILE_HEADER).toBe('x-profile-id');
  });

  it('F8 T003, R-2: имя в нижнем регистре — ключ request.headers Node', () => {
    expect(SELECTED_PROFILE_HEADER).toBe(SELECTED_PROFILE_HEADER.toLowerCase());
  });

  it('F8 T003: реэкспорт из packages/shared/src/index.ts', () => {
    expect(shared.SELECTED_PROFILE_HEADER).toBe('x-profile-id');
  });
});
