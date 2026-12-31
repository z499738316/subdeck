/**
 * 系统设置/账号/初始化审计（S6-4 自 src/audit-detail.js 原样移出，owner=src/audit-detail.js）。
 *
 * 只经 createSettingsAudit(deps) 注入 buildAuditDetail/pushValue/pushUrlChange/pushSecret/
 * secretStatus；本文件不 import 根门面，保证 core 单向依赖。
 */
import type { buildAuditDetail as BuildAuditDetail } from './detail-builder.js';
import type { AuditChanges } from './push.js';
import type { pushSecret as PushSecret } from './push.js';
import type { pushUrlChange as PushUrlChange } from './push.js';
import type { pushValue as PushValue } from './push.js';
import type { secretStatus as SecretStatus } from './push.js';

interface SettingsAuditDeps {
  buildAuditDetail: typeof BuildAuditDetail;
  pushValue: typeof PushValue;
  pushUrlChange: typeof PushUrlChange;
  pushSecret: typeof PushSecret;
  secretStatus: typeof SecretStatus;
}

let buildAuditDetail: typeof BuildAuditDetail;
let pushValue: typeof PushValue;
let pushUrlChange: typeof PushUrlChange;
let pushSecret: typeof PushSecret;
let secretStatus: typeof SecretStatus;

export function createSettingsAudit(deps: SettingsAuditDeps) {
  ({ buildAuditDetail, pushValue, pushUrlChange, pushSecret, secretStatus } = deps);
  return { settingsUpdateAudit, credentialsUpdateAudit, setupAudit };
}

/*
 * 订阅体检：getSettingsForClient() 为兼容 1.25.0 前端，读取端仍返回
 * autoEnabled/intervalHours/flowThreshold/expireDays（无 check 前缀）；
 * 审计字段矩阵使用 checkAutoEnabled 等规范键名。这里只做审计侧只读归一化，
 * 不改变对外返回键名。规范键优先，缺失时回落到短键。
 */
const SETTINGS_FIELD_ALIASES: Record<string, string> = {
  checkAutoEnabled: 'autoEnabled',
  checkIntervalHours: 'intervalHours',
  checkFlowThreshold: 'flowThreshold',
  checkExpireDays: 'expireDays',
};

function settingValue(settings: Record<string, unknown>, field: string): unknown {
  const value = settings[field];
  if (value !== undefined) return value;
  const alias = SETTINGS_FIELD_ALIASES[field];
  return alias ? settings[alias] : undefined;
}

const SETTINGS_FIELDS = [
  ['aiBaseUrl', 'AI 接口地址', 'url'],
  ['aiModel', 'AI 模型', 'text'],
  ['publicBaseUrl', '公开地址', 'url'],
  ['icpNumber', 'ICP 备案号', 'text'],
  ['policeNumber', '公安备案号', 'text'],
  ['aiThinkingOverride', '思考覆盖', 'enum'],
  ['aiThinkingMode', '思考模式', 'enum'],
  ['aiThinkingMinMaxTokens', '思考阈值', 'number'],
  ['logRetentionDays', '访问日志保留天数', 'number'],
  ['checkAutoEnabled', '订阅自动体检', 'bool'],
  ['checkIntervalHours', '订阅体检间隔', 'number'],
  ['checkFlowThreshold', '订阅流量阈值', 'number'],
  ['checkExpireDays', '订阅到期提醒天数', 'number'],
  ['bookSourceCheckAutoEnabled', '书源自动体检', 'bool'],
  ['bookSourceCheckIntervalHours', '书源体检间隔', 'number'],
  ['notificationDedupeMinutes', '通知去重分钟数', 'number'],
  ['aggregateExpiryReminderDays', '聚合到期提醒天数', 'number'],
  ['resourceChangeCooldownHours', '资源变更通知冷却小时数', 'number'],
  ['aiBudgetEnforcement', 'AI 预算执行', 'bool'],
  ['versionRetentionCount', '版本保留数量', 'number'],
  ['versionRetentionDays', '版本保留天数', 'number'],
  // 批次 4 返工 M-7：AI 工作台对话保留天数（会触发不可恢复删除，变更须进审计明细，T21-05）。
  ['aiWorkbenchRetentionDays', 'AI 工作台对话保留天数', 'number'],
  // 批次 3（N1 / T-S-02）：自动运行总开关与单触发器 / 单产出日上限（无人值守高危控制，变更必留痕）。
  ['aiTriggerSchedulerEnabled', '自动运行总开关', 'bool'],
  ['aiTriggerDailyRunLimit', '单触发器 / 单产出日上限', 'number'],
];

