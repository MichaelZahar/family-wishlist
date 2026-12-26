import type { Me } from '@family-wishlist/shared';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { ApiError } from '../api/client';
import { useOpenFamily } from '../api/families';

const PARAM = 'family';

// F12 (specs/015-multiple-families/plan.md, R-9): ссылка письма называет семью. Страница ждёт, пока
// семья откроется: иначе её запросы ушли бы в прежнюю. Чужая или прежняя семья — открыта текущая.
// Прочий отказ семью не подменяет: страница другой семьи показала бы «не найдено».
export function FamilyFromLink({ me, children }: { me: Me; children: ReactNode }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { mutate, isError } = useOpenFamily();
  const requested = useRef(false);

  const familyId = params.get(PARAM);
  const current = me.family.id;

  useEffect(() => {
    if (familyId === null) {
      requested.current = false;
      return;
    }
    if (requested.current) return;
    requested.current = true;

    const strip = () => {
      setParams(
        (previous) => {
          previous.delete(PARAM);
          return previous;
        },
        { replace: true },
      );
    };
    if (familyId === current) strip();
    else {
      mutate(
        { familyId },
        {
          onSuccess: strip,
          onError: (error) => {
            if (error instanceof ApiError && error.code === 'NOT_FOUND') strip();
          },
        },
      );
    }
  }, [familyId, current, mutate, setParams]);

  if (familyId !== null && familyId !== current) {
    return isError ? (
      <p role="alert" className="session-state">
        {t('errors.generic')}
      </p>
    ) : (
      <p role="status" className="session-state">
        {t('app.loading')}
      </p>
    );
  }
  return children;
}
