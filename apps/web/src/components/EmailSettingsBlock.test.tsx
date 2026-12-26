import type { EmailSettings } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { EMAIL_SETTINGS_ROUTE } from '../test/emails';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { jsonBody, requestsTo } from '../test/page';
import { EmailSettingsBlock } from './EmailSettingsBlock';

// F10 T008, US1: блок «Письма». Данные вымышленные (C14).

const EMAIL = 'anna@example.test';
const PATH = '/api/email-settings';

function renderBlock(initial: EmailSettings, handlers: FetchHandlers = {}) {
  const state = { settings: initial };
  const result = renderWithProviders(<EmailSettingsBlock email={EMAIL} />, {
    handlers: {
      [EMAIL_SETTINGS_ROUTE]: () => jsonResponse(200, state.settings),
      [`PUT ${PATH}`]: () => {
        state.settings = { available: true, status: 'pending' };
        return jsonResponse(200, state.settings);
      },
      [`DELETE ${PATH}`]: () => {
        state.settings = { ...state.settings, status: 'off' };
        return new Response(null, { status: 204 });
      },
      ...handlers,
    },
  });
  return { ...result, state };
}

const buttons = () => screen.queryAllByRole('button').map(({ textContent }) => textContent);

describe('F10 T008 EmailSettingsBlock', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('включение передаёт пояс устройства и показывает адрес, куда ушло письмо; затем — выключение', async () => {
    const { fetchMock } = renderBlock({ available: true, status: 'off' });

    fireEvent.click(await screen.findByRole('button', { name: 'Включить письма' }));
    await screen.findByText(`Мы отправили письмо на ${EMAIL}.`, { exact: false });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', PATH)[0])).toEqual({
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(buttons()).toEqual(['Отправить письмо ещё раз', 'Выключить письма']);

    const disable = screen.getByRole('button', { name: 'Выключить письма' });
    disable.focus();
    fireEvent.click(disable);
    await screen.findByText('Письма выключены.');
    // Кнопка исчезла: фокус не потерян.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Письма' }));
    expect(buttons()).toEqual(['Включить письма']);
  });

  it('включены: только выключение', async () => {
    renderBlock({ available: true, status: 'active' });

    await screen.findByText(`Письма включены: ${EMAIL}.`);
    expect(buttons()).toEqual(['Выключить письма']);
  });

  it('отправка не настроена: включить нельзя, прежнее согласие снять можно', async () => {
    const { unmount } = renderBlock({ available: false, status: 'off' });
    await screen.findByText('Отправка писем пока не настроена.');
    expect(buttons()).toEqual([]);
    unmount();

    renderBlock({ available: false, status: 'active' });
    await screen.findByText(`Письма включены: ${EMAIL}.`);
    expect(buttons()).toEqual(['Выключить письма']);
  });

  it('сбой отправки: ошибка видна, состояние перечитано', async () => {
    const { state } = renderBlock(
      { available: true, status: 'off' },
      {
        [`PUT ${PATH}`]: () => {
          state.settings = { available: true, status: 'pending' };
          return errorResponse(503, 'EMAIL_UNAVAILABLE');
        },
      },
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Включить письма' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Не удалось отправить письмо. Попробуйте позже.',
    );
    await waitFor(() => {
      expect(buttons()).toContain('Отправить письмо ещё раз');
    });
  });
});
