import type { ReservationView } from '@family-wishlist/shared';

import { wishFingerprint, type FingerprintFields } from './fingerprint.js';

export type ReservationViewInput = {
  reservation: { wishTitle: string; wishFingerprint: string; createdAt: Date };
  // Текущая строка желания, в том числе мягко удалённого.
  wish: FingerprintFields & { store: string | null; deletedAt: Date | null };
  // Текущее имя владельца желания (R-11).
  ownerDisplayName: string;
  // Видно ли желание дарящему сейчас: вычисляет запрос.
  visible: boolean;
};

type AvailableView = Extract<ReservationView, { status: 'available' }>;

// Одно правило показа брони для RS-2 и G-4 (specs/010-reservations/research.md, R-11):
// удалено → недоступно → доступно. У первых двух — только данные на момент брони (FR-041…FR-043).
export function reservationView({
  reservation,
  wish,
  ownerDisplayName,
  visible,
}: ReservationViewInput): ReservationView {
  const common = { ownerDisplayName, reservedAt: reservation.createdAt.toISOString() };

  if (wish.deletedAt !== null || !visible) {
    return {
      status: wish.deletedAt !== null ? 'deleted' : 'unavailable',
      title: reservation.wishTitle,
      ...common,
    };
  }

  return {
    status: 'available',
    changed: wishFingerprint(wish) !== reservation.wishFingerprint,
    title: wish.title,
    price: wish.price,
    // Код валюты проверен контрактом при записи (F2 R-6).
    currency: wish.currency as AvailableView['currency'],
    store: wish.store,
    url: wish.url,
    ...common,
  };
}
