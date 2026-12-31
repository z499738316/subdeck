import type { AuditChange } from './log-model';
import { text } from './logs-util';
import {
  AI_TARGET_TYPE_LABELS,
  WORKBENCH_ACTION_TONES,
  WORKBENCH_DETAIL_LABELS,
} from './logs-workbench-labels';

export { WORKBENCH_DETAIL_LABELS } from './logs-workbench-labels';

/** 自有键查找（m1）：原型键（constructor / __proto__ / toString 等）不命中，回退原文。 */
function ownLookup(table: Readonly<Record<string, string>>, key: string): string | null {
  return Object.hasOwn(table, key) ? table[key] : null;
}

export const LOG_TABS = ['traffic', 'ai', 'sampling', 'access', 'audit', 'notify'] as const;
export type LogTab = (typeof LOG_TABS)[number];

export const TRAFFIC_RANGES = ['24h', '7d', '30d'] as const;
export type TrafficRange = (typeof TRAFFIC_RANGES)[number];
export const ACCESS_RANGES = ['24h', '7d', '30d', '90d', '180d', '365d'] as const;
export type AccessRange = (typeof ACCESS_RANGES)[number];
export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];

const RANGE_LABELS: Record<string, string> = {
  '1h': '1 小时',
  '6h': '6 小时',
  '24h': '24 小时',
  '7d': '7 天',
  '30d': '30 天',
  '72h': '72 小时',
  '90d': '90 天',
  '180d': '180 天',
  '365d': '365 天',
  all: '全部时间',
};

export function rangeLabel(range: string): string {
  const key = text(range);
  return ownLookup(RANGE_LABELS, key) ?? (key || '—');
}

const ACCESS_KIND_LABELS: Record<string, string> = {
  subscription: '订阅链接',
  rules: '代理规则',
  replacerule: '书源净化规则',
  tocrule: '书源目录规则',
  tvbox: 'TVBox',
  booksource: '书源合集',
  raw: '通用文件',
  ai: 'AI 聚合',
  family: '状态页',
};

export const ACCESS_KIND_OPTIONS = [
  ['all', '全部类型'],
  ['subscription', '订阅链接'],
  ['rules', '代理规则'],
  ['replacerule', '书源净化规则'],
  ['tocrule', '书源目录规则'],
  ['tvbox', 'TVBox'],
  ['booksource', '书源合集'],
  ['ai', 'AI 聚合'],
  ['family', '状态页'],
  ['raw', '通用文件'],
] as const;
export type AccessKind = (typeof ACCESS_KIND_OPTIONS)[number][0];

export const ACCESS_STATUS_OPTIONS = [
  ['all', '全部状态'],
  ['success', '成功（< 400）'],
  ['error', '失败（≥ 400）'],
] as const;
export type AccessStatus = (typeof ACCESS_STATUS_OPTIONS)[number][0];

const TARGET_TYPE_LABELS: Record<string, string> = {
  ...ACCESS_KIND_LABELS,
  rules: '规则',
  mihomo_rules: '代理规则',
  tvbox_json: 'TVBox 源',
  legado_book_source: '书源合集',
  ai_model: 'AI 模型',
  substore: '订阅聚合',
  book_source: '书源订阅',
  settings: '系统设置',
  auth: '账号安全',
  resource: '资源',
  aggregate: '聚合配置',
  subscription: '代理订阅',
  notification_channel: '通知渠道',
  pat_token: '访问令牌',
  backup: '备份',
  ai: 'AI 用量',
  ...AI_TARGET_TYPE_LABELS,
};

export function targetTypeLabel(value: unknown): string {
  const key = text(value);
  return ownLookup(TARGET_TYPE_LABELS, key) ?? (key || '—');
}

