import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

import { createQueryClient } from './api/query-client';
import { RequireAuth } from './auth/RequireAuth';
import { useLanguageSync } from './auth/language-sync';
import { RequireGuest } from './auth/RequireGuest';
import { EventCreatePage } from './pages/EventCreatePage';
import { EventEditPage } from './pages/EventEditPage';
import { EventsPage } from './pages/EventsPage';
import { FamilyPage } from './pages/FamilyPage';
import { FeedPage } from './pages/FeedPage';
import { GuestWishlistPage } from './pages/GuestWishlistPage';
import { InvitationsPage } from './pages/InvitationsPage';
import { InvitePage } from './pages/InvitePage';
import { Layout } from './pages/Layout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { PoolPage } from './pages/PoolPage';
import { SettingsPage } from './pages/SettingsPage';
import { SharedListPage } from './pages/SharedListPage';
import { SharedWishlistPage } from './pages/SharedWishlistPage';
import { WishCreatePage } from './pages/WishCreatePage';
import { WishEditPage } from './pages/WishEditPage';
import { WishlistAddPage } from './pages/WishlistAddPage';
import { WishlistCreatePage } from './pages/WishlistCreatePage';
import { WishlistEditPage } from './pages/WishlistEditPage';
import { WishlistPage } from './pages/WishlistPage';
import { WishlistsPage } from './pages/WishlistsPage';
import { WishPage } from './pages/WishPage';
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
      </Route>
      <Route element={<RequireAuth />}>
        <Route element={<SessionLayout />}>
          <Route path="/" element={<FamilyPage />} />
          <Route path="/invitations" element={<InvitationsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/shared" element={<SharedListPage />} />
          <Route path="/shared/:wishlistId" element={<SharedWishlistPage />} />
          <Route path="/feed" element={<FeedPage />} />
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
      <Route path="/invite" element={<InvitePage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  const [queryClient] = useState(createQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
