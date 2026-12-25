import { useTranslation } from 'react-i18next';

import { formatEventDate } from './event-date';

// «Уйдёт в архив <дата>» у активного вишлиста с событием (specs/011-gift-history/spec.md, FR-006):
// `date` — `Wishlist.archivesOn`, полная дата по языку интерфейса.
export function ArchivesOn({ date }: { date: string }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="item-line">
      {t('history.archive.on', { date: formatEventDate(i18n.language, date, false) })}
    </p>
  );
}
