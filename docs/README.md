# Документация

| Документ | Содержание | Статус |
| --- | --- | --- |
| [prd.md](prd.md) | Проблема, глоссарий, роли, правила R-…, MVP | Ядро утверждено |
| [domain-model.md](domain-model.md) | Сущности, связи, инварианты D-…, жизненный цикл | Готово |
| [permissions.md](permissions.md) | Матрица прав по субъектам и действиям | Готово |
| [nfr.md](nfr.md) | Безопасность, приватность, производительность, бэкапы, i18n | Готово |
| [backups.md](backups.md) | Бэкапы продовой базы: настройка, восстановление, проверки | Работает на проде с 2026-12-26 |
| [adr.md](adr.md) | ADR-001…017 | Приняты |
| [plan.md](plan.md) | Фазы, development flow, роли агентов, порядок фич | Снимок 2026-12-25 |
| [constitution.md](constitution.md) | Принципы для людей и агентов, гейты, DoD | Версия 2.1.0 |
| [briefs/F1-auth-family.md](briefs/F1-auth-family.md) | Brief F1: auth и семья, R-AUTH-…, AC-1…10 | Утверждён |
| [briefs/F2-wish-pool.md](briefs/F2-wish-pool.md) | Brief F2: пул желаний, R-WSH-01, AC-1…8 | Утверждён |
| [briefs/F3-link-parsing.md](briefs/F3-link-parsing.md) | Brief F3: разбор ссылок, R-WSH-02…03, AC-1…16 | Утверждён |
| [briefs/F4-wishlists.md](briefs/F4-wishlists.md) | Brief F4: вишлисты, R-LST-01…02, AC-1…17 | Утверждён |
| [briefs/F5-wishlist-access.md](briefs/F5-wishlist-access.md) | Brief F5: доступ к вишлисту, R-LST-03…05, AC-1…19 | Утверждён |
| [briefs/F6-reservations.md](briefs/F6-reservations.md) | Brief F6: бронирование, R-RES-01…17, AC-1…21 | Утверждён |
| [briefs/F7-admin-panel.md](briefs/F7-admin-panel.md) | Brief F7: админ-панель, R-FAM-01…06, AC-1…20 | Утверждён |
| [briefs/F8-child-profiles.md](briefs/F8-child-profiles.md) | Brief F8: детские профили, R-CHD-01…07, AC-1…20 | Утверждён |
| [briefs/F9-gift-history.md](briefs/F9-gift-history.md) | Brief F9: история подарков, R-HIS-01…11, AC-1…13 | Утверждён |
| [briefs/F10-emails.md](briefs/F10-emails.md) | Brief F10: письма, R-MAIL-01…11, AC-1…10 | Утверждён |
| [briefs/F11-pwa.md](briefs/F11-pwa.md) | Brief F11: PWA и мобильная вёрстка, R-PWA-01…08, AC-1…9 | Утверждён |
| [briefs/F12-multiple-families.md](briefs/F12-multiple-families.md) | Brief F12: несколько семей на аккаунт, R-FAM-07…12, AC-1…9 | Утверждён |
| [briefs/F13-google-sign-in.md](briefs/F13-google-sign-in.md) | Brief F13: вход через Google, R-GOO-01…07, AC-1…7 | Утверждён; Q-140 закрыт 2026-12-26 |
| [briefs/F14-updates-feed.md](briefs/F14-updates-feed.md) | Brief F14: лента обновлений, R-FEED-01…10, AC-1…25 | Утверждён |
| [briefs/F15-event-reminders.md](briefs/F15-event-reminders.md) | Brief F15: напоминания, R-EVT-01…08, AC-1…18 | Утверждён |
| [briefs/F16-gift-notes.md](briefs/F16-gift-notes.md) | Brief F16: идеи подарков, R-IDEA-01…06, AC-1…8 | Утверждён |
| [style-guide.md](style-guide.md) | Правила написания документации | Действует |
| [process-log.md](process-log.md) | Журнал процесса: запись на фичу, предложения к конституции | F1: запись завершена, ретро проведено 2026-12-04; F2: implement, ревью, `/verify-spec` и финальная проверка завершены 2026-12-05; спека `Implemented`, PR #8; ретро проведено 2026-12-05; F3: implement, ревью, `/verify-spec` и финальная проверка завершены 2026-12-06; спека `Implemented`; запись T081 сделана; merge `main` с F4 — 2026-12-06; смержена, PR #12; ретро проведено 2026-12-07; F4: спека, план и задачи утверждены 2026-12-06; implement, ревью, `/verify-spec` и финальная проверка завершены 2026-12-06; спека `Implemented`, PR #10; ретро проведено 2026-12-06; F5: спека, план и задачи утверждены 2026-12-07; implement, ревью, `/verify-spec` и финальная проверка завершены 2026-12-08; спека `Implemented`; запись T079 сделана; смержена, PR #14; ретро проведено 2026-12-10; F7: implement, ревью, `/verify-spec` завершены 2026-12-08; спека `Implemented`; запись T065 сделана; PR #28 смержен 2026-12-26; merge `main` с F5 — 2026-12-10; финальная проверка после merge (T071) завершена 2026-12-10; ручной проход `quickstart.md` (T061) — 2026-12-22; смержена, PR #17; ретро проведено 2026-12-22; F8: спека, план и задачи с решениями владельца — 2026-12-22; implement, ревью, `/verify-spec` и финальная проверка завершены 2026-12-23; спека `Implemented`; запись T078 сделана; ручной проход `quickstart.md` (T074) — 2026-12-23; смержена, PR #19; ретро проведено 2026-12-24; F15: спека и план утверждены 2026-12-22; implement, ревью, `/verify-spec` и ручной проход `quickstart.md` (T067) — 2026-12-24; спека `Implemented`; запись T072 сделана; смержена, PR #21; ретро проведено 2026-12-24; F14: спека и план утверждены 2026-12-22; implement, ревью и ручной проход `quickstart.md` (T101) — 2026-12-25; спека `Implemented`; запись T107 сделана; смержена, PR #25; ретро проведено 2026-12-25; F6: бриф, спека и план утверждены 2026-12-24; implement, ревью, `/verify-spec` и проход `quickstart.md` (T098) — 2026-12-25; спека `Implemented`; запись T103 сделана; merge `main` с F14 — 2026-12-25; смержена, PR #24; ретро проведено 2026-12-25; F9: бриф, спека и план утверждены 2026-12-25; implement, проход `quickstart.md` (T061) и ревью (T062, T063) — 2026-12-26; спека `Implemented`; запись T065 сделана; `/verify-spec` (T064) завершён; смержена, PR #28; F10: бриф, спека, план, implement и ревью — 2026-12-26; смержена, PR #31; F11: бриф, спека, план, implement и ревью — 2026-12-26; смержена, PR #33; F13: бриф, спека, план, implement и ревью — 2026-12-26; смержена, PR #34; F12: бриф, спека, план, implement и ревью — 2026-12-26; смержена, PR #36; F16: бриф, спека, план, implement и ревью — 2026-12-26; PR #43 |

Правила: документы пишутся по `style-guide.md`. При расхождении источник истины — `prd.md` (что) и `adr.md` (почему).
