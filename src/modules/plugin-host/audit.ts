/* L2 审计：20 个 plugin_host.* 动作白名单 detail 清洗与安全写入（失败不影响业务并记录宿主告警）。 */
import { pluginLog } from './log-util.js';
export const PLUGIN_HOST_AUDIT_ACTIONS = Object.freeze([
  'plugin_host.install',
  'plugin_host.upgrade',
  'plugin_host.rollback',
  'plugin_host.permission_confirm',
  'plugin_host.start',
  'plugin_host.stop',
  'plugin_host.restart',
  'plugin_host.enable',
  'plugin_host.disable',
  'plugin_host.config_update',
  'plugin_host.settings_update',
  'plugin_host.display_name_update',
  'plugin_host.uninstall',
  'plugin_host.data_delete',
  'plugin_host.auto_update',
  'plugin_host.api_write',
  'plugin_host.api_denied',
  'plugin_host.token_issue',
  'plugin_host.http_request',
  'plugin_host.http_stream',
] as const);

export type PluginHostAuditAction = (typeof PLUGIN_HOST_AUDIT_ACTIONS)[number];

export interface AuditMeta {
  username?: string;
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface AuditWriterLike {
  write(entry: Record<string, unknown>): unknown;
}

const STRING_FIELDS = new Set([
  'id',
  'pluginId',
  'version',
  'fromVersion',
  'toVersion',
  'previousVersion',
  'sourceKind',
  'commit',
  'archiveSha256',
  'lockfileSha256',
  'result',
  'errorCategory',
  'capability',
  'method',
  'reason',
  'targetType',
  'snapshot',
  'setting',
  'previousDisplayName',
  'displayName',
]);
const BOOLEAN_FIELDS = new Set([
  'deleteData',
  'auto',
  'autoUpdate',
  'autoRestart',
  'rolledBack',
  'migrated',
  'streamed',
  'cleared',
]);
const NUMERIC_FIELD_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  permissionCount: 1_000_000_000,
  status: 599,
  durationMs: 2_147_483_647,
  requestBytes: 33_554_432,
  responseBytes: 134_217_728,
});

function validNumericField(key: string, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return false;
  const limit = NUMERIC_FIELD_LIMITS[key];
  if (limit === undefined) return false;
  return key === 'permissionCount' ? Math.abs(value) <= limit : value >= 0 && value <= limit;
}
const REVISION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ARRAY_FIELDS = new Set(['permissionCategories', 'changedFields']);
const ID_FIELDS = new Set(['targetId']);

function safeString(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- 剥离控制字符
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, max);
}

function safeStringArray(value: unknown, maxItems = 20): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value.slice(0, maxItems)) {
    const text = safeString(item, 120);
    if (text) out.push(text);
  }
  return out;
}

export function sanitizeAuditDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail || {})) {
    if (STRING_FIELDS.has(key)) {
      const text = safeString(value);
      if (text !== null) out[key] = text;
    } else if (BOOLEAN_FIELDS.has(key)) {
      if (typeof value === 'boolean') out[key] = value;
    } else if (key === 'revision') {
      if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        Math.abs(value) <= 1_000_000_000
      ) {
        out[key] = value;
      } else if (typeof value === 'string' && REVISION_PATTERN.test(value)) {
        out[key] = value;
      }
    } else if (Object.hasOwn(NUMERIC_FIELD_LIMITS, key)) {
      if (validNumericField(key, value)) out[key] = value;
    } else if (ARRAY_FIELDS.has(key)) {
      const list = safeStringArray(value);
      if (list) out[key] = list;
    } else if (ID_FIELDS.has(key)) {
      if (typeof value === 'number' && Number.isInteger(value)) out[key] = value;
      else {
        const text = safeString(value, 64);
        if (text !== null) out[key] = text;
      }
    }
  }
  return out;
}

export function createPluginHostAuditLogger(options: {
  auditWriter?: AuditWriterLike | null;
  clock?: () => number;
  logger?: unknown;
}): {
  write(
    action: PluginHostAuditAction | string,
    pluginId: string,
    detail: Record<string, unknown>,
    meta?: AuditMeta,
  ): void;
} {
  const auditWriter = options.auditWriter || null;
  return {
    write(action, pluginId, detail, meta = {}) {
      if (!auditWriter || typeof auditWriter.write !== 'function') return;
      if (!PLUGIN_HOST_AUDIT_ACTIONS.includes(action as PluginHostAuditAction)) return;
      try {
        auditWriter.write({
          action,
          targetType: 'plugin',
          targetId: null,
          targetName: safeString(pluginId, 64) || '',
          detail: sanitizeAuditDetail(detail),
          username: safeString(meta.username, 64) || '',
          ip: safeString(meta.ip, 64) || '',
          userAgent: safeString(meta.userAgent, 200) || '',
          requestId: safeString(meta.requestId, 64) || '',
        });
      } catch (err) {
        /* 审计写入失败不影响业务响应；记录宿主告警（不含 detail/敏感值）。 */
        pluginLog(options.logger, 'warn', '插件审计写入失败', {
          action: String(action),
          pluginId: safeString(pluginId, 64) || '',
          errorName: safeString((err as Error)?.name, 64) || 'Error',
        });
      }
    },
  };
}

export function sourceAuditFields(record: {
  sourceKind: string;
  commit?: string | null;
  archiveSha256?: string | null;
  lockfileSha256?: string | null;
}): Record<string, unknown> {
  const out: Record<string, unknown> = { sourceKind: record.sourceKind };
  if (record.commit) out.commit = record.commit;
  if (record.archiveSha256) out.archiveSha256 = record.archiveSha256;
  if (record.lockfileSha256) out.lockfileSha256 = record.lockfileSha256;
  return out;
}
