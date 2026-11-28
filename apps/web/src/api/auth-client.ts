import { createAuthClient } from 'better-auth/react';

// Вход, выход, сброс пароля — роуты B-1…B-4 (contracts/api.md). Базовый путь — `/api/auth`, тот же origin.
export const authClient = createAuthClient();
