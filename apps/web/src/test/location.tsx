import { useLocation } from 'react-router';

// F8 · адрес страницы в тестах приложения целиком; текущий путь читает `currentPath`
// (`test/profiles.ts`).

// Текущий адрес `MemoryRouter`: рендерится рядом с `<AppRoutes />` внутри того же роутера.
// Скрыт: не попадает в запросы по ролям и тексту.
export function LocationProbe() {
  const location = useLocation();
  return (
    <span hidden data-testid="location">
      {location.pathname}
    </span>
  );
}
