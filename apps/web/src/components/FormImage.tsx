import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';

import { WishImage } from './WishImage';

// Найденная по ссылке картинка в форме желания и идеи (F3 R-22, F16): миниатюра и «Убрать картинку».
interface FormImageProps {
  src: string;
  onRemove: () => void;
  removeRef?: Ref<HTMLButtonElement>;
}

export function FormImage({ src, onRemove, removeRef }: FormImageProps) {
  const { t } = useTranslation();

  return (
    <figure className="wish-form-image">
      <figcaption>{t('wishes.form.image')}</figcaption>
      <WishImage
        src={src}
        width={64}
        height={64}
        loading="eager"
        className="wish-image-thumbnail"
      />
      <button ref={removeRef} type="button" className="wish-form-image-remove" onClick={onRemove}>
        {t('wishes.form.removeImage')}
      </button>
    </figure>
  );
}
