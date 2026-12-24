# Specification Quality Checklist: F15 · Напоминания

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-22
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
- Проверка — 2 итерации. Итерация 1: не пройдены 3 пункта из-за маркера [NEEDS CLARIFICATION] в FR-014. Итерация 2, после ответов пользователя 2026-12-22 (Clarifications): маркеров нет, FR-012, FR-014 и FR-019 однозначны, пройдены все 16 пунктов.
- Порядок напоминаний и вишлистов (второй пункт clarify брифа) принят допущением: ближайшее наступление первым, вишлисты — как в «Открытых мне» (✅ Q-58).
- Покрытие AC брифа (US — User Story, цифра после точки — сценарий):

| AC   | Где                        | AC    | Где                    |
| ---- | -------------------------- | ----- | ---------------------- |
| AC-1 | US1.1, US1.2               | AC-10 | US6.1                  |
| AC-2 | US1.3, US1.4               | AC-11 | US3.1                  |
| AC-3 | US1.5                      | AC-12 | US3.2, US3.3           |
| AC-4 | US2.1                      | AC-13 | US2.7 (после merge F8) |
| AC-5 | US2.2, US2.3               | AC-14 | US2.4                  |
| AC-6 | US4.3                      | AC-15 | US2.6 (с бронью — F6)  |
| AC-7 | US4.1                      | AC-16 | US1.7                  |
| AC-8 | US4.4                      | AC-17 | US3.4                  |
| AC-9 | US5.1, US5.2, US5.3, US5.5 | AC-18 | US3.5                  |

- Слово «API» в сценариях User Story 2 сохранено из брифа: оно задаёт канал проверки, а не реализацию. Имена сущностей (WishlistShare, Reminder) — ссылки на `docs/domain-model.md`.
- ⚠️ FR-030 проверяется частично до F6, FR-031 и часть FR-026 — только после merge F8.
- SC-008 и SC-010 берут пороги из `docs/nfr.md` (N-PERF-01, N-UX-02); SC-001 — ориентир для e2e, как в F5.
