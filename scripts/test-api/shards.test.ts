import { describe, expect, it } from 'vitest';

import { WorktreeError } from '../worktree/worktree.js';
import { MAX_SHARDS, MIN_SHARDS, shardCount, shardsOf } from './shards.js';

const TEST_URL =
  'postgres://wishlist:s3cr%40t@127.0.0.1:5432/wishlist_009_feed_test?sslmode=disable';

describe('shardCount', () => {
  it.each([
    [1, MIN_SHARDS],
    [8, 6],
    [14, 12],
    [64, MAX_SHARDS],
  ])('без аргумента на %i ядрах — %i', (cpus, expected) => {
    expect(shardCount(undefined, cpus)).toBe(expected);
  });

  it('аргумент важнее числа ядер', () => {
    expect(shardCount('4', 14)).toBe(4);
  });

  it.each(['0', '1', '13', '-2', '2.5', 'abc', ''])('отклоняет «%s»', (argument) => {
    expect(() => shardCount(argument, 14)).toThrow(WorktreeError);
  });
});

describe('shardsOf', () => {
  it('даёт каждой части свою БД, остальное в URL сохраняет', () => {
    expect(shardsOf(TEST_URL, 2)).toEqual([
      {
        index: 1,
        database: 'wishlist_009_feed_test_s1',
        url: TEST_URL.replace('_test', '_test_s1'),
      },
      {
        index: 2,
        database: 'wishlist_009_feed_test_s2',
        url: TEST_URL.replace('_test', '_test_s2'),
      },
    ]);
  });

  it.each([
    ['не задан', undefined],
    ['не тестовая БД', 'postgres://u:p@127.0.0.1:5432/wishlist_dev'],
    ['чужое имя', 'postgres://u:p@127.0.0.1:5432/other_test'],
    ['не локальный хост', 'postgres://u:p@db.example.com:5432/wishlist_test'],
    ['имя длиннее предела', `postgres://u:p@127.0.0.1:5432/wishlist_${'a'.repeat(47)}_test`],
  ])('отклоняет: %s', (_, url) => {
    expect(() => shardsOf(url, 2)).toThrow(WorktreeError);
  });

  it('не выводит пароль в ошибке (C14)', () => {
    let message = '';

    try {
      shardsOf('postgres://u:s3cret@db.example.com/wishlist_test', 2);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain('не на локальный Postgres');
    expect(message).not.toContain('s3cret');
  });
});
