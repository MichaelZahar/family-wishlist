import { Navigate, Outlet } from 'react-router';

import { SessionGate } from './SessionGate';

// Защищённый путь без сессии перенаправляет на `/login` (contracts/api.md, «Страницы web»).
export function RequireAuth() {
  return <SessionGate>{(me) => (me ? <Outlet /> : <Navigate to="/login" replace />)}</SessionGate>;
}
