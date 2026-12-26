import { useTranslation } from 'react-i18next';

import { useGoogleError, useGoogleStatus, useGoToGoogle } from '../api/google';
import { errorMessageKey } from '../i18n/error-message';

// «Войти через Google» на `/login` (F13, US2). Кнопки нет, пока Google не настроен или ответ не
// пришёл: вход по паролю от этого запроса не зависит.
export function GoogleSignIn() {
  const { t } = useTranslation();
  const status = useGoogleStatus();
  const signIn = useGoToGoogle('sign-in');
  const returned = useGoogleError();

  return (
    <>
      {signIn.error ? (
        <p role="alert" className="form-error">
          {t(errorMessageKey(signIn.error))}
        </p>
      ) : (
        returned && (
          <p role="alert" className="form-error">
            {t(returned === 'not_linked' ? 'login.google.notLinked' : 'login.google.failed')}
          </p>
        )
      )}
      {status.data?.available && (
        <div className="form settings-section">
          <button type="button" aria-disabled={signIn.busy} onClick={signIn.go}>
            {t('login.google.submit')}
          </button>
        </div>
      )}
    </>
  );
}
