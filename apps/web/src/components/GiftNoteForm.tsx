import {
  giftNoteInputSchema,
  type GiftNote,
  type GiftNoteInput,
  type GiftNoteRecipient,
} from '@family-wishlist/shared';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import { useGiftNoteRecipients } from '../api/gift-notes';
import { parseLink } from '../api/link-parse';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { FormField } from './FormField';
import { FormImage } from './FormImage';
import {
  addTyped,
  NO_SUGGESTIONS,
  toRecipientInput,
  type RecipientErrorKey,
} from './gift-note-recipients';
import { completeUrl, isParsableUrl } from './link-url';
import { RecipientPicker } from './RecipientPicker';

// Форма идеи подарка (specs/016-gift-notes/spec.md, US1, US2). Ссылка заполняет пустое название и
// картинку; цены и магазина у идеи нет.

// Порядок — порядок полей в форме: фокус на первое поле с ошибкой.
const FIELDS = ['url', 'title', 'description', 'recipients'] as const;
type NoteField = (typeof FIELDS)[number];
type TextField = Exclude<NoteField, 'recipients'>;
type NoteErrorKey =
  | FieldErrorKey
  | RecipientErrorKey
  | 'wishes.form.errors.titleRequired'
  | 'wishes.form.errors.urlInvalid';
// `searching` — разбор ради картинки по кнопке «Найти картинку» (US1, сценарий 7).
type ParseState = 'idle' | 'parsing' | 'searching' | 'failed' | 'noImage';
type FieldErrors = Partial<Record<NoteField, NoteErrorKey | undefined>>;

const KEY_BY_FIELD_ERROR: Partial<Record<string, NoteErrorKey>> = {
  'title:too_small': 'wishes.form.errors.titleRequired',
  'url:invalid_format': 'wishes.form.errors.urlInvalid',
  'recipients:too_small': 'giftNotes.recipients.errors.required',
  'recipients:too_big': 'giftNotes.recipients.errors.tooMany',
  // Ответ API: профиль вне семьи (D-64).
  'recipients:custom': 'giftNotes.recipients.errors.unavailable',
};

// Первая ошибка каждого поля.
function collectErrors(issues: readonly { path: unknown; code: string }[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const { path, code } of issues) {
    const field = FIELDS.find((item) => item === path);
    if (field && !errors[field]) {
      errors[field] = KEY_BY_FIELD_ERROR[`${field}:${code}`] ?? fieldErrorKey(code);
    }
  }
  return errors;
}

interface GiftNoteFormProps {
  // Идея для изменения (GN-3); без неё форма пуста (GN-2).
  initial?: GiftNote;
  onSubmit: (input: GiftNoteInput) => Promise<unknown>;
}