export function accessKindLabel(value: unknown): string {
  const key = text(value);
  return ownLookup(ACCESS_KIND_LABELS, key) ?? (key || '未知');
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'auth.setup': '初始化管理员',
  'auth.login': '登录成功',
  'auth.login_failed': '登录失败',
  'auth.logout': '退出登录',
  'auth.credentials_update': '更新账号凭据',
  'resource.create': '新建资源',
  'resource.update': '更新资源',
  'resource.delete': '删除资源',
  'resource.duplicate': '复制资源',
  'resource.import': '导入资源内容',
  'ai.key_reveal': '查看 AI 密钥',
  // 批次 5：写入点随旧助手下线删除；标签保留供历史记录显示（AC-11/T24-04）。
  'ai.external_mcp.called': '调用外部 MCP 工具',
  'ai.external_mcp.denied': '拒绝外部 MCP 工具调用',
  'ai.external_mcp.rate_limited': '外部 MCP 工具限流',
  'ai.external_mcp.grant_updated': '更新外部 MCP 授权',
  'ai.chat': '旧版 AI 对话',
  'resource.ai_budget_update': '更新 AI 预算',
  'resource.ai_upstream_key_create': '新增上游密钥',
  'resource.ai_upstream_key_update': '更新上游密钥',
  'resource.ai_upstream_key_delete': '吊销上游密钥',
  'aggregate.ai_budget_update': '更新聚合预算',
  'aggregate.version_restore': '恢复聚合版本',
  'mcp.aggregation_version_restore': '恢复 MCP 聚合版本',
  'aggregate.key_create': '新建访问密钥',
  'aggregate.key_update': '更新访问密钥',
  'aggregate.key_enable': '启用访问密钥',
  'aggregate.key_disable': '停用访问密钥',
  'aggregate.key_rotate': '轮换访问密钥',
  'aggregate.key_delete': '删除访问密钥',
  'aggregate.key_link_copy': '复制访问密钥链接',
  'settings.update': '更新系统设置',
  'backup.config_update': '修改备份配置',
  'backup.run_manual': '手动备份',
  'aggregate.create': '新建聚合',
  'aggregate.update': '更新聚合',
  'aggregate.delete': '删除聚合',
  'aggregate.content_cache_clear': '清除内容快照',
  'mcp.create': '新建 MCP 服务器',
  'mcp.update': '更新 MCP 服务器',
  'mcp.delete': '删除 MCP 服务器',
  'mcp.token_create': '创建 MCP Token',
  'mcp.token_rotate': '轮换 MCP Token',
  'mcp.token_revoke': '撤销 MCP Token',
  'family.service.create': '新建家庭服务',
  'family.service.update': '更新家庭服务',
  'family.service.delete': '删除家庭服务',
  'client.labels.update': '更新客户端显示名称',
  'subscription.create': '新建代理订阅',
  'subscription.update': '更新代理订阅',
  'subscription.delete': '删除代理订阅',
  'notification.create': '新建通知渠道',
  'notification.update': '更新通知渠道',
  'notification.delete': '删除通知渠道',
  'pat.create': '创建访问令牌',
  'pat.revoke': '吊销访问令牌',
  'pat.purge': '删除访问令牌',
  'pat.write_denied': '访问令牌越权',
  'ai_usage.export': '导出 AI 用量',
  'ai_sampling.update': '更新 AI 采样配置',
  'ai_sampling.clear': '清空 AI 采样数据',
  'plugin_host.display_name_update': '更新插件显示名',
  // Phase 3 批 3：十个产出审计动作中文标签（原始动作名在详情弹窗作副文本展示）。
  'ai.output.created': '新建产出',
  'ai.output.updated': '更新产出',
  'ai.output.deleted': '删除产出',
  'ai.output.enabled': '启用产出',
  'ai.output.disabled': '停用产出',
  'ai.output.generated': '生成产出',
  'ai.output.generate_failed': '产出生成失败',
  'ai.output.delivered': '投递产出',
  'ai.output.deliver_failed': '产出投递失败',
  'ai.output.bootstrap_disabled': '停用存量产出',
  // 4.38.0 遗留清尾（D）：既有 23 个工作台审计动作中文标签（产出十动作与 ai.chat / ai.key_reveal 不变）。
  'ai.trigger.created': '新建触发器',
  'ai.trigger.updated': '更新触发器',
  'ai.trigger.deleted': '删除触发器',
  'ai.trigger.enabled': '启用触发器',
  'ai.trigger.disabled': '停用触发器',
  'ai.trigger.fired': '触发器运行',
  'ai.trigger.limit_notice': '触发器限额提醒',
  'ai.trigger.bootstrap_disabled': '停用存量触发器',
  'ai.run.started': '运行开始',
  'ai.run.completed': '运行完成',
  'ai.run.failed': '运行失败',
  'ai.run.budget_exceeded': '运行超预算',
  'ai.run.aborted': '运行中止',
  'ai.proposal.created': '新建提案',
  'ai.proposal.approved': '批准提案',
  'ai.proposal.executed': '执行提案',
  'ai.proposal.exec_failed': '提案执行失败',
  'ai.proposal.rejected': '拒绝提案',
  'ai.proposal.cancelled': '取消提案',
  'ai.capability.updated': '更新能力设置',
  'ai.retention.cleaned': '清理工作台过期数据',
  'ai.config.updated': '更新工作台配置',
  'ai.conversation.deleted': '删除对话',
  // Phase 4 批 4：角色预算更新审计动作中文标签。
  'ai.agent.budget_update': '更新角色预算',
  // Phase 4 批 5：角色管理三动作与会话导出。
  'ai.agent.created': '新建角色',
  'ai.agent.updated': '更新角色',
  'ai.agent.deleted': '删除角色',
  'ai.conversation.exported': '导出对话',
  // Phase 4 批 6：TVBox 批量与整体确认计划。
  'resource.tvbox_merge': '合并 TVBox 站点',
  'resource.tvbox_sites_remove': '删除 TVBox 站点',
  'ai.plan.approved': '整体确认计划',
};

