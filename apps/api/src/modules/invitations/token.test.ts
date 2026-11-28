import { createHash } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

// T047. Источник: specs/001-auth-family/tasks.md T047, T051; research.md R-2 (32 случайных байта,
// в ссылке — base64url, в БД — только SHA-256); data-model.md, `family_invitation.token_hash`,
// I-4; docs/nfr.md N-SEC-05 (≥ 128 бит), D-08.

// Интерфейс модуля из T051. Модуль подключается по пути-переменной: до реализации его нет,
// и статический импорт ломал бы `pnpm typecheck` всего пакета.
type TokenModule = {
  generateToken(): string;
  hashToken(token: string): string;
};

const MODULE_PATH = './token.js';

const TOKEN_BYTES = 32;
const TOKEN_LENGTH = 43;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SAMPLE_SIZE = 1000;
// Фиктивные значения только для тестов (C14).
const FAKE_TOKEN = 'fake-invitation-token-0001';
const OTHER_FAKE_TOKEN = 'fake-invitation-token-0002';

describe('T047 токен приглашения (R-2)', () => {
  let token: TokenModule;

  beforeAll(async () => {
    token = (await import(/* @vite-ignore */ MODULE_PATH)) as TokenModule;
  });

  describe('generateToken', () => {
    it('T047 R-2: токен — 43 символа алфавита base64url, без паддинга', () => {
      const value = token.generateToken();

      expect(value).toHaveLength(TOKEN_LENGTH);
      expect(value).toMatch(BASE64URL);
      expect(value).not.toContain('=');
    });

    it('T047 R-2, N-SEC-05: токен декодируется из base64url ровно в 32 байта', () => {
      const value = token.generateToken();
      const bytes = Buffer.from(value, 'base64url');

      expect(bytes).toHaveLength(TOKEN_BYTES);
      // Обратное кодирование даёт ту же строку: токен — каноническая запись этих байтов.
      expect(bytes.toString('base64url')).toBe(value);
    });

    it('T047 R-2: два вызова дают разные токены', () => {
      expect(token.generateToken()).not.toBe(token.generateToken());
    });

    it('T047 R-2: 1000 вызовов — 1000 разных токенов нужного формата', () => {
      const values = Array.from({ length: SAMPLE_SIZE }, () => token.generateToken());

      expect(new Set(values).size).toBe(SAMPLE_SIZE);
      expect(values.every((value) => value.length === TOKEN_LENGTH && BASE64URL.test(value))).toBe(
        true,
      );
    });

    it('T047 R-3: токен без изменений переносится во фрагменте ссылки', () => {
      const value = token.generateToken();
      const url = new URL(`http://localhost:5173/invite#${value}`);

      expect(url.hash).toBe(`#${value}`);
      expect(encodeURIComponent(value)).toBe(value);
    });
  });

  describe('hashToken', () => {
    it('T047 R-2: хеш — 64 символа hex в нижнем регистре', () => {
      expect(token.hashToken(FAKE_TOKEN)).toMatch(SHA256_HEX);
    });

    it('T047 R-2: хеш — SHA-256 токена (сверка с node:crypto)', () => {
      const generated = token.generateToken();

      expect(token.hashToken(FAKE_TOKEN)).toBe(
        createHash('sha256').update(FAKE_TOKEN).digest('hex'),
      );
      expect(token.hashToken(generated)).toBe(createHash('sha256').update(generated).digest('hex'));
    });

    it('T047 R-2: известный вектор SHA-256 для строки «abc»', () => {
      expect(token.hashToken('abc')).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });

    it('T047 R-2: хеш детерминирован — один токен даёт один хеш', () => {
      const generated = token.generateToken();

      expect(token.hashToken(FAKE_TOKEN)).toBe(token.hashToken(FAKE_TOKEN));
      expect(token.hashToken(generated)).toBe(token.hashToken(generated));
    });

    it('T047 R-2: разные токены дают разные хеши', () => {
      expect(token.hashToken(FAKE_TOKEN)).not.toBe(token.hashToken(OTHER_FAKE_TOKEN));
      expect(token.hashToken(token.generateToken())).not.toBe(
        token.hashToken(token.generateToken()),
      );
    });

    it('T047 R-2: хеш чувствителен к регистру и пробелам — токен не нормализуется', () => {
      expect(token.hashToken(FAKE_TOKEN.toUpperCase())).not.toBe(token.hashToken(FAKE_TOKEN));
      expect(token.hashToken(` ${FAKE_TOKEN}`)).not.toBe(token.hashToken(FAKE_TOKEN));
    });

    it('T047 I-4, D-08: хеш не содержит токен и не совпадает с ним', () => {
      const generated = token.generateToken();
      const hash = token.hashToken(generated);

      expect(hash).not.toBe(generated);
      expect(hash).not.toContain(generated);
    });
  });
});
