import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { jsonBody, requestsTo } from '../test/page';
import { errorResponse, renderWithProviders, type FetchHandler } from '../test/render';
import { ForgotPasswordPage } from './ForgotPasswordPage';

// F10 T008, US3, E-14. Данные вымышленные (C14).

const PATH = '/api/password-reset';

function renderPage(handler: FetchHandler) {
  return renderWithProviders(<ForgotPasswordPage />, { handlers: { [`POST ${PATH}`]: handler } });
}

function submit(value: string) {
  fireEvent.change(screen.getByLabelText('Email аккаунта'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить ссылку' }));
}

describe('F10 T008 ForgotPasswordPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('отправляет email; ответ не говорит, есть ли аккаунт', async () => {
    const { fetchMock } = renderPage(() => new Response(null, { status: 204 }));
    submit('anna@example.test');

    expect((await screen.findByRole('status')).textContent).toContain('Если аккаунт');
    expect(jsonBody(requestsTo(fetchMock, 'POST', PATH)[0])).toEqual({
      email: 'anna@example.test',
    });
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('не email — ошибка поля с фокусом, запроса нет', () => {
    const { fetchMock } = renderPage(() => new Response(null, { status: 204 }));
    submit('anna');

    const input = screen.getByLabelText('Email аккаунта');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('отправка не настроена — совет обратиться к администратору семьи', async () => {
    renderPage(() => errorResponse(503, 'EMAIL_UNAVAILABLE'));
    submit('anna@example.test');

    expect((await screen.findByRole('alert')).textContent).toContain('администратора семьи');
  });

  it('другая ошибка — текст ошибки, форма остаётся', async () => {
    renderPage(() => errorResponse(429, 'RATE_LIMITED'));
    submit('anna@example.test');

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Отправить ссылку' })).toHaveProperty(
      'disabled',
      false,
    );
  });
});
