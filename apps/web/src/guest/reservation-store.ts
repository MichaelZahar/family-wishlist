import { reservationTokenSchema } from '@family-wishlist/shared';

// Гостевые брони этого браузера (specs/010-reservations/research.md, R-3, R-12, S-4; FR-029,
// FR-030). Значение ключа — `{ [wishId]: { token, sentAt, confirmed } }`; имени гостя и названия
// желания нет. Запись меняется и удаляется, только если её токен равен токену запроса: другая
// вкладка могла завести новую бронь.

const STORAGE_KEY = 'family-wishlist.guest-reservations';

// Неподтверждённая бронь моложе этого возраста может быть ещё в полёте (R-12).
const IN_FLIGHT_MS = 60_000;

export interface GuestReservationRecord {
  token: string;
  // `Date.now()` последней отправки G-3.
  sentAt: number;
  // Браузер знает, что бронь создана.
  confirmed: boolean;
}

// Изменения, которые не удалось записать в хранилище: живут до ухода со страницы (R-12).
// `null` — запись удалена.
const unsaved = new Map<string, GuestReservationRecord | null>();

function parseRecord(value: unknown): GuestReservationRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { token, sentAt, confirmed } = value as Record<string, unknown>;
  const parsedToken = reservationTokenSchema.safeParse(token);
  if (!parsedToken.success || typeof sentAt !== 'number' || typeof confirmed !== 'boolean') {
    return undefined;
  }
  return { token: parsedToken.data, sentAt, confirmed };
}

// Хранилище читается каждый раз: его меняют и другие вкладки. Испорченные записи отбрасываются.
function readRecords(): Map<string, GuestReservationRecord> {
  let stored: unknown;
  try {
    stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    stored = null;
  }
  const records = new Map<string, GuestReservationRecord>();
  if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
    for (const [wishId, value] of Object.entries(stored)) {
      const record = parseRecord(value);
      if (record) records.set(wishId, record);
    }
  }
  for (const [wishId, record] of unsaved) {
    if (record) records.set(wishId, record);
    else records.delete(wishId);
  }
  return records;
}

function writeRecord(wishId: string, record: GuestReservationRecord | null): void {
  unsaved.set(wishId, record);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(readRecords())));
    unsaved.clear();
  } catch {
    // Хранилище недоступно: изменение остаётся в `unsaved`.
  }
}

// R-3: 32 случайных байта, base64url без дополнения — 43 символа.
function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export function readGuestReservation(wishId: string): GuestReservationRecord | undefined {
  return readRecords().get(wishId);
}

export function listGuestReservations(): (GuestReservationRecord & { wishId: string })[] {
  return Array.from(readRecords(), ([wishId, record]) => ({ wishId, ...record }));
}

// Перед отправкой G-3. Прежний токен повторяется, только пока бронь не подтверждена (S-4).
export function startGuestReservation(wishId: string): GuestReservationRecord {
  const previous = readGuestReservation(wishId);
  const token = previous && !previous.confirmed ? previous.token : createToken();
  const record = { token, sentAt: Date.now(), confirmed: false };
  writeRecord(wishId, record);
  return record;
}

// G-3 — `204`, G-4 — `200`.
export function confirmGuestReservation(wishId: string, token: string): void {
  const record = readGuestReservation(wishId);
  if (record?.token !== token || record.confirmed) return;
  writeRecord(wishId, { ...record, confirmed: true });
}

// G-3 — `409`.
export function forgetGuestReservation(wishId: string, token: string): void {
  if (readGuestReservation(wishId)?.token === token) writeRecord(wishId, null);
}

// G-5 — `204` и `404`. Личная ссылка желания не знает: запись ищется по токену.
export function forgetGuestReservationByToken(token: string): void {
  for (const { wishId, token: stored } of listGuestReservations()) {
    if (stored === token) writeRecord(wishId, null);
  }
}

// G-4 — `404`.
export function forgetMissingGuestReservation(wishId: string, token: string): void {
  const record = readGuestReservation(wishId);
  if (!record) return;
  if (record.confirmed || Date.now() - record.sentAt >= IN_FLIGHT_MS) {
    forgetGuestReservation(wishId, token);
  }
}
