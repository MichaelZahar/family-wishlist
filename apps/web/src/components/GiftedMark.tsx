import { useTranslation } from 'react-i18next';

// «Подарено» владельцу: только текст, без имени и дат (specs/011-gift-history/spec.md, FR-016).
export function GiftedMark() {
  const { t } = useTranslation();
  return <p className="item-line gifted-mark">{t('history.gifted')}</p>;
}
