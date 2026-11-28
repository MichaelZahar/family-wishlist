import { Navigate, Outlet } from 'react-router';

import { SessionGate } from './SessionGate';

// Страницы «без сессии»: с сессией `/login` и `/register` ведут на `/`.
export function RequireGuest() {
  return <SessionGate>{(me) => (me ? <Navigate to="/" replace /> : <Outlet />)}</SessionGate>;
}
