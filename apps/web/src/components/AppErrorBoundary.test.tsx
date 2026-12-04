import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { translation } from '../test/render';
import { AppErrorBoundary } from './AppErrorBoundary';

// D5 (фаза 3, деплой; N-OBS-02, C15): ошибка рендера не оставляет пустой экран — граница ошибок
// вокруг приложения (`Sentry.ErrorBoundary`) показывает запасной экран с текстом `errors.fatal`.
// Sentry без DSN не инициализирован: граница работает и без отправки.

const FATAL_KEY = 'errors.fatal';
const CHILD_TEXT = 'дочерний компонент';
const INITIAL_LANGUAGE = i18n.language;

function Broken(): never {
  throw new Error('test-only render failure');
}

describe('D5 AppErrorBoundary', () => {
  beforeEach(() => {
    // React пишет пойманную ошибку рендера в console.error.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage(INITIAL_LANGUAGE);
  });

  it('C15: ключ errors.fatal есть в ru и en', () => {
    expect(translation('ru', FATAL_KEY), 'ru.json').toBeTruthy();
    expect(translation('en', FATAL_KEY), 'en.json').toBeTruthy();
  });

  it('D5: без ошибки рендерит дочерние элементы', () => {
    render(
      <AppErrorBoundary>
        <p>{CHILD_TEXT}</p>
      </AppErrorBoundary>,
    );

    expect(screen.getByText(CHILD_TEXT)).toBeTruthy();
  });

  it.each(['ru', 'en'] as const)(
    'D5, C15: ошибка рендера (%s) → запасной экран с текстом errors.fatal',
    async (language) => {
      await i18n.changeLanguage(language);
      const text = translation(language, FATAL_KEY);
      expect(text, `${language}.json: ${FATAL_KEY}`).toBeTruthy();

      render(
        <AppErrorBoundary>
          <Broken />
        </AppErrorBoundary>,
      );

      expect(screen.getByText(text ?? '')).toBeTruthy();
    },
  );

  it('D5, C14: запасной экран не показывает текст и стек ошибки', () => {
    const { container } = render(
      <AppErrorBoundary>
        <Broken />
      </AppErrorBoundary>,
    );

    expect(container.textContent).not.toContain('test-only render failure');
  });
});
