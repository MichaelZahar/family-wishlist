import {
  CURRENCY_CODES,
  WISH_STORE_MAX_LENGTH,
  wishInputSchema,
  wishUrlSchema,
  type ParseStatus,
  type Wish,
  type WishInput,
} from '@family-wishlist/shared';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError, isAbortError } from '../api/client';
import { parseLink } from '../api/link-parse';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { FormField } from './FormField';
import { WishImage } from './WishImage';

// Форма создания и изменения желания (contracts/api.md, «Страницы web»; FR-006…FR-012).
// F3: разбор ссылки W-6 при фиксации ссылки (specs/004-link-parsing/research.md, R-21, R-22).

// Порядок — порядок полей в форме: фокус на первое поле с ошибкой (FR-047, R-27).
const FIELDS = ['url', 'title', 'description', 'price', 'currency', 'store'] as const;
type WishField = (typeof FIELDS)[number];
type WishValues = Record<WishField, string>;

type WishFieldErrorKey =
  | FieldErrorKey
  | 'errors.generic'
  | 'wishes.form.errors.titleRequired'
  | 'wishes.form.errors.urlInvalid'
  | 'wishes.form.errors.priceInvalid'
  | 'wishes.form.errors.priceTooBig'
  | 'wishes.form.errors.priceRequired'
  | 'wishes.form.errors.currencyRequired'
  | 'wishes.form.errors.currencyInvalid';
type FieldErrors = Partial<Record<WishField, WishFieldErrorKey>>;

// Таблица «Ошибки полей формы»; прочее — `fieldErrorKey` F1.
const KEY_BY_FIELD_ERROR: Partial<Record<`${WishField}:${string}`, WishFieldErrorKey>> = {
  'title:too_small': 'wishes.form.errors.titleRequired',
  'url:invalid_format': 'wishes.form.errors.urlInvalid',
  'price:invalid_format': 'wishes.form.errors.priceInvalid',
  'price:too_big': 'wishes.form.errors.priceTooBig',
  'price:custom': 'wishes.form.errors.priceRequired',
  'currency:custom': 'wishes.form.errors.currencyRequired',
  'currency:invalid_value': 'wishes.form.errors.currencyInvalid',
  'store:custom': 'errors.generic',
};

// Поля, которые пользователь не вводит: ошибка по ним — ошибка формы (contracts/api.md,
// «Ошибки полей формы»).
const FORM_LEVEL_PATHS: readonly unknown[] = ['imageUrl', 'parseStatus'];

function hasFormLevelError(issues: readonly { path: unknown }[]): boolean {
  return issues.some(({ path }) => FORM_LEVEL_PATHS.includes(path));
}

function isWishField(value: unknown): value is WishField {
  return FIELDS.some((field) => field === value);
}

function wishFieldErrorKey(field: WishField, code: string): WishFieldErrorKey {
  return KEY_BY_FIELD_ERROR[`${field}:${code}`] ?? fieldErrorKey(code);
}

// Первая ошибка каждого поля.
function collectErrors(issues: readonly { path: unknown; code: string }[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const { path, code } of issues) {
    if (isWishField(path) && !errors[path]) errors[path] = wishFieldErrorKey(path, code);
  }
  return errors;
}

// Пробелы по краям обрезаются во всех полях; в цене удаляются все пробелы, запятая → точка.
function normalize(values: WishValues): WishValues {
  return {
    title: values.title.trim(),
    description: values.description.trim(),
    url: values.url.trim(),
    price: values.price.replace(/\s/g, '').replace(',', '.'),
    currency: values.currency.trim(),
    store: values.store.trim(),
  };
}

