import { useRef, type ReactNode, type RefObject } from 'react';

import { useFocusLossOnRemoval } from './focus-loss';

interface ReservationActionProps {
  focusLost: RefObject<boolean>;
  className?: string | undefined;
  children: ReactNode;
}

// Действие брони вместе с его диалогом или формой: состояние сменилось, пока фокус внутри, — фокус
// исчезает вместе с ним, и его переводит владелец `focusLost`.
export function ReservationAction({ focusLost, className, children }: ReservationActionProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusLossOnRemoval(ref, focusLost);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