const SETTINGS_REQUEST_FIELDS = new Set([...SETTINGS_FIELDS.map(([field]) => field), 'aiApiKey']);
/*
 * 3.0 SettingsUpdate 使用与响应一致的短字段名（autoEnabled/…）；旧 HTTP 仍用
 * check* 规范键与旧字段摘要。由 3.0 路由显式 opt-in，避免改变旧审计快照。
 */
const SETTINGS_REQUEST_FIELDS_B3A = new Set([
  ...SETTINGS_REQUEST_FIELDS,
  ...Object.values(SETTINGS_FIELD_ALIASES),
]);

interface SettingsAuditInput {
  input?: Record<string, unknown>;
  beforeApiKey?: unknown;
  afterApiKey?: unknown;
  acceptShortFieldNames?: boolean;
}

function settingsUpdateAudit(
  beforeSettings: unknown,
  afterSettings: unknown,
  {
    input = {},
    beforeApiKey = '',
    afterApiKey = '',
    acceptShortFieldNames = false,
  }: SettingsAuditInput = {},
) {
  const before: Record<string, unknown> =
    beforeSettings && typeof beforeSettings === 'object'
      ? (beforeSettings as Record<string, unknown>)
      : {};
  const after: Record<string, unknown> =
    afterSettings && typeof afterSettings === 'object'
      ? (afterSettings as Record<string, unknown>)
      : {};
  const changes: AuditChanges = [];
  for (const [field, label, type] of SETTINGS_FIELDS) {
    if (type === 'url') {
      pushUrlChange(changes, {
        field,
        label,
        beforeRaw: settingValue(before, field),
        afterRaw: settingValue(after, field),
      });
      continue;
    }
    pushValue(changes, {
      field,
      label,
      type,
      from: settingValue(before, field),
      to: settingValue(after, field),
    });
  }

  if (typeof input.aiApiKey === 'string') {
    const aiKeyChange = secretStatus(beforeApiKey, afterApiKey);
    pushSecret(changes, { field: 'aiApiKey', label: 'AI 密钥', change: aiKeyChange });
  }

  const allowedFields = acceptShortFieldNames
    ? SETTINGS_REQUEST_FIELDS_B3A
    : SETTINGS_REQUEST_FIELDS;
  const fields = Object.keys(input && typeof input === 'object' ? input : {}).filter((key) =>
    allowedFields.has(key),
  );
  return buildAuditDetail({
    changes,
    extra: {
      fields,
      // 旧版语义：只要请求里带了 aiApiKey 字段就为 true。
      aiKeyChanged: typeof input.aiApiKey === 'string',
    },
  });
}

/* ----------------------------- 账号与初始化 ----------------------------- */

interface CredentialsAuditInput {
  oldUsername?: string;
  newUsername?: string;
  passwordChanged?: boolean;
}

function credentialsUpdateAudit({
  oldUsername = '',
  newUsername = '',
  passwordChanged = false,
}: CredentialsAuditInput = {}) {
  const changes: AuditChanges = [];
  pushValue(changes, {
    field: 'username',
    label: '账号',
    from: String(oldUsername || ''),
    to: String(newUsername || ''),
  });
  if (passwordChanged) {
    pushSecret(changes, { field: 'password', label: '密码', change: 'updated' });
  }
  return buildAuditDetail({
    changes,
    extra: {
      usernameChanged: Boolean(oldUsername && newUsername && oldUsername !== newUsername),
      passwordChanged: Boolean(passwordChanged),
    },
  });
}

interface SetupAuditInput {
  username?: string;
}

function setupAudit({ username = '' }: SetupAuditInput = {}) {
  const changes: AuditChanges = [
    { field: 'username', label: '账号', type: 'text', to: String(username || '') },
  ];
  return buildAuditDetail({ snapshot: true, changes });
}
