# Specification Quality Checklist: F6 · Бронирование

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-24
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
- Проверка — 2 итерации. Итерация 1: не пройден пункт «Requirements are testable and unambiguous» — FR-023 не говорил, нужно ли подтверждение «Показать занятые»; термин «Желание видно» для управляющего расходился с R-RES-07. Итерация 2, после правки: пройдены все 16 пунктов.
- Маркеров [NEEDS CLARIFICATION] нет: у неоднозначностей брифа есть умолчания — `spec.md`, «Допущения спеки»; ⚠️ владелец их ещё не видел.
- Покрытие AC брифа (US — User Story, цифра после точки — сценарий):

| AC    | Где                               | AC    | Где                        |
| ----- | --------------------------------- | ----- | -------------------------- |
| AC-1  | US1.1, US4.1                      | AC-12 | US5.4, US5.5, US5.6        |
| AC-2  | US1.2                             | AC-13 | US7.1, US7.2               |
| AC-3  | US5.1                             | AC-14 | US7.3                      |
| AC-4  | US2.4, US5.2                      | AC-15 | US5.7                      |
| AC-5  | US2.1, US2.2                      | AC-16 | US2.5                      |
| AC-6  | US2.3, US4.2, US4.3               | AC-17 | US2.6, US4.8               |
| AC-7  | US4.4, US4.5                      | AC-18 | US2.7                      |
| AC-8  | US4.6, US4.7                      | AC-19 | US3.10                     |
| AC-9  | US3.1, US3.2                      | AC-20 | US1.7, US3.11              |
| AC-10 | US3.3, US3.5, US3.6               | AC-21 | US6.5, US6.6, US6.7, US6.8 |
| AC-11 | US2.2, US6.1, US6.2, US6.3, US6.4 | —     | —                          |

- Слова «API», «токен», «IP» сохранены из брифа и `docs/nfr.md`: они задают канал проверки и требование безопасности, а не реализацию. Имена сущностей — ссылки на `docs/domain-model.md`.
- SC-006, SC-012, SC-014 берут пороги из `docs/nfr.md` (N-SEC-07, N-PERF-01, N-UX-02); SC-001 — ориентир для e2e, как в F5 и F15.
- ⚠️ FR-015 в части ленты проверяется, когда смержены F6 и F14.
