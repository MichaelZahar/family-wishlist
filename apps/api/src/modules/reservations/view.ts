import type { ReservationView } from '@family-wishlist/shared';

import { wishFingerprint, type FingerprintFields } from './fingerprint.js';

export type ReservationViewInput = {
  reservation: {
    wishTitle: string;
    wishFingerprint: string;
    createdAt: Date;
    status: 'active' | 'gifted';
  };
  // Текущая строка желания, в том числе мягко удалённого.
  wish: FingerprintFields & { store: string | null; deletedAt: Date | null };
  // Текущее имя владельца желания (R-11).
  ownerDisplayName: string;
  // Видно ли желание дарящему сейчас: вычисляет запрос.
  visible: boolean;
  // `member` — RS-2 и RS-4, `guest` — G-4 (F9 R-11).
  viewer: 'member' | 'guest';
};

type AvailableView = Extract<ReservationView, { status: 'available' }>;

// Одно правило показа брони для RS-2, RS-4 и G-4 (specs/010-reservations/research.md, R-11):
// удалено → недоступно → доступно. У первых двух — только данные на момент брони (FR-041…FR-043).
// F9 R-11, S-3: подаренная бронь гостю — всегда «недоступно»: после архива он не читает правок
// владельца, в том числе факта удаления; `changed` у подаренной — всегда false.
export function reservationView({
  reservation,
  wish,
  ownerDisplayName,
  visible,
  viewer,
}: ReservationViewInput): ReservationView {
  const gifted = reservation.status === 'gifted';
  const common = { gifted, ownerDisplayName, reservedAt: reservation.createdAt.toISOString() };

  if (gifted && viewer === 'guest') {
    return { status: 'unavailable', title: reservation.wishTitle, ...common };
  }

  if (wish.deletedAt !== null || !visible) {
    return {
      status: wish.deletedAt !== null ? 'deleted' : 'unavailable',
      title: reservation.wishTitle,
      ...common,
    };
  }

  return {
    status: 'available',
    changed: !gifted && wishFingerprint(wish) !== reservation.wishFingerprint,
    title: wish.title,
    price: wish.price,
    // Код валюты проверен контрактом при записи (F2 R-6).
    currency: wish.currency as AvailableView['currency'],
    store: wish.store,
    url: wish.url,
    ...common,
  };
}
