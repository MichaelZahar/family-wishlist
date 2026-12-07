# Specification Quality Checklist: F3 · Разбор ссылок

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
- Проверка — 2 итерации. Итерация 1: FR-001 «или завершает её ввод» не проверялось тестом; FR-001 сведено к вставке ссылки, событие запуска для ручного ввода отнесено к plan (Assumptions).
- Маркер [NEEDS CLARIFICATION] FR-013 закрыт ответом пользователя 2026-12-05: действует ✅ Q-35 (Clarifications спеки). Изменены FR-013, User Story 1, сценарий 2, User Story 4, сценарий 1, и AC-2, AC-13 брифа. Повторная проверка всех пунктов — пройдена.
- AC-1…AC-16 брифа покрыты: AC-1, AC-2, AC-3, AC-4, AC-12, AC-16 — User Story 1; AC-5, AC-6, AC-7, AC-8, AC-10 — User Story 2; AC-9, AC-15 — User Story 3; AC-13, AC-14 — User Story 4; AC-11 — User Story 5.
- Решения ✅ Q-31…Q-38 брифа приняты без пересмотра: Q-31 — FR-003; Q-32 — FR-002; Q-33 — FR-009; Q-34 — FR-011, FR-012; Q-35 — FR-013; Q-36 — FR-016, FR-017; Q-37 — FR-005, FR-006; Q-38 — FR-014, FR-015.
- Ограничения SSRF брифа описаны как наблюдаемые требования: запрещённые схемы, порты и адреса, лимиты, одинаковый ответ на сбой (FR-027…FR-037; N-SEC-08…11).
- Названия `parse_status`, `image_url`, `store`, `CURRENCY_CODES`, роуты, библиотеки и таблицы в спеке не используются: «состояние разбора», «картинка», «магазин», «список ISO 4217».
- Open Graph, schema.org, `text/html`, `Referer` и диапазоны адресов сохранены: это стандарты и наблюдаемое поведение, а не реализация. Слово «API» в User Story 2, сценарий 5, сохранено из AC-10: оно задаёт канал проверки.
- Технические TBD брифа (состояние разбора, миграция F2, кодировки, длина магазина, адрес картинки при сохранении, ADR про CSP) — в Assumptions, «Отложено до plan» и «Зависимости».
- SC-009, SC-010, SC-012 берут пороги из `docs/nfr.md` (N-PERF-03, N-PERF-01, N-UX-02); SC-001 — ориентир для e2e, как SC-001 в F2. SC-003 проверяется после запуска по журналу.
- Спека ссылается на ID требований (`R-…`, `N-…`, `D-…`, `AC-n`, `Q-NN`, `FR-NNN F2`) по принципу II конституции.
