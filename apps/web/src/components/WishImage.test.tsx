import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { WishImage } from './WishImage';

// F3 T037: картинка желания (specs/004-link-parsing/research.md, R-22; spec.md FR-018, FR-019,
// FR-020, N-UX-06; C24).
//
// Интерфейс компонента (реализует T048):
//   WishImage({ src, width, height, loading, className? }: {
//     src: string | null;          // null — желание без картинки: заглушка (FR-020)
//     width: number;               // px
//     height: number;              // px
//     loading: 'lazy' | 'eager';
//     className?: string;
//   })
//   — `<img src alt="" loading referrerpolicy="no-referrer" decoding="async" width height>`;
//     ошибка загрузки (`onError`) — заглушка того же размера: блок с `aria-hidden="true"`,
//     размер — inline `width`/`height` в px, без внешних ресурсов (CSP `img-src 'self' data:`).
//
// Данные вымышленные (C14).

const SRC = 'https://img.shop.test/a.jpg';
const OTHER_SRC = 'https://img.shop.test/b.jpg';

function image(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector('img');
}

function placeholder(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>('[aria-hidden="true"]');
  expect(element, 'заглушка с aria-hidden="true"').not.toBeNull();
  return element as HTMLElement;
}

function expectNoExternalResources(container: HTMLElement) {
  expect(container.querySelector('img, picture, source, svg image, iframe, object')).toBeNull();
  expect(container.innerHTML).not.toMatch(/url\(|https?:/);
}

describe('F3 T037 WishImage', () => {
  it('R-22, FR-018, C24: <img> с src, alt="", referrerpolicy="no-referrer", decoding="async", width, height', () => {
    const { container } = render(<WishImage src={SRC} width={64} height={64} loading="lazy" />);
    const img = image(container);

    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(SRC);
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img?.getAttribute('decoding')).toBe('async');
    expect(img?.getAttribute('width')).toBe('64');
    expect(img?.getAttribute('height')).toBe('64');
  });

  it.each(['lazy', 'eager'] as const)('R-22, FR-017: loading="%s" — из свойства', (loading) => {
    const { container } = render(
      <WishImage src={SRC} width={240} height={240} loading={loading} />,
    );

    expect(image(container)?.getAttribute('loading')).toBe(loading);
  });

  it('R-22: размер — из свойств width и height', () => {
    const { container } = render(<WishImage src={SRC} width={240} height={180} loading="eager" />);

    expect(image(container)?.getAttribute('width')).toBe('240');
    expect(image(container)?.getAttribute('height')).toBe('180');
  });

  it('FR-019, N-UX-06: ошибка загрузки → заглушка того же размера с aria-hidden="true", без внешних ресурсов', () => {
    const { container } = render(<WishImage src={SRC} width={64} height={64} loading="lazy" />);
    const img = image(container);
    expect(img).not.toBeNull();

    fireEvent.error(img as HTMLImageElement);

    expect(image(container)).toBeNull();
    const stub = placeholder(container);
    expect(stub.style.width).toBe('64px');
    expect(stub.style.height).toBe('64px');
    expectNoExternalResources(container);
  });

  it('FR-019: заглушка страницы желания — размер 240 × 180', () => {
    const { container } = render(<WishImage src={SRC} width={240} height={180} loading="eager" />);

    fireEvent.error(image(container) as HTMLImageElement);

    const stub = placeholder(container);
    expect(stub.style.width).toBe('240px');
    expect(stub.style.height).toBe('180px');
  });

  it('FR-020: src = null → та же заглушка, без <img>', () => {
    const { container } = render(<WishImage src={null} width={64} height={64} loading="lazy" />);

    expect(image(container)).toBeNull();
    const stub = placeholder(container);
    expect(stub.style.width).toBe('64px');
    expect(stub.style.height).toBe('64px');
    expectNoExternalResources(container);
  });

  it('R-22: новая картинка после ошибки прежней показывается', () => {
    const { container, rerender } = render(
      <WishImage src={SRC} width={64} height={64} loading="lazy" />,
    );
    fireEvent.error(image(container) as HTMLImageElement);
    expect(image(container)).toBeNull();

    rerender(<WishImage src={OTHER_SRC} width={64} height={64} loading="lazy" />);

    expect(image(container)?.getAttribute('src')).toBe(OTHER_SRC);
  });

  it('C24: адрес картинки — только атрибут src, не разметка', () => {
    const tricky = 'https://img.shop.test/a.jpg?"><script>alert(1)</script>';
    const { container } = render(<WishImage src={tricky} width={64} height={64} loading="lazy" />);

    expect(image(container)?.getAttribute('src')).toBe(tricky);
    expect(container.querySelector('script')).toBeNull();
  });
});
