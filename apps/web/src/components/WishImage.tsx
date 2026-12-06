import { useState } from 'react';

// Картинка желания (research.md, R-22; FR-018…FR-020, N-UX-06; C24).
// Нет картинки или ошибка загрузки — заглушка того же размера без внешних ресурсов.

interface WishImageProps {
  src: string | null;
  width: number;
  height: number;
  loading: 'lazy' | 'eager';
  className?: string;
}

export function WishImage({ src, width, height, loading, className }: WishImageProps) {
  // Адрес, загрузка которого не удалась; новый `src` снова показывает картинку.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src === null || src === failedSrc) {
    return (
      <span
        className={className ? `wish-image-placeholder ${className}` : 'wish-image-placeholder'}
        aria-hidden="true"
        style={{ width: `${width}px`, height: `${height}px` }}
      />
    );
  }

  return (
    <img
      className={className ? `wish-image ${className}` : 'wish-image'}
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      decoding="async"
      loading={loading}
      width={width}
      height={height}
      onError={() => {
        setFailedSrc(src);
      }}
    />
  );
}
