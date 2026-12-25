import { act, render, screen } from '@testing-library/react';
import { StrictMode, useRef, type RefObject } from 'react';
import { describe, expect, it } from 'vitest';

import { useFocusLossOnRemoval } from './focus-loss';

// F6 T082, находка e2e: StrictMode (`pnpm dev`) повторяет эффекты без удаления узла
// (specs/010-reservations/contracts/api.md, «Итог действия и фокус»).

function Action({ focusLost }: { focusLost: RefObject<boolean> }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusLossOnRemoval(ref, focusLost);
  return (
    <div ref={ref}>
      {/* `autoFocus` React выполняет до layout-эффектов: фокус внутри узла уже при монтировании. */}
      <button autoFocus type="button">
        действие
      </button>
    </div>
  );
}

describe('F6 useFocusLossOnRemoval под StrictMode', () => {
  it('монтирование с фокусом внутри потерей фокуса не считается; удаление — считается', () => {
    const focusLost = { current: false };
    const view = render(
      <StrictMode>
        <Action focusLost={focusLost} />
      </StrictMode>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button'));
    expect(focusLost.current).toBe(false);

    view.rerender(<StrictMode>{null}</StrictMode>);
    expect(focusLost.current).toBe(true);
  });

  it('фокус вне узла в момент удаления не отмечается', () => {
    const focusLost = { current: false };
    const view = render(
      <StrictMode>
        <Action focusLost={focusLost} />
      </StrictMode>,
    );
    act(() => {
      screen.getByRole('button').blur();
    });
    view.rerender(<StrictMode>{null}</StrictMode>);
    expect(focusLost.current).toBe(false);
  });
});
