import { ensureColumn } from './mcp-schema.js';

/*
 * 2.9.0：主机采集器按主机自动升级。
 *
 * 只补纯增量列，全部 NOT NULL + 默认值，保证旧 2.8.3 代码显式列插入/读取不受影响，
 * 回滚后新列保留但不参与旧逻辑。最近升级结果只存枚举/版本/服务端时间，不存原始
 * 文本、URL、响应体或堆栈；读取侧按白名单解析，损坏视为无记录。
 */
export function runEnsureHostsAutoUpdateColumns() {
  ensureColumn('hosts', 'auto_update', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('hosts', 'last_upgrade_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('hosts', 'last_upgrade_from', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('hosts', 'last_upgrade_to', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('hosts', 'last_upgrade_error', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('hosts', 'last_upgrade_at', "TEXT NOT NULL DEFAULT ''");
}
