import { useTranslation } from 'react-i18next';

// «Подарено» владельцу: только текст, без имени и дат (specs/011-gift-history/spec.md, FR-016).
// `id` — для `aria-describedby` недоступных действий.
export function GiftedMark({ id }: { id?: string }) {
  const { t } = useTranslation();
  return (
    <p id={id} className="item-line gifted-mark">
      {t('history.gifted')}
    </p>
  );
}
