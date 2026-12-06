import {
  EVENT_DATE_MAX,
  EVENT_DATE_MIN,
  EVENT_TYPES,
  defaultYearly,
  type EventType,
} from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';

import { eventFieldId, type EventFieldErrors, type EventValues } from './event-values';
import { FormField } from './FormField';

// Поля события: тип, название, дата, «ежегодное» (specs/003-wishlists/contracts/api.md,
// «Страницы web»: `EventForm`, поля `EventFields`; FR-031, FR-049). Используются в форме события и
// в «Новом событии» формы вишлиста. Смена типа меняет «ежегодное», пока его не меняли вручную.

interface EventFieldsProps {
  idPrefix: string;
  values: EventValues;
  errors: EventFieldErrors;
  onChange: (values: EventValues) => void;
}

export function EventFields({ idPrefix, values, errors, onChange }: EventFieldsProps) {
  const { t } = useTranslation();
  const typeId = eventFieldId(idPrefix, 'type');
  const yearlyId = eventFieldId(idPrefix, 'yearly');
  const typeError = errors.type ? t(errors.type) : undefined;
  const yearlyError = errors.yearly ? t(errors.yearly) : undefined;

  function changeType(type: EventType) {
    onChange({
      ...values,
      type,
      yearly: values.yearlyTouched ? values.yearly : defaultYearly(type),
    });
  }

  return (
    <>
      <div className="form-field">
        <label htmlFor={typeId}>{t('events.form.type')}</label>
        <select
          id={typeId}
          name={typeId}
          value={values.type}
          onChange={(event) => {
            const type = EVENT_TYPES.find((item) => item === event.target.value);
            if (type) changeType(type);
          }}
          aria-invalid={typeError ? true : undefined}
          aria-describedby={typeError ? `${typeId}-error` : undefined}
        >
          {EVENT_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`events.types.${type}`)}
            </option>
          ))}
        </select>
        {typeError && (
          <p id={`${typeId}-error`} role="alert" className="form-error">
            {typeError}
          </p>
        )}
      </div>
      <FormField
        id={eventFieldId(idPrefix, 'title')}
        name={eventFieldId(idPrefix, 'title')}
        label={t('events.form.title')}
        type="text"
        value={values.title}
        onChange={(event) => {
          onChange({ ...values, title: event.target.value });
        }}
        error={errors.title ? t(errors.title) : undefined}
      />
      <FormField
        id={eventFieldId(idPrefix, 'date')}
        name={eventFieldId(idPrefix, 'date')}
        label={t('events.form.date')}
        type="date"
        min={EVENT_DATE_MIN}
        max={EVENT_DATE_MAX}
        value={values.date}
        onChange={(event) => {
          onChange({ ...values, date: event.target.value });
        }}
        error={errors.date ? t(errors.date) : undefined}
      />
      <div className="form-field">
        <div className="choice">
          <input
            id={yearlyId}
            name={yearlyId}
            type="checkbox"
            checked={values.yearly}
            onChange={(event) => {
              onChange({ ...values, yearly: event.target.checked, yearlyTouched: true });
            }}
            aria-invalid={yearlyError ? true : undefined}
            aria-describedby={yearlyError ? `${yearlyId}-error` : undefined}
          />
          <label htmlFor={yearlyId}>{t('events.form.yearly')}</label>
        </div>
        {yearlyError && (
          <p id={`${yearlyId}-error`} role="alert" className="form-error">
            {yearlyError}
          </p>
        )}
      </div>
    </>
  );
}
