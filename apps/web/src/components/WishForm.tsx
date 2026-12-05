import {
  CURRENCY_CODES,
  wishInputSchema,
  type Wish,
  type WishInput,
} from '@family-wishlist/shared';
import { useMemo, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { FormField } from './FormField';

// Форма создания и изменения желания (contracts/api.md, «Страницы web»; FR-006…FR-012).

const FIELDS = ['title', 'description', 'url', 'price', 'currency'] as const;
type WishField = (typeof FIELDS)[number];
type WishValues = Record<WishField, string>;

type WishFieldErrorKey =
  | FieldErrorKey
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
};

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
  };
}

// Подпись пункта валюты: «<код> — <название>»; без названия — код (R-7).
function useCurrencyOptions(language: string) {
  return useMemo(() => {
    let names: Intl.DisplayNames | undefined;
    try {
      names = new Intl.DisplayNames(language, { type: 'currency' });
    } catch {
      names = undefined;
    }
    return CURRENCY_CODES.map((code) => {
      const name = names?.of(code);
      return { code, label: name && name !== code ? `${code} — ${name}` : code };
    });
  }, [language]);
}

const EMPTY_VALUES: WishValues = { title: '', description: '', url: '', price: '', currency: '' };

// Значения полей изменяемого желания; `null` — пустое поле.
function valuesOf(wish: WishFormInitial): WishValues {
  return {
    title: wish.title,
    description: wish.description ?? '',
    url: wish.url ?? '',
    price: wish.price ?? '',
    currency: wish.currency ?? '',
  };
}

export type WishFormInitial = Pick<Wish, WishField>;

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
    setValues(normalized);
    const parsed = wishInputSchema.safeParse(normalized);
    if (!parsed.success) {
      showErrors(
        collectErrors(
          parsed.error.issues.map((issue) => ({ path: issue.path[0], code: issue.code })),
        ),
      );
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setErrors({});
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      const fieldErrors =
        error instanceof ApiError && error.fields ? collectErrors(error.fields) : {};
      if (Object.keys(fieldErrors).length > 0) showErrors(fieldErrors);
      else setFormError(errorMessageKey(error));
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
        id="wish-title"
        label={t('wishes.form.title')}
        name="title"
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
        id="wish-url"
        label={t('wishes.form.url')}
        name="url"
        type="url"
        inputMode="url"
        value={values.url}
        onChange={(event) => {
          setValue('url', event.target.value);
        }}
        error={errorText('url')}
      />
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
