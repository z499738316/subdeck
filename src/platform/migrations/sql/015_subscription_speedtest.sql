-- 迁移 015：订阅节点测速结果（手动触发的真实出站延迟/可用性探测）。
-- 只新增一张表与索引，不改任何既有表/列；聚合删除时记录级联清理。
-- 隐私口径：只保存节点显示名、协议与测速数据（层级/延迟/成败/失败类别/时间）；
-- 不保存服务器地址、端口、UUID/密码/路径/SNI，也不保存这些字段的哈希。
-- 失败类别为固定枚举，与 failures.ts SPEEDTEST_FAILURES 完全一致：
--   ''/blocked/timeout/refused/reset/dns/tls/proxy/auth/target/invalid/aborted/other；
-- 不保存原始错误消息；节点显示名落库前已归一化（去控制字符、限长、空名占位）。
-- run_seq 为轮次序号（每次触发/重测作业递增，起点取库中最大值）：「最近一次」按 run_seq
-- 再按时间排序，上一轮较慢节点的结果不会被判为最近，重启后新结果也不会排在旧结果之后。
-- 回退到不含本迁移的旧镜像必须同时恢复发布前 subdeck.db 与 secret.key
-- （旧镜像遇到未知迁移会 fail-fast 拒绝启动，不能只退镜像）。
-- 每节点保留最近 20 条由写入路径滚动删除（不挂定时任务），本迁移不写清理语句。

CREATE TABLE subscription_speedtest_results (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id INTEGER NOT NULL,
  node_name    TEXT NOT NULL CHECK (length(node_name) >= 1 AND length(node_name) <= 200),
  protocol     TEXT NOT NULL CHECK (length(protocol) >= 1 AND length(protocol) <= 32),
  -- 枚举列带 DEFAULT：2.10.2 迁移器的 autoincrement 探测行（跳过有默认值的列）
  -- 不会触碰这些列的 CHECK，同时业务写入路径始终显式赋值。
  layer        TEXT NOT NULL DEFAULT 'tcp' CHECK (layer IN ('tcp', 'tunnel')),
  latency_ms   INTEGER,
  ok           INTEGER NOT NULL DEFAULT 1 CHECK (ok IN (0, 1)),
  failure      TEXT NOT NULL DEFAULT '' CHECK (
    failure IN ('', 'blocked', 'timeout', 'refused', 'reset', 'dns', 'tls',
                'proxy', 'auth', 'target', 'invalid', 'aborted', 'other')),
  run_seq      INTEGER NOT NULL DEFAULT 0 CHECK (run_seq >= 0),
  measured_at  TEXT NOT NULL,
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE INDEX idx_subscription_speedtest_node
  ON subscription_speedtest_results(aggregate_id, node_name, layer, run_seq DESC, measured_at DESC, id DESC);
CREATE INDEX idx_subscription_speedtest_time
  ON subscription_speedtest_results(aggregate_id, run_seq DESC, measured_at DESC, id DESC);
