import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import { ApiError } from '../api/client';
import { confirmEmails } from '../api/emails';
import { emailSettingsQueryKey } from '../api/query-keys';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// F10, EM-4 (R-12): подтверждает кнопка, а не открытие ссылки — ссылки открывают и сканеры почты.
// Токен — из фрагмента `/email-confirm#<token>`, на сервер — только в теле `POST` (ADR-009).
export function EmailConfirmPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { hash } = useLocation();
  const [token] = useState(() => hash.slice(1));
  const [state, setState] = useState<'ready' | 'done' | 'invalid'>(
    token === '' ? 'invalid' : 'ready',
  );
  const [error, setError] = useState<ErrorMessageKey | null>(null);
  const inFlight = useRef(false);
  const acted = useRef(false);

  // Кнопка исчезает вместе с состоянием `ready`: фокус переходит на итог.
  function focusOutcome(node: HTMLParagraphElement | null) {
    if (acted.current) node?.focus();
  }

  async function handleConfirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    acted.current = true;
    setError(null);
    try {
      await confirmEmails(token);
      void queryClient.invalidateQueries({ queryKey: emailSettingsQueryKey });
      setState('done');
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'INVALID_TOKEN') setState('invalid');
      else setError(errorMessageKey(failure));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <main className="page">
      <h1>{t('emailConfirm.title')}</h1>
      {state === 'ready' && (
        <>
          <p>{t('emailConfirm.text')}</p>
          {error && (
            <p role="alert" className="form-error">
              {t(error)}
            </p>
          )}
          <button
            type="button"
            className="button-primary"
            onClick={() => {
              void handleConfirm();
            }}
          >
            {t('emailConfirm.submit')}
          </button>
        </>
      )}
      {state === 'done' && (
        <p ref={focusOutcome} tabIndex={-1} role="status" className="form-status">
          {t('emailConfirm.success')}
        </p>
      )}
      {state === 'invalid' && (
        <p ref={focusOutcome} tabIndex={-1} role="alert" className="form-error">
          {t('emailConfirm.invalid')}
        </p>
      )}
      <p className="form-footer">
        <Link to="/settings">{t('emailConfirm.homeLink')}</Link>
      </p>
    </main>
  );
}
