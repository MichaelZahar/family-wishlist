import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

// Диалог подтверждения в разметке (N-UX-02): фокус переходит внутрь и не выходит по Tab,
// Escape закрывает, после закрытия фокус возвращается на элемент, открывший диалог.

interface ConfirmDialogProps {
  // Тексты, уже переведённые.
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  // Запрос подтверждённого действия идёт: повторное подтверждение недоступно.
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  // Если на момент закрытия ссылка не пуста, фокус уходит на этот элемент:
  // для случая, когда элемент, открывший диалог, исчезает вместе с ним.
  restoreFocusTo?: RefObject<HTMLElement | null>;
  children?: ReactNode;
}

export function ConfirmDialog({
  title,
  confirmLabel,
  cancelLabel,
  busy = false,
  onConfirm,
  onCancel,
  restoreFocusTo,
  children,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  // Цель возврата фокуса читается в момент закрытия, а не открытия.
  const restoreTarget = useRef(restoreFocusTo);
  useEffect(() => {
    restoreTarget.current = restoreFocusTo;
  });

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Безопасное действие по умолчанию — отмена.
    cancelButton.current?.focus();
    return () => {
      const target = restoreTarget.current?.current ?? opener;
      if (target?.isConnected) target.focus();
    };
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [
      ...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []),
    ];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    const active = document.activeElement;
    // Фокус на самом диалоге (после клика по его тексту): Shift+Tab ушёл бы на страницу.
    const outside = active === dialog.current || !dialog.current?.contains(active);
    if (event.shiftKey && (active === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={children ? descriptionId : undefined}
        className="dialog"
        // Клик по тексту диалога переводит фокус на диалог, а не снимает его: `keydown`
        // по-прежнему доходит до обработчика. В обход по Tab диалог не входит.
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId}>{title}</h2>
        {children && <div id={descriptionId}>{children}</div>}
        <div className="button-row">
          <button ref={cancelButton} type="button" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="button-danger" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
