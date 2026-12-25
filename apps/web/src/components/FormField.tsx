import type { InputHTMLAttributes, Ref } from 'react';

// Поле формы: подпись и ошибка связаны с полем (N-UX-02).

type InputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'id' | 'aria-invalid' | 'aria-describedby'
>;

interface FormFieldProps extends InputProps {
  id: string;
  label: string;
  // Текст ошибки, уже переведённый; пусто — ошибки нет.
  error?: string | undefined;
  // `id` пояснения к полю.
  hintId?: string | undefined;
  ref?: Ref<HTMLInputElement>;
}

export function FormField({ id, label, error, hintId, ref, type, ...input }: FormFieldProps) {
  const errorId = `${id}-error`;
  const freeText = type === 'text';

  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        ref={ref}
        id={id}
        type={type}
        autoCapitalize={freeText ? undefined : 'none'}
        spellCheck={freeText ? undefined : false}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [error ? errorId : '', hintId ?? ''].filter(Boolean).join(' ') || undefined
        }
      />
      {error && (
        <p id={errorId} role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