export function auditActionLabel(action: string): string {
  const key = text(action);
  return ownLookup(AUDIT_ACTION_LABELS, key) ?? (key || '操作');
}

export type ActionTone = 'success' | 'warn' | 'danger' | 'neutral';

export function auditActionTone(action: string): ActionTone {
  // D：23 个既有工作台动作显式 tone 表（`.deleted` / `.disabled` / `_disabled` / `.failed` 后缀陷阱不走推断）。
  if (Object.hasOwn(WORKBENCH_ACTION_TONES, action)) return WORKBENCH_ACTION_TONES[action];
  if (action === 'pat.write_denied') return 'danger';
  if (action === 'pat.purge') return 'danger';
  if (action.endsWith('_failed')) return 'danger';
  // Phase 3 批 3：产出三个 warn 动作显式映射（`.deleted` 不匹配既有 `.delete`、
  // `.disabled` / `.bootstrap_disabled` 不匹配 `.disable`，否则会落 neutral）。
  if (
    action === 'ai.output.deleted' ||
    action === 'ai.output.disabled' ||
    action === 'ai.output.bootstrap_disabled'
  ) {
    return 'warn';
  }
  if (action === 'resource.tvbox_merge') return 'neutral';
  if (action === 'resource.tvbox_sites_remove') return 'warn';
  if (action === 'pat.revoke') return 'warn';
  if (action.endsWith('.delete') || action.endsWith('.disable')) return 'warn';
  if (action === 'auth.login' || action === 'auth.setup') return 'success';
  return 'neutral';
}

export const FIELD_LABELS: Record<string, string> = {
  name: '名称',
  slug: '公开路径',
  kind: '类型',
  ruleType: '规则子类型',
  behavior: '规则行为',
  format: '输出格式',
  enabled: '启用状态',
  description: '描述',
  interval: '更新间隔',
  sourceUrl: '来源地址',
  accessToken: '访问密钥',
  'ai.protocol': '协议',
  'ai.baseUrl': '接口地址',
  'ai.model': '模型',
  'ai.auth': '鉴权方式',
  'ai.endpoints': '端点类型',
  'ai.pricing.mode': '计费方式',
  'ai.pricing.expression': '计费表达式',
  'ai.apiKey': 'AI 密钥',
  bookSourceHeaders: '书源请求头',
  headerValue: '请求头值',
  events: '通知事件',
  config: '配置',
  budget: '费用/用量限额',
  permission: '权限',
  expiresAt: '过期时间',
  revokedAt: '吊销时间',
  tokenName: '令牌名称',
  tokenId: '令牌 ID',
  via: '来源',
  reason: '原因',
  autoEnabled: '自动备份',
  scheduleTime: '执行时间',
  localRetention: '本地保留份数',
  remoteRetention: '远程保留份数',
  remoteOrigin: '远程地址',
  encryptionEnabled: '加密',
  result: '结果',
  method: '方法',
  path: '路径',
  previousStatus: '原状态',
  nodeDrop: '节点骤降通知',
  'nodeDrop.enabled': '节点骤降通知',
  'nodeDrop.minCount': '最少减少节点数',
  'nodeDrop.minPercent': '最少减少比例',
  'nodeDrop.cooldownHours': '通知冷却',
  // Phase 3 批 3：产出审计 detail 字段（标题 / 类型 / 来源为通用键名，仅在产出详情映射）。
  outputId: '产出编号',
  targetEnabled: '目标启用状态',
  changedFields: '改动字段',
  windowStart: '窗口起点',
  windowEnd: '窗口终点',
  eventId: '事件编号',
  bytes: '正文字节',
  failureKind: '失败类别',
  channelId: '渠道编号',
  attempts: '尝试次数',
  errorKind: '错误类别',
  disabledCount: '停用条数',
};

