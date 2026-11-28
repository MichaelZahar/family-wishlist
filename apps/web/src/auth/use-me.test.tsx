import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { errorResponse, jsonResponse, makeMe, renderWithProviders } from '../test/render';
import { meQueryKey, useMe } from './use-me';

function Probe() {
  const { status, data } = useMe();
  return (
    <output>
      {status}:{data === undefined ? 'undefined' : JSON.stringify(data)}
    </output>
  );
}

describe('useMe', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T025: запрашивает GET /api/me и отдаёт Me', async () => {
    const me = makeMe();
    const { fetchMock, queryClient } = renderWithProviders(<Probe />, { me });

    expect(await screen.findByText(`success:${JSON.stringify(me)}`)).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/me');
    expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
  });

  it('T025: ключ запроса — ["me"]', () => {
    expect(meQueryKey).toEqual(['me']);
  });

  it('T025: 401 UNAUTHENTICATED — данные null, не ошибка', async () => {
    const { queryClient } = renderWithProviders(<Probe />, { me: null });

    expect(await screen.findByText('success:null')).toBeDefined();
    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
  });

  it('T025: прочие ошибки — ошибка запроса', async () => {
    renderWithProviders(<Probe />, {
      handlers: { 'GET /api/me': () => jsonResponse(500, { message: 'Internal Server Error' }) },
    });

    expect(await screen.findByText('error:undefined')).toBeDefined();
  });

  it('T025: 401 с другим кодом — ошибка запроса, не «нет сессии»', async () => {
    renderWithProviders(<Probe />, {
      handlers: { 'GET /api/me': () => errorResponse(401, 'INVALID_EMAIL_OR_PASSWORD') },
    });

    expect(await screen.findByText('error:undefined')).toBeDefined();
  });

  // Замечание ревью: ответ не по контракту — сбой, а не «сессии нет». Иначе вошедший
  // пользователь при расхождении контракта молча оказался бы на странице входа.
  it.each([
    ['пустой объект', {}],
    ['null', null],
    ['Me без role', { ...makeMe(), role: undefined }],
    ['неизвестная роль', { ...makeMe(), role: 'owner' }],
    [
      'неподдерживаемый язык профиля',
      makeMe({ profile: { ...makeMe().profile, language: 'de' as 'ru' } }),
    ],
    ['Me без profile', { ...makeMe(), profile: undefined }],
    ['id не UUID', makeMe({ user: { ...makeMe().user, id: 'not-a-uuid' } })],
    [
      'конверт ошибки со статусом 200',
      { error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' } },
    ],
  ])(
    'E-2, contracts/api.md «Типы» Me: 200 с телом не по meSchema (%s) — ошибка запроса, не «нет сессии»',
    async (_title, body) => {
      const { queryClient, fetchMock } = renderWithProviders(<Probe />, {
        handlers: { 'GET /api/me': () => jsonResponse(200, body) },
      });

      expect(await screen.findByText('error:undefined')).toBeDefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // В кеше нет ни `null` («гость»), ни непроверенного тела.
      expect(queryClient.getQueryData(meQueryKey)).toBeUndefined();
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('error');
    },
  );
});
