import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDailyBudget } from './budget.js';

describe('F10 FR-004: createDailyBudget', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('предел действует 24 часа от каждого письма', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T00:00:00Z') });
    const budget = createDailyBudget(2);

    expect(budget.take()).toBe(true);
    vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
    vi.setSystemTime(new Date('2027-03-02T00:00:00Z'));
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
  });
});
