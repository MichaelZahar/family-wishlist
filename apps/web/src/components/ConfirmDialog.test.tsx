import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialog } from './ConfirmDialog';

// F-30 (ревью T080), N-UX-02: диалог подтверждения управляется с клавиатуры и после клика
// по его тексту. Заголовок и описание фокус не принимают: браузер по `mousedown` снимает фокус
// с кнопки диалога, и `keydown` перестаёт доходить до обработчика на диалоге.
//
// Допущения модели браузера (jsdom фокус по клику и по Tab не двигает):
//   - `mousedown`, не отменённый `preventDefault`, переводит фокус на ближайшего предка,
//     принимающего фокус (в том числе `tabindex="-1"`), а без такого — снимает фокус (`body`);
//   - `keydown` приходит на элемент с фокусом, без фокуса — на `body`;
//   - Tab, не отменённый `preventDefault`, переводит фокус на следующий (Shift+Tab — предыдущий)
//     элемент обхода в порядке документа; от `body` — на первый (последний) элемент документа.

const TITLE = 'Отозвать приглашение?';
const DESCRIPTION = 'Ссылка перестанет действовать.';
const CONFIRM = 'Отозвать';
const CANCEL = 'Отмена';
const PAGE_BEFORE = 'кнопка страницы до диалога';
const PAGE_AFTER = 'кнопка страницы после диалога';

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select, textarea, [tabindex]';

afterEach(() => {
  cleanup();
});

function renderDialog() {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();

  render(
    <main>
      <button type="button">{PAGE_BEFORE}</button>
      <ConfirmDialog
        title={TITLE}
        confirmLabel={CONFIRM}
        cancelLabel={CANCEL}
        onConfirm={onConfirm}
        onCancel={onCancel}
      >
        {DESCRIPTION}
      </ConfirmDialog>
      <button type="button">{PAGE_AFTER}</button>
    </main>,
  );

  return { onCancel, onConfirm, dialog: screen.getByRole('alertdialog', { name: TITLE }) };
}

// Клик мышью по элементу, как его обрабатывает браузер (см. допущения).
function clickLikeBrowser(element: HTMLElement): void {
  const notPrevented = fireEvent.mouseDown(element);

  if (notPrevented) {
    const target = element.closest<HTMLElement>(FOCUSABLE);

    if (target) target.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

function focusTarget(): Element {
  return document.activeElement ?? document.body;
}

function pressEscape(): void {
  fireEvent.keyDown(focusTarget(), { key: 'Escape', code: 'Escape' });
}

function pressTab({ shift = false } = {}): void {
  const active = focusTarget();
  const notPrevented = fireEvent.keyDown(active, { key: 'Tab', code: 'Tab', shiftKey: shift });

  if (!notPrevented) return;

  const stops = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.tabIndex >= 0,
  );
  const following = (element: HTMLElement) =>
    (active.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const preceding = (element: HTMLElement) =>
    (active.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  const fromBody = active === document.body;
  const next = shift
    ? ((fromBody ? stops : stops.filter(preceding)).at(-1) ?? stops.at(-1))
    : ((fromBody ? stops : stops.filter(following))[0] ?? stops[0]);

  next?.focus();
}

function expectFocusInside(dialog: HTMLElement): void {
  expect(dialog.contains(document.activeElement)).toBe(true);
}

const TEXTS = [
  ['заголовку', TITLE],
  ['описанию', DESCRIPTION],
] as const;

describe('ConfirmDialog', () => {
  it('N-UX-02: при открытии фокус — на кнопке отмены; Escape закрывает диалог', () => {
    const { onCancel, onConfirm } = renderDialog();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: CANCEL }));

    pressEscape();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('N-UX-02: Tab с последней кнопки и Shift+Tab с первой остаются в диалоге', () => {
    const { dialog } = renderDialog();

    pressTab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CONFIRM }));
    pressTab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CANCEL }));
    pressTab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CONFIRM }));
    expectFocusInside(dialog);
  });

  it.each(TEXTS)(
    'F-30, N-UX-02: после клика по %s фокус остаётся внутри диалога',
    (_where, value) => {
      const { dialog, onCancel } = renderDialog();

      clickLikeBrowser(screen.getByText(value));

      expectFocusInside(dialog);
      expect(onCancel).not.toHaveBeenCalled();
    },
  );

  it.each(TEXTS)('F-30, N-UX-02: после клика по %s Escape закрывает диалог', (_where, value) => {
    const { onCancel, onConfirm } = renderDialog();

    clickLikeBrowser(screen.getByText(value));
    pressEscape();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each(TEXTS)(
    'F-30, N-UX-02: после клика по %s Tab не уводит фокус на страницу под диалогом',
    (_where, value) => {
      const { dialog } = renderDialog();

      clickLikeBrowser(screen.getByText(value));
      pressTab();

      expectFocusInside(dialog);
      expect(document.activeElement).not.toBe(screen.getByRole('button', { name: PAGE_BEFORE }));
      expect(document.activeElement).not.toBe(screen.getByRole('button', { name: PAGE_AFTER }));

      // Полный круг: фокус не выходит из диалога.
      for (let step = 0; step < 4; step += 1) {
        pressTab();
        expectFocusInside(dialog);
      }
    },
  );

  it.each(TEXTS)(
    'F-30, N-UX-02: после клика по %s Shift+Tab не уводит фокус на страницу под диалогом',
    (_where, value) => {
      const { dialog } = renderDialog();

      clickLikeBrowser(screen.getByText(value));
      pressTab({ shift: true });

      expectFocusInside(dialog);

      for (let step = 0; step < 4; step += 1) {
        pressTab({ shift: true });
        expectFocusInside(dialog);
      }
    },
  );

  it('F-30: клик по фону вне диалога по-прежнему закрывает его', () => {
    const { dialog, onCancel } = renderDialog();
    const backdrop = dialog.parentElement;

    expect(backdrop).not.toBeNull();
    if (backdrop) clickLikeBrowser(backdrop);

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
