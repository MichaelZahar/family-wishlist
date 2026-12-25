import { useLayoutEffect, type RefObject } from 'react';

// Фокус исчезает вместе с элементом (specs/008-event-reminders/research.md, R-11;
// specs/010-reservations/contracts/api.md, «Итог действия и фокус»). Элемент с фокусом внутри
// удаляется — `focusLost` становится `true`; куда перевести фокус, решает владелец `focusLost`.
// Фокус, который пользователь увёл сам, не отмечается. Без `focusLost` хук ничего не делает.
//
// Очистка layout-эффекта идёт до удаления узла из DOM: фокус внутри него ещё виден.
export function useFocusLossOnRemoval(
  ref: RefObject<HTMLElement | null>,
  focusLost: RefObject<boolean> | undefined,
): void {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (focusLost && node?.contains(document.activeElement)) focusLost.current = true;
    };
  }, [ref, focusLost]);
}
