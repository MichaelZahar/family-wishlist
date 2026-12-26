import type { To } from 'react-router';

// F12 (specs/015-multiple-families/plan.md, R-10): вход со страницы приглашения возвращает на неё.
// Токен — только в `history.state`: в адрес страницы входа, хранилища и запросы не попадает.

const TOKEN = /^[\w-]{1,128}$/;

export function loginStateFor(token: string): unknown {
  return { inviteToken: token };
}

export function afterLogin(state: unknown): To {
  if (typeof state !== 'object' || state === null || !('inviteToken' in state)) return '/';
  const { inviteToken } = state;

  return typeof inviteToken === 'string' && TOKEN.test(inviteToken)
    ? { pathname: '/invite', hash: `#${inviteToken}` }
    : '/';
}
