import type { GiftNoteRecipient, GiftNoteRecipientsResponse } from '@family-wishlist/shared';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  addRecipient,
  addTyped,
  filterSuggestions,
  recipientKey,
  type AddResult,
  type RecipientErrorKey,
} from './gift-note-recipients';

// Поле «Кому» (specs/016-gift-notes/spec.md, US2): combobox со списком подсказок по образцу ARIA APG,
// выбранные — над полем. Фокус остаётся в поле, активная подсказка — `aria-activedescendant`.

// «Добавить «…»» среди ключей подсказок.
const TYPED_KEY = 'typed';

interface RecipientPickerProps {
  recipients: GiftNoteRecipient[];
  // Невыбранный текст: форма добавляет его при отправке (US2, сценарий 5).
  text: string;
  suggestions: GiftNoteRecipientsResponse;
  // Ошибка, уже переведённая; пусто — ошибки нет.
  error: string | undefined;
  onChange: (
    recipients: GiftNoteRecipient[],
    text: string,
    error: RecipientErrorKey | null,
  ) => void;
}

export function RecipientPicker({
  recipients,
  text,
  suggestions,
  error,
  onChange,
}: RecipientPickerProps) {
  const { t } = useTranslation();
  const id = useId();
  const inputId = `${id}-input`;
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // Ключ, не номер: подсказки могут прийти позже.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const options = filterSuggestions(suggestions, recipients, text);
  const typed = text.trim();
  // «Добавить «…»» — последним: на телефоне Enter есть не у каждой клавиатуры.
  const keys = [...options.map(recipientKey), ...(typed === '' ? [] : [TYPED_KEY])];
  const count = keys.length;
  const active = activeKey === null ? -1 : keys.indexOf(activeKey);
  const expanded = open && count > 0;

  function apply(result: AddResult) {
    onChange(result.recipients, result.rest, result.error);
    const added = result.recipients.slice(recipients.length).map(({ name }) => name);
    if (added.length > 0) {
      setAnnouncement(t('giftNotes.recipients.added', { name: added.join(', ') }));
    }
    setActiveKey(null);
  }

  function choose(index: number) {
    const option = options[index];
    apply(option ? addRecipient(recipients, option) : addTyped(recipients, text, suggestions));
    setOpen(false);
  }

  function remove(recipient: GiftNoteRecipient) {
    const key = recipientKey(recipient);
    onChange(
      recipients.filter((item) => recipientKey(item) !== key),
      text,
      null,
    );
    setAnnouncement(t('giftNotes.recipients.removed', { name: recipient.name }));
    // Кнопка исчезает вместе с получателем.
    inputRef.current?.focus();
  }

  function handleChange(value: string) {
    setOpen(true);
    setActiveKey(null);
    const comma = value.lastIndexOf(',');
    if (comma === -1) {
      onChange(recipients, value, null);
      return;
    }
    const result = addTyped(recipients, value.slice(0, comma), suggestions);
    const tail = value.slice(comma + 1).trimStart();
    apply({ ...result, rest: result.error ? `${result.rest}, ${tail}` : tail });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter подтверждает набор в IME, а не имя.
    if (event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (count === 0) return;
        const down = event.key === 'ArrowDown';
        setOpen(true);
        const start = down ? 0 : count - 1;
        const next = (active + (down ? 1 : count - 1)) % count;
        setActiveKey(keys[!expanded || active === -1 ? start : next] ?? null);
        return;
      }
      case 'Enter':
        // Пустое поле без активной подсказки — обычная отправка формы.
        if (expanded && active !== -1) choose(active);
        else if (typed !== '') choose(options.length);
        else return;
        event.preventDefault();
        return;
      case 'Escape':
        if (!expanded) return;
        event.preventDefault();
        setOpen(false);
        setActiveKey(null);
        return;
      case 'Backspace': {
        const last = recipients.at(-1);
        if (text === '' && last) remove(last);
        return;
      }
      default:
    }
  }

  return (
    <div className="form-field recipient-picker">
      <label htmlFor={inputId}>{t('giftNotes.recipients.label')}</label>
      {recipients.length > 0 && (
        <ul className="recipient-list" aria-label={t('giftNotes.recipients.selected')}>
          {recipients.map((recipient) => (
            <li key={recipientKey(recipient)} className="recipient-chip">
              <bdi>{recipient.name}</bdi>
              <button
                type="button"
                aria-label={t('giftNotes.recipients.remove', { name: recipient.name })}
                onClick={() => {
                  remove(recipient);
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* Над полем: под ним ошибку закрыл бы список подсказок. */}
      {error && (
        <p id={errorId} role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="recipient-combobox">
        <input
          ref={inputRef}
          id={inputId}
          name="recipients"
          type="text"
          role="combobox"
          autoComplete="off"
          enterKeyHint="enter"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && active !== -1 ? optionId(active) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${errorId} ${hintId}` : hintId}
          value={text}
          onChange={(event) => {
            handleChange(event.target.value);
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            setOpen(true);
          }}
          onClick={() => {
            setOpen(true);
          }}
          onBlur={() => {
            setOpen(false);
            setActiveKey(null);
          }}
        />
        {expanded && (
          <ul
            id={listId}
            role="listbox"
            aria-label={t('giftNotes.recipients.suggestions')}
            className="recipient-options"
            // Нажатие и прокрутка списка не снимают фокус с поля.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
          >
            {keys.map((key, index) => {
              const option = options[index];
              return (
                <li
                  key={key}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  ref={(element) => {
                    // В jsdom метода нет.
                    if (index === active) element?.scrollIntoView?.({ block: 'nearest' });
                  }}
                  onClick={() => {
                    choose(index);
                  }}
                >
                  {option ? (
                    <bdi>{option.name}</bdi>
                  ) : (
                    t('giftNotes.recipients.add', { name: typed })
                  )}
                  {option && option.profileId !== null && (
                    <>
                      {' '}
                      <span className="recipient-option-hint">
                        {t('giftNotes.recipients.inFamily')}
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p id={hintId} className="field-hint">
        {t('giftNotes.recipients.hint')}
      </p>
      <p role="status" className="visually-hidden">
        {announcement}
      </p>
    </div>
  );
}
