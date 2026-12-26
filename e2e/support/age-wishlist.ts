import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { test } from './app.ts';

// F9 (specs/011-gift-history/research.md, R-15): архив наступает по дате, поэтому сценарий сдвигает
// данные вишлиста на N дней назад, а не часы. Сдвигается и событие: оно ДОЛЖНО принадлежать одному
// вишлисту. Сдвиг выполняется до перехода в архив: снимок архивного вишлиста скрипт не меняет.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export async function ageWishlist(wishlistId: string, days: number) {
  await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--conditions=@family-wishlist/source',
      '--env-file-if-exists=.env',
      '--env-file-if-exists=.env.local',
      'scripts/e2e/age-wishlist.ts',
      wishlistId,
      String(days),
    ],
    { cwd: ROOT },
  );
}

// «Сегодня» сервера + `days` — дата в UTC−12 (D-16).
export function serverDate(days = 0): string {
  return new Date(Date.now() - 12 * HOUR_MS + days * DAY_MS).toISOString().slice(0, 10);
}

// Смена «сегодня» (12:00 UTC) внутри сценария приблизила бы архив на день: если до неё меньше
// `needMs`, сценарий её пережидает.
export async function waitOutDayChange(needMs: number) {
  const left = DAY_MS - ((Date.now() - 12 * HOUR_MS) % DAY_MS);
  if (left > needMs) return;
  test.setTimeout(test.info().timeout + left + 1_000);
  await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}
