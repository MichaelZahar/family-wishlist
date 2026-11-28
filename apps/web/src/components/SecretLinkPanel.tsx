import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

// Ссылка с токеном, показанная один раз (FR-038): живёт в состоянии страницы-владельца,
// панель её никуда не сохраняет. Длинная ссылка — в поле, а не в тексте (N-UX-01).

export interface SecretLinkLabels {
  link: string;
  hint: string;
  copy: string;
  copied: string;
  close: string;
}

interface SecretLinkPanelProps {
  url: string;
  // Тексты, уже переведённые.
  labels: SecretLinkLabels;
  title?: string | undefined;
  onClose: () => void;
  // Дополнительные сведения о ссылке, например срок действия.
  children?: ReactNode;
}

export function SecretLinkPanel({ url, labels, title, onClose, children }: SecretLinkPanelProps) {
  const inputId = useId();
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);

  // Фокус переходит к появившейся ссылке: с клавиатуры её можно скопировать сразу.
  useEffect(() => {
    input.current?.focus();
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Буфер обмена недоступен: ссылка выделяется для ручного копирования.
      setCopied(false);
      input.current?.focus();
      input.current?.select();
    }
  }

  return (
    <div className="link-panel">
      {title && <h2>{title}</h2>}
      <div className="form-field">
        <label htmlFor={inputId}>{labels.link}</label>
        <input
          ref={input}
          id={inputId}
          type="text"
          readOnly
          value={url}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={hintId}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
      </div>
      <p id={hintId} className="link-panel-hint">
        {labels.hint}
      </p>
      {children}
      <div className="button-row">
        <button
          type="button"
          onClick={() => {
            void handleCopy();
          }}
        >
          {labels.copy}
        </button>
        <button type="button" onClick={onClose}>
          {labels.close}
        </button>
      </div>
      <p role="status" className="form-status">
        {copied ? labels.copied : ''}
      </p>
    </div>
  );
}
