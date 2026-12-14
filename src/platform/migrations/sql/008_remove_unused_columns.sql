-- 清理现阶段代码不再读写的死列/表（下一版本兼容清理）。
-- 判定：业务代码 0 引用；生产数据为 0 行/全默认值；或只写不读且无展示/契约。
-- 回退到 4.18.0 需同时恢复发布前 subdeck.db 与 secret.key（旧镜像遇到未知迁移会 fail-fast）。
DROP TABLE IF EXISTS tvbox_cache;

ALTER TABLE notification_channels DROP COLUMN allow_private;
ALTER TABLE host_samples DROP COLUMN sampled_at;
ALTER TABLE service_monitors DROP COLUMN last_attempts;
ALTER TABLE service_monitors DROP COLUMN last_redirects;
ALTER TABLE host_install_links DROP COLUMN created_ms;
ALTER TABLE resources DROP COLUMN ai_key_strategy;
ALTER TABLE resources DROP COLUMN ai_allow_private;
