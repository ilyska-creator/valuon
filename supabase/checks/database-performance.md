# Производительность Valuon · 23 декабря 2026

## Изменения в Supabase

[Миграция](../migrations/20261223161057_optimize_shop_usage_and_analytics.sql) сохраняет роль authenticated и проверку владельца магазина. В плане SELECT для shop_email_daily_usage вычисление auth.uid() вынесено в InitPlan. [Предупреждение RLS](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) исчезло. План проверен без пользовательской сессии, время чтения под нагрузкой не измеряли.

В get_shop_analytics_at итоги предыдущего периода получаются из групп графика. Это убирает один повторный запрос. Оба денежных поля имеют два знака после запятой. При изменении точности нужно перепроверить округление. Шесть выборок получили границы по purchase_date для индекса (shop_id, purchase_date). Запас в сутки по UTC позволяет сохранить точный отбор по локальной дате.

Локально на 5 000 чеках совпали 36 пар JSON для недели, месяца и года со смещениями от −2 до 0 в четырёх часовых поясах. В Supabase совпала общая контрольная сумма 36 результатов для Europe/Tallinn до и после миграции.

## Нагрузка до миграции

Снимок 16:08 UTC. Сброс pg_stat_statements зарегистрирован 20 ноября. Среднее время выполнения SQL для прежней get_shop_analytics составляло 28,39 мс за 893 вызова. Для get_shop_analytics_at было только два вызова. Для оценки выигрыша нужно отдельно сравнить одинаковые периоды и объёмы данных. Поиск search_shop_receipt_ids в среднем занимал 11,48 мс за 410 вызовов, максимум 545,83 мс. При повторении задержек проверить план поиска на типичных строках.

| Задание Cron | Запуски | Ошибки | Макс., мс |
|---|---:|---:|---:|
| valuon-daily-warranty-notifications | 25 | 0 | 387.8 |
| valuon-nightly-service-cleanup | 3 | 0 | 171.3 |
| valuon-weekly-notifications-cleanup | 4 | 0 | 90.3 |
| valuon-weekly-digest-notifications | 4 | 0 | 241.7 |

## Индексы

Из 83 индексов public у 20 счётчик idx_scan равен нулю. Девять обеспечивают уникальность. Остальные 11 занимают 216 КиБ. Точных дубликатов не найдено. Дата сброса статистики индексов неизвестна. [Рекомендации Supabase](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

Все индексы сохранены. На маленьких таблицах PostgreSQL может предпочесть последовательное чтение.

| Индекс | Оценка строк в таблице | Причина сохранения или дальнейшая проверка |
|---|---:|---|
| `idx_ecom_webhook_events_created_at` | 6 | Очистка старых событий вебхуков |
| `idx_items_source_receipt_item_id` | 2 | Обратная связь товара с позицией чека по внешнему ключу |
| `idx_items_warranty_end_date` | 2 | Выборка товаров для напоминаний о гарантии |
| `idx_receipt_events_actor_id` | 19 | Поиск событий по автору при удалении учётной записи |
| `idx_receipt_events_receipt_created` | 19 | История событий одного чека по времени |
| `idx_receipt_items_item_name_trgm` | 191 | Поиск по части названия через GIN. Повторить EXPLAIN при росте каталога |
| `idx_receipt_items_warranty_end_date` | 191 | Отбор позиций по дате окончания гарантии |
| `idx_receipts_shop_id` | 13 | Проверки внешнего ключа при удалении магазина |
| `receipts_owner_created_id_idx` | 13 | Новый индекс для сортировки по владельцу, дате и ID. Проверить фактический ORDER BY при пагинации |
| `idx_shop_integrations_shop_id` | 2 | Кандидат на проверку. Уникальный индекс (shop_id, provider) уже покрывает префикс shop_id |
| `idx_telegram_login_tokens_expires_at` | 15 | Очистка просроченных токенов Telegram |

Через месяц повторить снимок после фоновых очисток и обычной работы магазинов. Для idx_shop_integrations_shop_id сравнить планы с составным индексом на локальной копии. Проверить выборку интеграций и удаление магазина. При отсутствии ощутимой экономии оставить индекс.

```sql
SELECT now(), relname, indexrelname, idx_scan, pg_relation_size(indexrelid) AS bytes
FROM pg_stat_user_indexes
WHERE schemaname = 'public'
ORDER BY idx_scan, indexrelname;
```
