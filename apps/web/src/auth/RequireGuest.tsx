import { Navigate, Outlet, useLocation } from 'react-router';

import { afterLogin } from './after-login';
import { SessionGate } from './SessionGate';

// Страницы «без сессии»: с сессией `/login` и `/register` ведут на `/` или к приглашению, со
// страницы которого открыт вход (F12).
export function RequireGuest() {
  const location = useLocation();

  return (
    <SessionGate>
      {(me) => (me ? <Navigate to={afterLogin(location.state)} replace /> : <Outlet />)}
    </SessionGate>
  );
}
