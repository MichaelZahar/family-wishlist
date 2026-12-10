import { useTranslation } from 'react-i18next';

// Разделитель шаблона: в переводах и отображаемых именах его нет.
const SLOT = '\u0000';

// Подпись `shared.owner` с именем владельца в `<bdi>`: имя до F5 может содержать U+202E и не
// должно менять порядок текста подписи (research.md, R-17; S-10).
export function OwnerName({ name }: { name: string }) {
  const { t } = useTranslation();
  const [before = '', after = ''] = t('shared.owner', { name: SLOT }).split(SLOT);
  return (
    <p className="item-line shared-owner">
      {before}
      <bdi>{name}</bdi>
      {after}
    </p>
  );
}
