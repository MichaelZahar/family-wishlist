# Specification Quality Checklist: F5 · Доступ к вишлисту

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- Items marked incomplete require spec updates before `/speckit-clarify` or `/speckit-plan`
- Проверка — 2 итерации. Итерация 1: FR-047 (`ru` и `en`) вынесен из группы «Права и изоляция» в конец, нумерация FR сплошная; ссылка на правило санитизации F3 исправлена на `specs/004-link-parsing/research.md`, R-15. Итерация 2: замечаний нет; маркеров [NEEDS CLARIFICATION] нет.
- AC-1…AC-19 брифа покрыты: AC-1 — User Story 1; AC-2, AC-3, AC-8, AC-9, AC-16, AC-17 — User Story 2; AC-5, AC-8, AC-14, AC-15, AC-16, AC-19 — User Story 3; AC-4, AC-6, AC-7 — User Story 4; AC-10…AC-12 — User Story 5; AC-18 — User Story 6; AC-13 — User Story 7.
- Технические правила брифа сохранены там, где они — наблюдаемое поведение безопасности, проверяемое тестом: заголовки ответа (FR-028), токен после `#` и вне пути (FR-018), `429` (FR-029), коды символов Unicode (FR-043, FR-044). Таблицы, хеш SHA-256 и префикс `/api/public/*` — в брифе и ADR-005; спека говорит «хеш токена», «гостевой просмотр».
- `404` — ответ «не найдено» (FR-038, FR-039); физическое удаление — «без возможности восстановления», «система не хранит» (FR-033, сценарий 3 User Story 5); `position` — порядок вишлиста.
- Слово «API» в сценариях User Story 2 и 3 сохранено из брифа: оно задаёт канал проверки, а не реализацию.
- Допущения без решения в брифе, принятые по умолчанию (Assumptions): подтверждение отзыва ссылки и «Новой ссылки», отзыв доступа пользователя без подтверждения; цель подсказки «открыть в приложении» — страница «Открытые мне»; новое время открытия после повторного открытия; правило FR-043 при регистрации и вступлении по приглашению — по формулировке брифа «создаёт или изменяет … отображаемое имя»; название семьи вне FR-043.
- ⚠️ FR-035, FR-040 и SC-008 в F5 проверяются частично: броней до F6 нет (Assumptions).
- ⚠️ FR-034 и AC-12 зависят от F7; до мержа F7 — проверка удалением профиля на уровне данных.
- SC-012 и SC-014 берут пороги из `docs/nfr.md` (N-PERF-01, N-UX-02); SC-001 и SC-002 — ориентиры для e2e, как в F2 и F4. SC-013 включает геометрию строки по N-UX-01 (P-18).
- Спека ссылается на ID требований (`R-…`, `N-…`, `D-…`, `AC-n`, `Q-NN`, `ADR-…`) по принципу II конституции.
