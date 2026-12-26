import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

import { createQueryClient } from './api/query-client';
import { RequireAuth } from './auth/RequireAuth';
import { useLanguageSync } from './auth/language-sync';
import { RequireGuest } from './auth/RequireGuest';
import { subscribeSessionChanged } from './auth/session-channel';
import { EmailConfirmPage } from './pages/EmailConfirmPage';
import { EventCreatePage } from './pages/EventCreatePage';
import { EventEditPage } from './pages/EventEditPage';
import { EventsPage } from './pages/EventsPage';
import { FamilyCreatePage } from './pages/FamilyCreatePage';
import { FamilyPage } from './pages/FamilyPage';
import { FeedPage } from './pages/FeedPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { GiftNoteCreatePage } from './pages/GiftNoteCreatePage';
import { GiftNoteEditPage } from './pages/GiftNoteEditPage';
import { GiftNotesPage } from './pages/GiftNotesPage';
import { GuestReservationPage } from './pages/GuestReservationPage';
import { GuestWishlistPage } from './pages/GuestWishlistPage';
import { InvitationsPage } from './pages/InvitationsPage';
import { InvitePage } from './pages/InvitePage';
import { Layout } from './pages/Layout';
import { LoginPage } from './pages/LoginPage';
import { MyReservationsPage } from './pages/MyReservationsPage';
import { RegisterPage } from './pages/RegisterPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { PoolPage } from './pages/PoolPage';
import { SettingsPage } from './pages/SettingsPage';
import { SharedArchivePage } from './pages/SharedArchivePage';
import { SharedListPage } from './pages/SharedListPage';
import { SharedWishlistPage } from './pages/SharedWishlistPage';
import { WishCreatePage } from './pages/WishCreatePage';
import { WishEditPage } from './pages/WishEditPage';
import { WishlistAddPage } from './pages/WishlistAddPage';
import { WishlistArchivePage } from './pages/WishlistArchivePage';
import { WishlistCreatePage } from './pages/WishlistCreatePage';
import { WishlistEditPage } from './pages/WishlistEditPage';
import { WishlistPage } from './pages/WishlistPage';
import { WishlistsPage } from './pages/WishlistsPage';
import { WishPage } from './pages/WishPage';
import { OfflineNotice } from './pwa/OfflineNotice';
import { ProfileRoute } from './profiles/ProfileRoute';

// Страницы с сессией: язык интерфейса следует за профилем (FR-028). Гостю язык браузера
// выставляют инициализация i18n и выход в `Layout` (FR-029).
function SessionLayout() {
  useLanguageSync();
  return <Layout />;
}

// Страницы выбранного профиля F2–F5 (specs/007-child-profiles/research.md, R-11): один список,
// смонтированный в корне (свой профиль) и под `/profiles/:profileId` (`ProfileRoute`). Пути
// относительные: страницы не дублируются.
const profileRoutes = (
  <>
    <Route path="wishes" element={<PoolPage />} />
    <Route path="wishes/new" element={<WishCreatePage />} />
    <Route path="wishes/:wishId" element={<WishPage />} />
    <Route path="wishes/:wishId/edit" element={<WishEditPage />} />
    <Route path="wishlists" element={<WishlistsPage />} />
    <Route path="wishlists/new" element={<WishlistCreatePage />} />
    <Route path="wishlists/archive" element={<WishlistArchivePage />} />
    <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
    <Route path="wishlists/:wishlistId/add" element={<WishlistAddPage />} />
    <Route path="wishlists/:wishlistId/edit" element={<WishlistEditPage />} />
    <Route path="events" element={<EventsPage />} />
    <Route path="events/new" element={<EventCreatePage />} />
    <Route path="events/:eventId/edit" element={<EventEditPage />} />
  </>
);

// Маршруты — contracts/api.md, «Страницы web».
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<RequireGuest />}>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route element={<SessionLayout />}>
          <Route path="/" element={<FamilyPage />} />
          <Route path="/families/new" element={<FamilyCreatePage />} />
          <Route path="/invitations" element={<InvitationsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/shared" element={<SharedListPage />} />
          <Route path="/shared/archive" element={<SharedArchivePage />} />
          <Route path="/shared/:wishlistId" element={<SharedWishlistPage />} />
          <Route path="/feed" element={<FeedPage />} />
          {/* F6 (R-12): дарящий — всегда вошедший взрослый, поэтому вне `/profiles`. */}
          <Route path="/reservations" element={<MyReservationsPage />} />
          {/* F16: идеи — всегда вошедшего взрослого, поэтому вне `/profiles`. */}
          <Route path="/gift-notes" element={<GiftNotesPage />} />
          <Route path="/gift-notes/new" element={<GiftNoteCreatePage />} />
          <Route path="/gift-notes/:noteId/edit" element={<GiftNoteEditPage />} />
          {profileRoutes}
          {/* F8 (R-11): те же страницы детского профиля под управлением вошедшего. */}
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route index element={<Navigate to="wishes" replace />} />
            {profileRoutes}
          </Route>
        </Route>
      </Route>
      {/* Гостевой просмотр (R-6, R-17): без входа, без `SessionLayout`; `/S` — не гостевая (S-6). */}
      <Route path="/s" caseSensitive element={<GuestWishlistPage />} />
      {/* F6 (R-12, S-5): личная ссылка гостевой брони — те же правила. */}
      <Route path="/s/reservation" caseSensitive element={<GuestReservationPage />} />
      <Route path="/invite" element={<InvitePage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      {/* F10 (R-12): подтверждение писем — и без входа. */}
      <Route path="/email-confirm" element={<EmailConfirmPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

// F6 (specs/010-reservations/research.md, R-13; FR-012, S-1): сессию сменила соседняя вкладка —
// новый `QueryClient` и новое дерево. Поздние ответы и записи прежних запросов и мутаций попадают
// в отброшенный экземпляр. Страница из истории браузера (`persisted`) могла пропустить сигнал.
export function App() {
  const [session, setSession] = useState(() => ({ id: 0, queryClient: createQueryClient() }));

  useEffect(() => {
    const replaceSession = () => {
      setSession(({ id }) => ({ id: id + 1, queryClient: createQueryClient() }));
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) replaceSession();
    };
    const unsubscribe = subscribeSessionChanged(replaceSession);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      unsubscribe();
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  return (
    <QueryClientProvider key={session.id} client={session.queryClient}>
      <OfflineNotice />
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
