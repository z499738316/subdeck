-- 破坏性清理：删除旧访问令牌迁移与订阅聚合旧组合订阅字段（不兼容旧数据）。
-- 旧 access_token 明文列、迁移标记与旧密钥标记不再被代码读写；
-- 订阅聚合只直接保存 config.subscriptions，collection 字段不再存在。
ALTER TABLE aggregates DROP COLUMN collection;
ALTER TABLE aggregates DROP COLUMN access_token;
ALTER TABLE aggregates DROP COLUMN access_keys_migrated;
ALTER TABLE aggregate_access_keys DROP COLUMN is_legacy;
ALTER TABLE resources DROP COLUMN ai_budget;
ALTER TABLE resources DROP COLUMN ai_capabilities;