export function GiftNoteForm({ initial, onSubmit }: GiftNoteFormProps) {
  const { t } = useTranslation();
  // Подсказки не загрузились — имена вводятся текстом.
  const suggestions = useGiftNoteRecipients().data ?? NO_SUGGESTIONS;

  const [values, setValues] = useState<Record<TextField, string>>({
    url: initial?.url ?? '',
    title: initial?.title ?? '',
    description: initial?.description ?? '',
  });
  const [recipients, setRecipients] = useState<GiftNoteRecipient[]>(initial?.recipients ?? []);
  const [recipientText, setRecipientText] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Картинка относится к ссылке `sourceUrl`.
  const [imageUrl, setImageUrl] = useState<string | null>(initial?.imageUrl ?? null);
  const [parseState, setParseState] = useState<ParseState>('idle');
  const [sourceUrl, setSourceUrl] = useState(initial?.url ?? '');
  // Действует только последний разбор: смена ссылки и уход со страницы отменяют прежний.
  const parsing = useRef<AbortController | null>(null);
  // Вставка в поле ссылки: фиксация — при следующем изменении значения.
  const pasted = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const findRef = useRef<HTMLButtonElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  // Картинка найдена, пока фокус был на «Найти картинку»: кнопка исчезает, фокус — на «Убрать».
  const focusRemove = useRef(false);

  useEffect(() => {
    if (imageUrl !== null && focusRemove.current) removeRef.current?.focus();
    focusRemove.current = false;
  }, [imageUrl]);

  useEffect(() => {
    const current = parsing;
    return () => {
      current.current?.abort();
    };
  }, []);

  function setValue(field: TextField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  // W-6: картинка и пустое название (US1, сценарии 1, 2 и 7).
  async function fillFromLink(url: string, state: 'parsing' | 'searching') {
    const controller = new AbortController();
    parsing.current = controller;
    setParseState(state);
    let title: string | null = null;
    let image: string | null = null;
    try {
      const result = await parseLink(url, controller.signal);
      if (result.status !== 'failed') ({ title, imageUrl: image } = result);
    } catch {
      // `429`, сетевой сбой, ответ вне контракта: ссылка остаётся.
    }
    if (controller.signal.aborted) return;
    if (state === 'searching') setParseState(image === null ? 'noImage' : 'idle');
    else setParseState(title === null && image === null ? 'failed' : 'idle');
    if (image !== null) {
      focusRemove.current = findRef.current !== null && document.activeElement === findRef.current;
      setImageUrl(image);
    }
    if (title === null || titleRef.current?.value.trim() !== '') return;
    const found = title;
    setValues((current) => (current.title.trim() === '' ? { ...current, title: found } : current));
    setErrors((current) => ({ ...current, title: undefined }));
  }

  function commitUrl(value: string) {
    const url = completeUrl(value);
    if (url !== value) setValue('url', url);
    if (url === sourceUrl) return;
    setSourceUrl(url);
    parsing.current?.abort();
    setImageUrl(null);
    setParseState('idle');
    if (isParsableUrl(url)) void fillFromLink(url, 'parsing');
  }

  // Ошибки под полями; фокус — на первое поле с ошибкой (N-UX-02).
  function showErrors(next: FieldErrors) {
    setErrors(next);
    const first = FIELDS.find((field) => next[field]);
    if (first) formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);

    const url = completeUrl(values.url);
    setValue('url', url);
    // Невыбранный текст становится получателем (US2, сценарий 5).
    const added = addTyped(recipients, recipientText, suggestions);
    setRecipients(added.recipients);
    setRecipientText(added.rest);

    const parsed = giftNoteInputSchema.safeParse({
      url,
      title: values.title,
      description: values.description,
      // Ссылка сменилась без фиксации — картинка прежней ссылки не уходит.
      imageUrl: url === sourceUrl ? imageUrl : null,
      recipients: added.recipients.map(toRecipientInput),
    });
    const found = collectErrors(
      (parsed.error?.issues ?? []).map(({ path, code }) => ({ path: path[0], code })),
    );
    if (added.error) found.recipients = added.error;
    if (!parsed.success || added.error) {
      showErrors(found);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setErrors({});
    try {
      await onSubmit(parsed.data);
      parsing.current?.abort();
    } catch (error) {
      const refused = collectErrors(error instanceof ApiError ? (error.fields ?? []) : []);
      if (Object.keys(refused).length > 0) showErrors(refused);
      else setFormError(errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function errorText(field: NoteField): string | undefined {
    const key = errors[field];
    return key ? t(key) : undefined;
  }

  // Только у зафиксированной ссылки: кнопка, которая появилась при вводе, исчезла бы под фокусом Tab.
  const canFindImage =
    imageUrl === null &&
    parseState !== 'parsing' &&
    values.url === sourceUrl &&
    isParsableUrl(sourceUrl);

  const descriptionError = errorText('description');

  return (
    <form
      ref={formRef}
      className="form"
      noValidate
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <FormField
        id="gift-note-url"
        label={t('giftNotes.form.url')}
        name="url"
        type="url"
        inputMode="url"
        value={values.url}
        onPaste={() => {
          pasted.current = true;
          // Вставка без изменения значения: флаг не переживает текущее событие.
          window.setTimeout(() => {
            pasted.current = false;
          });
        }}
        onChange={(event) => {
          setValue('url', event.target.value);
          if (pasted.current) {
            pasted.current = false;
            commitUrl(event.target.value);
          }
        }}
        onBlur={(event) => {
          commitUrl(event.target.value);
        }}
        error={errorText('url')}
      />
      <p className="parse-status" role="status" aria-live="polite">
        {parseState === 'parsing' && t('wishes.form.parsing')}
        {parseState === 'searching' && t('giftNotes.form.searchingImage')}
        {parseState === 'noImage' && t('giftNotes.form.noImage')}
        {parseState === 'failed' && t('wishes.form.parseFailed')}
      </p>
      {imageUrl !== null && (
        <FormImage
          src={imageUrl}
          removeRef={removeRef}
          onRemove={() => {
            // Кнопка исчезает вместе с картинкой: фокус — на следующее поле.
            titleRef.current?.focus();
            setImageUrl(null);
          }}
        />
      )}
      {canFindImage && (
        <button
          ref={findRef}
          type="button"
          className="wish-form-image-remove"
          aria-disabled={parseState === 'searching' ? true : undefined}
          onClick={() => {
            if (parseState !== 'searching') void fillFromLink(sourceUrl, 'searching');
          }}
        >
          {t('giftNotes.form.findImage')}
        </button>
      )}
      <FormField
        id="gift-note-title"
        label={t('giftNotes.form.title')}
        name="title"
        ref={titleRef}
        type="text"
        value={values.title}
        onChange={(event) => {
          setValue('title', event.target.value);
        }}
        error={errorText('title')}
      />
      <div className="form-field">
        <label htmlFor="gift-note-description">{t('giftNotes.form.description')}</label>
        <textarea
          id="gift-note-description"
          name="description"
          rows={4}
          value={values.description}
          onChange={(event) => {
            setValue('description', event.target.value);
          }}
          aria-invalid={descriptionError ? true : undefined}
          aria-describedby={descriptionError ? 'gift-note-description-error' : undefined}
        />
        {descriptionError && (
          <p id="gift-note-description-error" role="alert" className="form-error">
            {descriptionError}
          </p>
        )}
      </div>
      <RecipientPicker
        recipients={recipients}
        text={recipientText}
        suggestions={suggestions}
        error={errorText('recipients')}
        onChange={(next, text, error) => {
          setRecipients(next);
          setRecipientText(text);
          setErrors((current) => ({ ...current, recipients: error ?? undefined }));
        }}
      />
      <button type="submit" disabled={busy}>
        {t('giftNotes.form.save')}
      </button>
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
    </form>
  );
}
