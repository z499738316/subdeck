-- 删除 L1 受限转换插件系统（4.26.0）：drop 迁移 010 建立的两张表。
-- 判定：L1 与 4.25.0 的 L2 插件宿主形成双系统，用户裁决删除 L1、统一到 L2；
-- 业务代码 0 引用（模块/路由/契约/装配/公开输出钩子全部移除）；生产两表 0 行，零数据损失。
-- 官方示例与公开输出钩子 rules.output.transform 一并移除，规则聚合公开输出不变。
-- 先删子表 plugin_aggregate_bindings（持两个外键与索引），再删父表 plugins。
-- 回退到 4.25.0 需先恢复发布前 subdeck.db 与 secret.key 成对备份（旧镜像遇到未知迁移会 fail-fast，
-- 禁止仅退镜像或手工重建两表）。
DROP TABLE IF EXISTS plugin_aggregate_bindings;

DROP TABLE IF EXISTS plugins;