/** 产出审计 detail 字段中文标签（含通用键名 title / type / source 的产出语境映射）。 */
export const OUTPUT_DETAIL_LABELS: Readonly<Record<string, string>> = {
  outputId: '产出编号',
  title: '标题',
  type: '类型',
  targetEnabled: '目标启用状态',
  changedFields: '改动字段',
  source: '来源',
  windowStart: '窗口起点',
  windowEnd: '窗口终点',
  eventId: '事件编号',
  bytes: '正文字节',
  failureKind: '失败类别',
  channelId: '渠道编号',
  attempts: '尝试次数',
  errorKind: '错误类别',
  disabledCount: '停用条数',
  reason: '原因',
  draftAdopted: '采用草稿',
  draftChars: '草稿字数',
  previousChars: '原正文字数',
  previousHash: '原正文指纹',
};

/** TVBox 域审计 detail 字段中文标签（Phase 4 批 6；kind/revision 按 UI 补充）。 */
export const TVBOX_DETAIL_LABELS: Readonly<Record<string, string>> = {
  kind: '资源类型',
  revision: '资源版本',
  versionRecorded: '版本记录',
  addedSites: '新增站点',
  addedLives: '新增直播源',
  skippedSites: '跳过站点',
  skippedLives: '跳过直播源',
  removedSites: '删除站点',
  remainingSites: '剩余站点',
  nameOnly: '仅按名称',
};

export function tvboxDetailFieldLabel(field: string): string {
  const key = text(field);
  return ownLookup(TVBOX_DETAIL_LABELS, key) ?? (key || '字段');
}

/** 非 ai.output.* 的工作台 detail 键标签：WORKBENCH_DETAIL_LABELS → FIELD_LABELS → 原键名。 */
export function workbenchDetailFieldLabel(field: string): string {
  const key = text(field);
  return ownLookup(WORKBENCH_DETAIL_LABELS, key) ?? fieldLabel({ field: key });
}

export function outputDetailFieldLabel(field: string): string {
  const key = text(field);
  return ownLookup(OUTPUT_DETAIL_LABELS, key) ?? fieldLabel({ field: key });
}

export function fieldLabel(entry: AuditChange): string {
  const field = text(entry.field);
  return text(entry.label) || ownLookup(FIELD_LABELS, field) || field || '字段';
}

const SECRET_LABELS: Record<string, string> = {
  set: '已设置',
  updated: '已更新',
  cleared: '已清除',
  copied: '随复制保留',
};

export function secretMaskText(change?: string, field?: string): string {
  if (field === 'headerValue' || field === 'bookSourceHeaders') {
    if (change === 'updated') return '请求头值已更新（不记录内容）';
    if (change === 'set') return '请求头值已设置';
    if (change === 'cleared') return '请求头值已清除';
  }
  return ownLookup(SECRET_LABELS, change || '') ?? '状态已记录';
}

export const BUDGET_STATUS_LABELS: Record<string, string> = {
  ok: '正常',
  warn: '接近上限',
  limit: '超限',
  paused: '暂停',
};

export const COST_STATUS_LABELS: Record<string, string> = {
  configured: '已配置计费',
  partial: '部分估算',
  error: '费用计算失败',
  unconfigured: '未配置计费',
};
