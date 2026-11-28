import { createHash, randomBytes } from 'node:crypto';

// Токен приглашения (research.md R-2; N-SEC-05, D-08, I-4): 32 случайных байта, в ссылке —
// base64url (43 символа), в БД — только SHA-256 в hex. Токен не нормализуется и не логируется.

const TOKEN_BYTES = 32;

export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
