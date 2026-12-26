import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { jsonBody, requestsTo } from '../test/page';
import { errorResponse, renderWithProviders, type FetchHandler } from '../test/render';
import { EmailConfirmPage } from './EmailConfirmPage';

// F10 T008, EM-4 (plan.md, R-12). Токен фиктивный (C14).

const PATH = '/api/email-settings/confirm';
const TOKEN = 'fake-confirm-token';

function renderPage(route: string, handler: FetchHandler) {
  return renderWithProviders(<EmailConfirmPage />, {
    route,
    handlers: { [`POST ${PATH}`]: handler },
  });
}

describe('F10 T008 EmailConfirmPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('открытие ссылки ничего не отправляет; кнопка подтверждает токеном в теле', async () => {
    const { fetchMock, container } = renderPage(
      `/email-confirm#${TOKEN}`,
      () => new Response(null, { status: 204 }),
    );
    const button = await screen.findByRole('button', { name: 'Подтвердить' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.innerHTML).not.toContain(TOKEN);

    fireEvent.click(button);

    expect((await screen.findByRole('status')).textContent).toContain('Письма включены');
    expect(document.activeElement).toBe(screen.getByRole('status'));
    const requests = requestsTo(fetchMock, 'POST', PATH);
    expect(requests).toHaveLength(1);
    expect(jsonBody(requests[0])).toEqual({ token: TOKEN });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('ссылка не действует или без токена — объяснение без кнопки', async () => {
    const { unmount } = renderPage(`/email-confirm#${TOKEN}`, () =>
      errorResponse(400, 'INVALID_TOKEN'),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }));
    expect((await screen.findByRole('alert')).textContent).toContain('недействительна');
    expect(screen.queryByRole('button')).toBeNull();
    unmount();

    renderPage('/email-confirm', () => errorResponse(500, 'INTERNAL_ERROR'));
    expect((await screen.findByRole('alert')).textContent).toContain('недействительна');
  });

  it('другая ошибка — можно повторить', async () => {
    renderPage(`/email-confirm#${TOKEN}`, () => errorResponse(429, 'RATE_LIMITED'));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }));

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Подтвердить' })).toBeTruthy();
  });
});
