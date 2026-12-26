import { act, fireEvent } from '@testing-library/react';

// Действия пользователя для полей с клавиатурой и фокусом (F16, поле «Кому»): порядок событий —
// как в браузере, отменённое событие действия не выполняет.

const focused = () => document.activeElement as HTMLElement;

function moveFocus(element: HTMLElement): void {
  act(() => {
    const target = element.closest<HTMLElement>('input, textarea, button, a, [tabindex]');
    if (target) target.focus();
    else focused().blur();
  });
}

export function click(element: HTMLElement): void {
  if (fireEvent.mouseDown(element)) moveFocus(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

// Нажатие в элементе с фокусом. Enter в поле ввода отправляет форму.
export function press(key: string): void {
  const element = focused();
  if (!fireEvent.keyDown(element, { key })) return;
  if (key === 'Enter' && element instanceof HTMLInputElement && element.form) {
    fireEvent.submit(element.form);
  }
}

// Символы по одному, в конец значения.
export function type(element: HTMLElement, text: string): void {
  click(element);
  for (const char of text) {
    fireEvent.keyDown(element, { key: char });
    fireEvent.change(element, {
      target: { value: (element as HTMLInputElement).value + char },
    });
  }
}

export function paste(element: HTMLElement, text: string): void {
  click(element);
  fireEvent.paste(element);
  fireEvent.change(element, { target: { value: text } });
}

export function clear(element: HTMLElement): void {
  click(element);
  fireEvent.change(element, { target: { value: '' } });
}

// Текст пояснения и ошибки поля — по `aria-describedby`.
export function descriptionOf(element: HTMLElement): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}
