import type { ReservationView } from '@family-wishlist/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DateTime } from './DateTime';
import { OwnerName } from './OwnerName';
import { Price } from './Price';
import { WishUrl } from './WishUrl';

// Разделитель шаблона, как в `OwnerName`.
const SLOT = '\u0000';

interface ReservationItemProps {
  // Элемент RS-2, RS-4 или G-4.
  reservation: ReservationView;
  // Локаль даты и цены гостевых страниц; без неё — язык интерфейса (N-UX-05).
  locale?: string | undefined;
  // `id` названия: на него ссылаются действия родителя (`aria-describedby`).
  titleId?: string | undefined;
  // Гостевой экран: подаренная — «Вы подарили» вместо пометки F6 (F9, FR-037, R-11).
  guest?: boolean | undefined;
  actions?: ReactNode;
}

// Одна бронь: «Мои брони», блок броней браузера на `/s`, `/s/reservation`
// (specs/010-reservations/research.md, R-11, R-12; FR-038, FR-040…FR-044). Картинки нет.
// Название, магазин и имя владельца — в `<bdi>` (S-8).
export function ReservationItem({
  reservation,
  locale,
  titleId,
  guest = false,
  actions,
}: ReservationItemProps) {
  const { t } = useTranslation();
  const available = reservation.status === 'available' ? reservation : null;
  const giftedByGuest = guest && reservation.gifted;
  const mark = available ? (available.changed ? 'changed' : null) : reservation.status;
  const [before = '', after = ''] = t('reservations.reservedAt', { date: SLOT }).split(SLOT);

  return (
    <div className="reservation-item">
      <p className="item-line">
        <bdi id={titleId} className="wish-title">
          {reservation.title}
        </bdi>
        {mark && !giftedByGuest && (
          <>
            {' '}
            <span className="reservation-mark">
              {t(`reservations.mark.${mark as 'changed' | 'unavailable' | 'deleted'}`)}
            </span>
          </>
        )}
      </p>
      {giftedByGuest && <p className="item-line gifted-mark">{t('history.giftedByYou')}</p>}
      <OwnerName name={reservation.ownerDisplayName} />
      {available && available.store !== null && (
        <p className="item-line wish-store">
          <bdi>{available.store}</bdi>
        </p>
      )}
      {available && available.price !== null && (
        <p className="item-line">
          <Price price={available.price} currency={available.currency} locale={locale} />
        </p>
      )}
      {available && available.url !== null && (
        <p className="item-line">
          <WishUrl url={available.url} />
        </p>
      )}
      <p className="item-line">
        {before}
        <DateTime value={reservation.reservedAt} locale={locale} />
        {after}
      </p>
      {/* F9: у активной брони доступного желания; подаренное владелец уже видит (FR-021). */}
      {available && !available.gifted && (
        <p className="reservation-notice">{t('history.ownerNotice')}</p>
      )}
      {actions}
    </div>
  );
}
