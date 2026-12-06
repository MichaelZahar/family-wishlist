# Specification Quality Checklist: F4 · Вишлисты

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-05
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
- Проверка — 3 итерации. Итерация 1: из Assumptions убрано недоказанное допущение о регионе семьи. Итерация 2: остался 1 маркер [NEEDS CLARIFICATION] — FR-029, объём списка событий. Итерация 3: маркер закрыт решением ✅ Q-43 (≤ 50 событий на профиль, без страниц; D-17); добавлены сценарий 9 User Story 5, граничный случай и SC-005; маркеров нет.
- AC-1…AC-17 брифа покрыты: AC-1, AC-2, AC-15, AC-16 — User Story 1; AC-12…AC-14 — User Story 2; AC-3, AC-4, AC-7 — User Story 3; AC-5, AC-6, AC-15 — User Story 4; AC-5, AC-8, AC-10, AC-11, AC-17 — User Story 5; AC-9 — User Story 6.
- Технические решения брифа описаны как наблюдаемое поведение: `404` — ответ «не найдено» (FR-026, FR-040…FR-042); физическое удаление — «без возможности восстановления», «система не хранит удалённый вишлист» (FR-024); `position` — порядок добавления (FR-013); `event_id` пуст — вишлист без события (FR-037); типы `birthday`, `anniversary`, `custom` — «день рождения», «годовщина», «другое» (FR-031).
- Слово «API» в сценариях User Story 2 сохранено из брифа: оно задаёт канал проверки, а не реализацию.
- Часовой пояс «сегодня» (✅ Q-33, D-16) принят в Assumptions без маркера: дата принимается, если хотя бы в одном часовом поясе она ещё не прошла; точное правило — на шаге plan.
- Допущения без решения в брифе, принятые по умолчанию: привязка к прошедшему разовому событию разрешена; признак «ежегодное» выбирает пользователь; удаление события — с подтверждением; ежегодная дата показывается днём и месяцем (FR-038).
- SC-009 и SC-011 берут пороги из `docs/nfr.md` (N-PERF-01, N-UX-02); SC-001 и SC-002 — ориентиры для e2e, как в F2.
- ⚠️ FR-027, FR-044 и SC-008 в F4 проверяются частично: броней до F6 нет (Assumptions).
- Спека ссылается на ID требований (`R-…`, `N-…`, `D-…`, `AC-n`, `Q-NN`) по принципу II конституции.
- `/speckit-clarify`, сессия 2026-12-05: 3 вопроса закрыты (✅ Q-44…Q-46) — FR-032 уточнено, добавлены FR-047…FR-049, сценарии 11–12 User Story 5 и 2 граничных случая; допущения о «сегодня», привязке к прошедшему событию и признаке «ежегодное» в Assumptions заменены решениями. Состояние пунктов не изменилось.
