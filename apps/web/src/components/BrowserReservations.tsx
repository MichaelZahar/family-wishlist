import type { ReservationView } from '@family-wishlist/shared';
import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { isNotFoundError } from '../api/client';
import { useGuestReservations } from '../api/public';
import { listGuestReservations } from '../guest/reservation-store';
import { errorMessageKey } from '../i18n/error-message';
import { CancelGuestReservation } from './CancelGuestReservation';
import { useFocusLossOnRemoval } from './focus-loss';
import { PersonalReservationLink } from './PersonalReservationLink';
import { ReservationItem } from './ReservationItem';

interface BrowserReservationsProps {
  // Меняется, когда страница изменила записи браузера: раскрытый список читает их заново.
  recordsVersion: number;
  locale: string | undefined;
  onCancelled: (wishId: string, token: string) => void;
  onAnnounce: (message: string) => void;
}

// «Мои брони в этом браузере» на `/s` (specs/010-reservations/research.md, R-12, S-2; FR-030).
// Записи читаются, и G-4 отправляется только после раскрытия: до него блок одинаков при записях и
// без них. «Отменить» работает и без активной ссылки вишлиста (FR-032), «Не подарил(а)»
// подаренной — тоже (F9, FR-033).
export function BrowserReservations(props: BrowserReservationsProps) {
  const { t } = useTranslation();
  const warningId = useId();
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const focusLost = useRef(false);

  // Бронь с фокусом исчезла — фокус на кнопку раскрытия. Без зависимостей: она исчезает только при
  // рендере блока.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    toggleRef.current?.focus();
  });

  return (
    <section className="guest-reservations">
      <button
        ref={toggleRef}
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
      {open && <BrowserReservationList {...props} focusLost={focusLost} />}
    </section>
  );
}

function BrowserReservationList({
  recordsVersion,
  locale,
  focusLost,
  onCancelled,
  onAnnounce,
}: BrowserReservationsProps & { focusLost: RefObject<boolean> }) {
  const { t } = useTranslation();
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
          {items.map(({ wishId, token, reservation }) => (
            <BrowserReservationRow
              key={token}
              token={token}
              reservation={reservation}
              locale={locale}
              focusLost={focusLost}
              onCancelled={() => {
                onCancelled(wishId, token);
              }}
              onAnnounce={onAnnounce}
            />
          ))}
        </ul>
      )}
    </>
  );
}

interface BrowserReservationRowProps {
  token: string;
  reservation: ReservationView;
  locale: string | undefined;
  focusLost: RefObject<boolean>;
  onCancelled: () => void;
  onAnnounce: (message: string) => void;
}

function BrowserReservationRow({
  token,
  reservation,
  locale,
  focusLost,
  onCancelled,
  onAnnounce,
}: BrowserReservationRowProps) {
  const titleId = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  useFocusLossOnRemoval(rowRef, focusLost);

  return (
    <li ref={rowRef} className="item-row">
      <ReservationItem
        reservation={reservation}
        locale={locale}
        titleId={titleId}
        guest
        actions={
          <>
            <PersonalReservationLink token={token} titleId={titleId} />
            <CancelGuestReservation
              token={token}
              title={reservation.title}
              gifted={reservation.gifted}
              onCancelled={onCancelled}
              onAnnounce={onAnnounce}
            />
          </>
        }
      />
    </li>
  );
}
