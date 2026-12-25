import { useLayoutEffect, useRef, type RefObject } from 'react';

// Фокус исчезает вместе с элементом (specs/008-event-reminders/research.md, R-11;
// specs/010-reservations/contracts/api.md, «Итог действия и фокус»). Элемент с фокусом внутри
// удаляется — `focusLostRef` становится `true`; куда перевести фокус, решает владелец `focusLostRef`.
// Фокус, который пользователь увёл сам, не отмечается. Без `focusLostRef` хук ничего не делает.
//
// Очистка layout-эффекта идёт до удаления узла из DOM: фокус внутри него ещё виден.
// StrictMode повторяет эффекты без удаления узла: очистка ставит отметку, повторный запуск того же
// экземпляра её снимает. После настоящего удаления экземпляр эффекты не запускает.
export function useFocusLossOnRemoval(
  ref: RefObject<HTMLElement | null>,
  focusLostRef: RefObject<boolean> | undefined,
): void {
  const marked = useRef(false);
  useLayoutEffect(() => {
    if (marked.current) {
      marked.current = false;
      if (focusLostRef) focusLostRef.current = false;
    }
    const node = ref.current;
    return () => {
      if (!focusLostRef || !node?.contains(document.activeElement)) return;
      marked.current = true;
      focusLostRef.current = true;
    };
  }, [ref, focusLostRef]);
}
