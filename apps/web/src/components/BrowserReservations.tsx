import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isNotFoundError } from '../api/client';
import { useGuestReservations } from '../api/public';
import { listGuestReservations } from '../guest/reservation-store';
import { errorMessageKey } from '../i18n/error-message';
import { PersonalReservationLink } from './PersonalReservationLink';
import { ReservationItem } from './ReservationItem';

interface BrowserReservationsProps {
  // Меняется, когда страница изменила записи браузера: раскрытый список читает их заново.
  recordsVersion: number;
  locale: string | undefined;
}

// «Мои брони в этом браузере» на `/s` (specs/010-reservations/research.md, R-12, S-2; FR-030).
// Записи читаются, и G-4 отправляется только после раскрытия: до него блок одинаков при записях и
// без них.
export function BrowserReservations({ recordsVersion, locale }: BrowserReservationsProps) {
  const { t } = useTranslation();
  const warningId = useId();
  const [open, setOpen] = useState(false);

  return (
    <section className="guest-reservations">
      <button
        type="button"
        aria-expanded={open}
        aria-describedby={warningId}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        {t('reservations.guest.browserList')}
      </button>
      <p id={warningId} className="item-line">
        {t('reservations.guest.ownerWarning')}
      </p>
      {open && <BrowserReservationList recordsVersion={recordsVersion} locale={locale} />}
    </section>
  );
}

function BrowserReservationList({ recordsVersion, locale }: BrowserReservationsProps) {
  const { t } = useTranslation();
  const listId = useId();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `recordsVersion` — сигнал перечитать.
  const records = useMemo(() => listGuestReservations(), [recordsVersion]);
  const results = useGuestReservations(records);

  const items = records.flatMap(({ wishId, token }, index) => {
    const reservation = results[index]?.data;
    return reservation ? [{ wishId, token, reservation }] : [];
  });
  const pending = results.some(({ isPending }) => isPending);
  // `404` — брони уже нет (FR-034): это не ошибка.
  const failed = results.find(({ error }) => error !== null && !isNotFoundError(error));

  return (
    <>
      {pending && <p role="status">{t('app.loading')}</p>}
      {failed && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(failed.error))}
        </p>
      )}
      {!pending && !failed && items.length === 0 && (
        <p>{t('reservations.guest.browserListEmpty')}</p>
      )}
      {items.length > 0 && (
        <ul className="item-list">
          {items.map(({ wishId, token, reservation }) => {
            const titleId = `${listId}-${wishId}`;
            return (
              <li key={wishId} className="item-row">
                <ReservationItem
                  reservation={reservation}
                  locale={locale}
                  titleId={titleId}
                  actions={<PersonalReservationLink key={token} token={token} titleId={titleId} />}
                />
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
