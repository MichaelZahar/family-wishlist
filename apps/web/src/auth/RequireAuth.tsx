import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, Outlet } from 'react-router';

import { removePreviousSessionCache } from './session-cache';
import { FamilyFromLink } from './FamilyFromLink';
import { SessionGate } from './SessionGate';

// Страницы одного пользователя (F6: specs/010-reservations/research.md, R-13; S-1, A-1). Ленивый
// `useState` удаляет кэш прежнего пользователя до рендера страниц, в том числе при первом
// монтировании: `me` мог смениться, пока `RequireAuth` не было на экране. `useEffect` не подходит:
// дочерние страницы успели бы показать прежние данные.
function UserPages() {
  const queryClient = useQueryClient();
  useState(() => {
    removePreviousSessionCache(queryClient);
  });
  return <Outlet />;
}

// Защищённый путь без сессии перенаправляет на `/login` (contracts/api.md, «Страницы web»).
// `key`: другой пользователь или другая семья (F12) — новое поддерево. Удаление из кэша
// наблюдателей не уведомляет, смонтированная страница показывала бы прежние данные (R-13).
export function RequireAuth() {
  return (
    <SessionGate>
      {(me) =>
        me ? (
          <FamilyFromLink me={me}>
            <UserPages key={`${me.user.id}/${me.family.id}`} />
          </FamilyFromLink>
        ) : (
          <Navigate to="/login" replace />
        )
      }
    </SessionGate>
  );
}