// Ссылка без схемы (FR-046, R-26): обрезка пробелов, затем `https://` + значение,
// `//…` → `https:` + значение. Не дополняются: значение со схемой; значение с ведущим `/` или `\`,
// кроме `//` и третьего символа не `/` и не `\` (WHATWG URL пропускает лишние `/` и `\` перед
// хостом); значение с `@` до начала пути (имя пользователя на чужом хосте). Страховка: дополненное
// значение, которое `new URL` не разбирает или разбирает с именем пользователя или паролем, не
// дополняется. Остальное проверяет `wishUrlSchema`.
const SCHEME = /^[a-z][a-z0-9+-]*:/i;
const SLASH = /^[/\\]/;
const PROTOCOL_RELATIVE = /^\/\/[^/\\]/;

function completeUrl(value: string): string {
  const url = value.trim();
  if (url === '' || SCHEME.test(url)) return url;
  const relative = PROTOCOL_RELATIVE.test(url);
  if (!relative && SLASH.test(url)) return url;
  const authority = (relative ? url.slice(2) : url).split(/[/?#]/, 1)[0] ?? '';
  if (authority.includes('@')) return url;
  const completed = relative ? `https:${url}` : `https://${url}`;
  let parsed: URL;
  try {
    parsed = new URL(completed);
  } catch {
    return url;
  }
  if (parsed.username !== '' || parsed.password !== '') return url;
  return completed;
}

// Первые пункты списка валют; остальные — `CURRENCY_CODES` по порядку, без повторов (FR-048).
const FIRST_CURRENCIES = ['EUR', 'USD'] as const;
const CURRENCY_ORDER: readonly string[] = [
  ...FIRST_CURRENCIES,
  ...CURRENCY_CODES.filter((code) => !(FIRST_CURRENCIES as readonly string[]).includes(code)),
];

// Подпись пункта валюты: «<код> — <название>»; без названия — код (R-7).
function useCurrencyOptions(language: string) {
  return useMemo(() => {
    let names: Intl.DisplayNames | undefined;
    try {
      names = new Intl.DisplayNames(language, { type: 'currency' });
    } catch {
      names = undefined;
    }
    return CURRENCY_ORDER.map((code) => {
      const name = names?.of(code);
      return { code, label: name && name !== code ? `${code} — ${name}` : code };
    });
  }, [language]);
}

const EMPTY_VALUES: WishValues = {
  title: '',
  description: '',
  url: '',
  price: '',
  currency: '',
  store: '',
};

// Значения полей изменяемого желания; `null` — пустое поле.
function valuesOf(wish: WishFormInitial): WishValues {
  return {
    title: wish.title,
    description: wish.description ?? '',
    url: wish.url ?? '',
    price: wish.price ?? '',
    currency: wish.currency ?? '',
    store: wish.store ?? '',
  };
}

export type WishFormInitial = Pick<Wish, WishField | 'imageUrl' | 'parseStatus'>;

// Состояние разбора в форме: индикатор и сообщение о сбое (R-21).
type ParseState = 'idle' | 'parsing' | 'failed';

// Ссылка, для которой запускается W-6: не пуста и проходит `wishUrlSchema` (R-21).
function isParsableUrl(url: string): boolean {
  return url !== '' && wishUrlSchema.safeParse(url).success;
}

interface WishFormProps {
  // Желание для изменения (W-4); без него форма пуста (W-2).
  initial?: WishFormInitial;
  onSubmit: (input: WishInput) => Promise<unknown>;
}

export function WishForm({ initial, onSubmit }: WishFormProps) {
  const { t, i18n } = useTranslation();
  const currencyOptions = useCurrencyOptions(i18n.language);

  const [values, setValues] = useState<WishValues>(() =>
    initial ? valuesOf(initial) : EMPTY_VALUES,
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  // R-22, R-27: после «Убрать картинку» фокус — на поле «Название», следующее после миниатюры (FR-011, WCAG 2.4.3).
  const titleRef = useRef<HTMLInputElement>(null);

  // F3, R-21: картинка, магазин (`values.store`) и `parseStatus` относятся к ссылке `sourceUrl`.
  const [imageUrl, setImageUrl] = useState<string | null>(initial?.imageUrl ?? null);
  const [parseStatus, setParseStatus] = useState<ParseStatus>(initial?.parseStatus ?? 'not_parsed');
  const [parseState, setParseState] = useState<ParseState>('idle');
  const sourceUrl = useRef(initial?.url ?? '');
  // Номер запуска: применяется только ответ последнего запуска.
  const parseRun = useRef(0);
  const parseController = useRef<AbortController | null>(null);
  // Вставка в поле ссылки: фиксация — при следующем изменении значения.
  const pasted = useRef(false);

  // Уход со страницы — разбор отменяется, ответ отбрасывается (FR-006).
  useEffect(() => {
    const run = parseRun;
    const controller = parseController;
    return () => {
      run.current += 1;
      controller.current?.abort();
      controller.current = null;
    };
  }, []);

  function cancelParse() {
    parseRun.current += 1;
    parseController.current?.abort();
    parseController.current = null;
  }

  function startParse(url: string) {
    const run = parseRun.current;
    const controller = new AbortController();
    parseController.current = controller;
    setParseState('parsing');

    parseLink(url, controller.signal).then(
      (result) => {
        if (run !== parseRun.current) return;
        parseController.current = null;
        setParseStatus(result.status);
        if (result.status === 'failed') {
          setParseState('failed');
          return;
        }
        setParseState('idle');
        setImageUrl(result.imageUrl);
        // Введённое пользователем не меняется; цена и валюта — только парой (FR-003, FR-014).
        setValues((current) => {
          const priceEmpty = current.price.trim() === '' && current.currency === '';
          return {
            ...current,
            title:
              current.title.trim() === '' && result.title !== null ? result.title : current.title,
            price: priceEmpty && result.price !== null ? result.price : current.price,
            currency: priceEmpty && result.currency !== null ? result.currency : current.currency,
            store: result.store,
          };
        });
      },
      (error: unknown) => {
        if (run !== parseRun.current || isAbortError(error)) return;
        parseController.current = null;
        // `429`, `401`, сетевой сбой, ответ вне контракта: разбора не было (R-5, FR-040).
        setParseState('failed');
      },
    );
  }

  // Фиксация ссылки (R-21). Возвращает `true`, если ссылка сменилась.
  function commitUrl(value: string, submitting: boolean): boolean {
    const url = completeUrl(value);
    // Итоговое значение — в поле при каждой фиксации: обрезанное или дополненное (R-26).
    if (url !== value) setValue('url', url);
    if (url === sourceUrl.current) return false;
    sourceUrl.current = url;
    cancelParse();
    setImageUrl(null);
    setParseStatus('not_parsed');
    setParseState('idle');
    setValues((current) => ({ ...current, store: '' }));
    if (!submitting && isParsableUrl(url)) startParse(url);
    return true;
  }

  function setValue(field: WishField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  // Ошибки под полями; фокус — на первое поле с ошибкой (N-UX-02).
  function showErrors(next: FieldErrors) {
    setErrors(next);
    const first = FIELDS.find((field) => next[field]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    }
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);

    const normalized = normalize(values);
    // Отправка через Enter без ухода из поля: дополнение до проверки (FR-046).
    normalized.url = completeUrl(normalized.url);
    // Ссылка сменилась без фиксации — картинка и магазин прежней ссылки не уходят (FR-014, FR-015).
    const changed = commitUrl(normalized.url, true);
    if (changed) normalized.store = '';
    setValues(normalized);
    const parsed = wishInputSchema.safeParse({
      ...normalized,
      imageUrl: changed ? null : imageUrl,
      parseStatus: changed ? 'not_parsed' : parseStatus,
    });
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path[0],
        code: issue.code,
      }));
      showErrors(collectErrors(issues));
      if (hasFormLevelError(issues)) setFormError('errors.generic');
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setErrors({});
    try {
      await onSubmit(parsed.data);
      // Желание сохранено: ответ разбора отбрасывается (FR-006). Неудачная отправка разбор
      // не отменяет (решение M1).
      cancelParse();
      setParseState('idle');
    } catch (error) {
      const fields = error instanceof ApiError && error.fields ? error.fields : [];
      const fieldErrors = collectErrors(fields);
      if (Object.keys(fieldErrors).length > 0) showErrors(fieldErrors);
      if (hasFormLevelError(fields)) setFormError('errors.generic');
      else if (Object.keys(fieldErrors).length === 0) setFormError(errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function errorText(field: WishField): string | undefined {
    const key = errors[field];
    return key ? t(key) : undefined;
  }

  const descriptionError = errorText('description');
  const currencyError = errorText('currency');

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
        id="wish-url"
        label={t('wishes.form.url')}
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
          const { value } = event.target;
          setValue('url', value);
          if (pasted.current) {
            pasted.current = false;
            commitUrl(value, false);
          }
        }}
        onBlur={(event) => {
          commitUrl(event.target.value, false);
        }}
        error={errorText('url')}
      />
      <p className="parse-status" role="status" aria-live="polite">
        {parseState === 'parsing' && t('wishes.form.parsing')}
        {parseState === 'failed' && t('wishes.form.parseFailed')}
      </p>
      {imageUrl !== null && (
        <figure className="wish-form-image">
          <figcaption>{t('wishes.form.image')}</figcaption>
          <WishImage
            src={imageUrl}
            width={64}
            height={64}
            loading="eager"
            className="wish-image-thumbnail"
          />
          {/* FR-011: очищает только картинку; `parseStatus`, магазин и ссылка не меняются. */}
          <button
            type="button"
            className="wish-form-image-remove"
            onClick={() => {
              // Кнопка исчезает вместе с картинкой: фокус переходит на следующее поле «Название», а не на body.
              titleRef.current?.focus();
              setImageUrl(null);
            }}
          >
            {t('wishes.form.removeImage')}
          </button>
        </figure>
      )}
      <FormField
        id="wish-title"
        label={t('wishes.form.title')}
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
        <label htmlFor="wish-description">{t('wishes.form.description')}</label>
        <textarea
          id="wish-description"
          name="description"
          rows={4}
          value={values.description}
          onChange={(event) => {
            setValue('description', event.target.value);
          }}
          aria-invalid={descriptionError ? true : undefined}
          aria-describedby={descriptionError ? 'wish-description-error' : undefined}
        />
        {descriptionError && (
          <p id="wish-description-error" role="alert" className="form-error">
            {descriptionError}
          </p>
        )}
      </div>
      <FormField
        id="wish-price"
        label={t('wishes.form.price')}
        name="price"
        type="text"
        inputMode="decimal"
        value={values.price}
        onChange={(event) => {
          setValue('price', event.target.value);
        }}
        error={errorText('price')}
      />
      <div className="form-field">
        <label htmlFor="wish-currency">{t('wishes.form.currency')}</label>
        <select
          id="wish-currency"
          name="currency"
          value={values.currency}
          onChange={(event) => {
            setValue('currency', event.target.value);
          }}
          aria-invalid={currencyError ? true : undefined}
          aria-describedby={currencyError ? 'wish-currency-error' : undefined}
        >
          <option value="">{t('wishes.form.currencyNone')}</option>
          {currencyOptions.map(({ code, label }) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
        {currencyError && (
          <p id="wish-currency-error" role="alert" className="form-error">
            {currencyError}
          </p>
        )}
      </div>
      <FormField
        id="wish-store"
        label={t('wishes.form.store')}
        name="store"
        type="text"
        maxLength={WISH_STORE_MAX_LENGTH}
        disabled={values.url.trim() === ''}
        value={values.store}
        onChange={(event) => {
          setValue('store', event.target.value);
        }}
        error={errorText('store')}
      />
      <button type="submit" disabled={busy}>
        {t('wishes.form.save')}
      </button>
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
    </form>
  );
}
