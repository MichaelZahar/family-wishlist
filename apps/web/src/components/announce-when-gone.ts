import { useLayoutEffect, useRef } from 'react';

// Строка исчезает раньше или позже завершения мутации — порядок не определён. Заданное сообщение
// объявляется один раз: при удалении строки или сразу, если её уже нет.
export function useAnnounceWhenGone(onAnnounce: (message: string) => void) {
  const mounted = useRef(false);
  const message = useRef<string | null>(null);
  const announce = useRef(onAnnounce);
  useLayoutEffect(() => {
    announce.current = onAnnounce;
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (message.current !== null) announce.current(message.current);
    };
  }, []);

  return (next: string | null) => {
    message.current = next;
    if (next !== null && !mounted.current) announce.current(next);
  };
}
