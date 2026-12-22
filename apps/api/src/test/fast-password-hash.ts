import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import type { PasswordHasher } from '../auth/auth.js';

// Быстрый хеш пароля только для тестов API: scrypt Better Auth (~50 мс на вызов) — основная доля
// времени фабрик, которые создают пользователей через `signUpEmail`. Хеш солёный и проверяется
// по-настоящему: неверный пароль → `false`. Формат отличается от scrypt Better Auth
// (`<соль hex>:<ключ hex>`) префиксом, поэтому тест-страж `auth/password-hash.test.ts` отличает
// одно от другого. Рабочий код этот модуль не импортирует (`outbound/outbound-only.test.ts`).
export const FAST_HASH_PREFIX = 'test-sha256';

function digest(salt: string, password: string): Buffer {
  return createHash('sha256')
    .update(`${salt}:${password.normalize('NFKC')}`)
    .digest();
}

export const fastPasswordHasher: PasswordHasher = {
  hash: (password) => {
    const salt = randomBytes(16).toString('hex');

    return Promise.resolve(`${FAST_HASH_PREFIX}:${salt}:${digest(salt, password).toString('hex')}`);
  },
  verify: ({ hash, password }) => {
    const [prefix, salt, key] = hash.split(':');

    if (prefix !== FAST_HASH_PREFIX || !salt || !key) return Promise.resolve(false);

    const expected = Buffer.from(key, 'hex');
    const actual = digest(salt, password);

    return Promise.resolve(expected.length === actual.length && timingSafeEqual(expected, actual));
  },
};
