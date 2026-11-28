import { describe, expect, it } from 'vitest';

import { createQueryClient } from './query-client';

describe('createQueryClient', () => {
  it('T023: повтор запросов выключен', () => {
    expect(createQueryClient().getDefaultOptions().queries?.retry).toBe(false);
  });

  it('T023: каждый вызов создаёт новый QueryClient', () => {
    expect(createQueryClient()).not.toBe(createQueryClient());
  });
});
