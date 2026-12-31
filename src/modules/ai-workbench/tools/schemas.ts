/*
 * 只读工具声明契约（Phase 1 批次 2 起累积；批次 6 起 19 个）：名称、能力身份、描述与入参 schema。
 * - 身份（method/path/operationId）只用于契约声明与机器锁定；运行时分发时身份字段一律取能力表行，
 *   不取本文件、更不取模型输出（T7-04-2）。
 * - 入参 schema 为封闭对象（additionalProperties:false，未知键拒绝）；全部为标量，分页上限 50
 *   （比源路由 200 更紧，T7-03-3 钳制）；字符串参数限定字符集与长度，禁 `/ \ ? # % ..`（T7-03-1）。
 * - 描述不含内部路径与敏感词（A10：/api/v1、cookie、secret、token）。
 * 本文件是纯常量，不 import db/http/环境；tools/dispatcher 与 http 契约/路由声明共同引用。
 */

import {
  NOTIFICATION_CHANNEL_TOOL_DESCRIPTION,
  NOTIFICATION_CHANNEL_TOOL_INPUT_SCHEMA,
  NOTIFICATION_CHANNEL_TOOL_OPERATION,
} from './notification-tool-schema.js';

export const TOOL_NAMES = [
  'list_resources',
  'get_resource',
  'validate_resource',
  'analyze_mihomo_rules',
  'list_aggregates',
  'get_aggregate',
  'list_subscriptions',
  'get_subscription',
  'list_hosts',
  'list_monitors',
  'get_access_summary',
  'get_access_attribution',
  'query_audit_logs',
  'get_ai_usage',
  'get_traffic_stats',
  'list_check_runs',
  'list_status_events',
  'list_maintenance_windows',
  'search_knowledge',
  'list_triggers',
  'list_outputs',
  // Phase 3 批次 2：全链路取证诊断 7 个只读能力（1 个确定性诊断 + 6 个取证）。
  'diagnose_issue',
  'get_access_errors',
  'get_subscription_checks',
  'get_ai_failure_timeline',
  'get_mcp_check_status',
  'get_object_history',
  'get_status_event',
  // Phase 4 批 1：配置时光机与影响分析 3 个只读能力（工作台前缀精确例外登记）。
  'get_config_changes',
  'diff_config_version',
  'analyze_config_impact',
  // Phase 4 批 2：虚拟客户端模拟器 5 个只读能力（工作台前缀精确例外登记）。
  'simulate_mihomo_client',
  'simulate_tvbox_client',
  'simulate_legado_client',
  'simulate_ai_gateway_client',
  'simulate_mcp_client',
  // Phase 4 批 3：混沌自检 3 个只读能力（工作台前缀精确例外登记）。
  'drill_subscription_fallback',
  'drill_ai_failover',
  'drill_notification_retry',
  // Phase 4 批 4：AI 预算管家 3 个只读能力（工作台前缀精确例外登记）。
  'analyze_ai_usage',
  'detect_ai_spend_anomaly',
  'get_ai_budget_status',
  'list_notification_channels',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolOperation {
  /** 路由承载恒 GET；非路由工具（list_triggers）用动作对应伪方法（PUT）。 */
  method: 'GET' | 'PUT';
  path: string;
  operationId: string;
}

/** 工具 → 源操作身份（声明落点与 MIN-2 机器锁定的对照来源）。 */
export const TOOL_OPERATIONS: Readonly<Record<ToolName, ToolOperation>> = Object.freeze({
  list_resources: { method: 'GET', path: '/api/v1/resources', operationId: 'resourcesList' },
  get_resource: { method: 'GET', path: '/api/v1/resources/:id', operationId: 'resourcesGet' },
  validate_resource: {
    method: 'GET',
    path: '/api/v1/resources/validation',
    operationId: 'resourcesValidation',
  },
  analyze_mihomo_rules: {
    method: 'GET',
    path: '/api/v1/resources/rules-audit',
    operationId: 'resourcesRulesAudit',
  },
  list_aggregates: { method: 'GET', path: '/api/v1/aggregates', operationId: 'aggregatesList' },
  get_aggregate: { method: 'GET', path: '/api/v1/aggregates/:id', operationId: 'aggregateGet' },
  list_subscriptions: {
    method: 'GET',
    path: '/api/v1/subscriptions/overview',
    operationId: 'subscriptionsOverview',
  },
  get_subscription: {
    method: 'GET',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsGet',
  },
  list_hosts: { method: 'GET', path: '/api/v1/hosts', operationId: 'hostsList' },
  list_monitors: { method: 'GET', path: '/api/v1/monitors', operationId: 'monitorsList' },
  get_access_summary: {
    method: 'GET',
    path: '/api/v1/logs/access/summary',
    operationId: 'accessLogSummary',
  },
  get_access_attribution: {
    method: 'GET',
    path: '/api/v1/logs/access/:id/attribution',
    operationId: 'accessLogAttribution',
  },
  query_audit_logs: { method: 'GET', path: '/api/v1/logs/audit', operationId: 'logsAudit' },
  get_ai_usage: { method: 'GET', path: '/api/v1/ai/usage', operationId: 'aiUsage' },
  get_traffic_stats: { method: 'GET', path: '/api/v1/stats/traffic', operationId: 'statsTraffic' },
  list_check_runs: { method: 'GET', path: '/api/v1/check-runs', operationId: 'checkRunList' },
  list_status_events: {
    method: 'GET',
    path: '/api/v1/status-page-events',
    operationId: 'statusEventsList',
  },
  list_maintenance_windows: {
    method: 'GET',
    path: '/api/v1/monitor-maintenance-windows',
    operationId: 'maintenanceList',
  },
  search_knowledge: {
    method: 'GET',
    path: '/api/v1/ai-workbench/knowledge/search',
    operationId: 'aiWorkbenchKnowledgeSearch',
  },
  // 非路由只读工具（批次 3，N2）：身份与 declaration-non-route.ts 的
  // LIST_TRIGGERS_NON_ROUTE_INPUT 逐字一致（operationId / method / path）。
  list_triggers: {
    method: 'PUT',
    path: 'tool:trigger/list',
    operationId: 'aiWorkbenchToolTriggerList',
  },
  // 非路由只读工具（Phase 3 批次 1）：身份与 declaration-non-route.ts 的
  // list_outputs 声明逐字一致（同型特例；投影不含 definition / delivery / content）。
  list_outputs: {
    method: 'PUT',
    path: 'tool:output/list',
    operationId: 'aiWorkbenchToolOutputList',
  },
  // Phase 3 批次 2：取证 / 诊断只读能力（工作台前缀精确例外登记；全部 GET + read）。
  // prettier-ignore
  diagnose_issue: { method: 'GET', path: '/api/v1/ai-workbench/forensics/diagnose', operationId: 'aiWorkbenchForensicDiagnose' },
  // prettier-ignore
  get_access_errors: { method: 'GET', path: '/api/v1/ai-workbench/forensics/access-errors', operationId: 'aiWorkbenchForensicAccessErrors' },
  get_subscription_checks: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/subscription-checks',
    operationId: 'aiWorkbenchForensicSubscriptionChecks',
  },
  get_ai_failure_timeline: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/ai-failures',
    operationId: 'aiWorkbenchForensicAiFailures',
  },
  get_mcp_check_status: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/mcp-checks',
    operationId: 'aiWorkbenchForensicMcpChecks',
  },
  // prettier-ignore
  get_object_history: { method: 'GET', path: '/api/v1/ai-workbench/forensics/object-history', operationId: 'aiWorkbenchForensicObjectHistory' },
  // prettier-ignore
  get_status_event: { method: 'GET', path: '/api/v1/ai-workbench/forensics/status-event', operationId: 'aiWorkbenchForensicStatusEvent' },
  // Phase 4 批 1：配置时光机与影响分析（工作台前缀精确例外；GET + read）。
  get_config_changes: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-changes',
    operationId: 'aiWorkbenchForensicConfigChanges',
  },
  diff_config_version: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-diff',
    operationId: 'aiWorkbenchForensicConfigDiff',
  },
  analyze_config_impact: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/config-impact',
    operationId: 'aiWorkbenchForensicConfigImpact',
  },
  // Phase 4 批 2：虚拟客户端模拟器（工作台前缀精确例外；GET + read）。
  simulate_mihomo_client: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-mihomo',
    operationId: 'aiWorkbenchClientMihomo',
  },
  simulate_tvbox_client: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-tvbox',
    operationId: 'aiWorkbenchClientTvbox',
  },
  simulate_legado_client: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-legado',
    operationId: 'aiWorkbenchClientLegado',
  },
  simulate_ai_gateway_client: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-ai-gateway',
    operationId: 'aiWorkbenchClientAiGateway',
  },
  simulate_mcp_client: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/client-mcp',
    operationId: 'aiWorkbenchClientMcp',
  },
  // Phase 4 批 3：混沌自检（工作台前缀精确例外；GET + read）。
  drill_subscription_fallback: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-subscription',
    operationId: 'aiWorkbenchChaosSubscription',
  },
  drill_ai_failover: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-ai-failover',
    operationId: 'aiWorkbenchChaosAiFailover',
  },
  drill_notification_retry: {
    method: 'GET',
    path: '/api/v1/ai-workbench/forensics/chaos-notification-retry',
    operationId: 'aiWorkbenchChaosNotificationRetry',
  },
  // Phase 4 批 4：AI 预算管家（工作台前缀精确例外；GET + read）。
  // prettier-ignore
  analyze_ai_usage: { method: 'GET', path: '/api/v1/ai-workbench/forensics/ai-usage-analysis', operationId: 'aiWorkbenchBudgetUsageAnalysis' },
  // prettier-ignore
  detect_ai_spend_anomaly: { method: 'GET', path: '/api/v1/ai-workbench/forensics/ai-spend-anomaly', operationId: 'aiWorkbenchBudgetSpendAnomaly' },
  // prettier-ignore
  get_ai_budget_status: { method: 'GET', path: '/api/v1/ai-workbench/forensics/ai-budget-status', operationId: 'aiWorkbenchBudgetStatus' },
  // Phase 4 批 6：通知渠道只读窄投影（工作台前缀精确例外第 23 条；GET + read）。
  // prettier-ignore
  // prettier-ignore
  list_notification_channels: NOTIFICATION_CHANNEL_TOOL_OPERATION,
});

/** 能力描述（进入模型上下文的工具说明；不含路径与敏感词）。 */
export const TOOL_DESCRIPTIONS: Readonly<Record<ToolName, string>> = Object.freeze({
  list_resources:
    '列出资源（规则集、订阅源、AI 模型等配置项）的概要：名称、类型、启用状态与更新时间，可按类型、启用状态与关键词筛选',
  get_resource:
    '按编号读取单个资源的配置概要；AI 模型类资源只返回协议、模型名与是否已配置密钥，不返回地址与密钥字段',
  validate_resource:
    '对已保存的非 AI 模型资源做本地配置体检：分页返回有问题的资源名称、类型与问题清单（错误/警告计数与脱敏原因），并给出汇总统计；纯本地检查，不访问外部网络，不返回资源内容与地址',
  analyze_mihomo_rules:
    '对已保存的代理规则集资源做本地审计：返回规则条数、类型与策略分布、重复规则、策略冲突和格式问题的统计与行号位置；按资源编号指定目标，只支持规则类资源；纯本地计算，不访问外部网络，不返回规则原文、资源地址与公开路径',
  list_aggregates: '列出聚合的概要：名称、类型、启用状态与到期时间，可按类型、启用状态与关键词筛选',
  get_aggregate:
    '按编号读取单个聚合的结构概要：基本信息、成员名称与引用名称，不含访问地址与访问凭据',
  list_subscriptions:
    '列出订阅引擎中各订阅的本地登记状态：名称、启用状态、同步状态与最近同步结果，不触发同步或对账',
  get_subscription: '按标识读取单个订阅的本地登记信息与体检历史，不含远端地址与访问凭据',
  list_hosts:
    '列出已登记主机的当前状态：名称、分组、在线状态、版本与最新一轮指标（CPU、内存、磁盘）',
  list_monitors: '列出服务监控项的当前状态：名称、类型、可用率与最近一次检查结果，不含目标地址',
  get_access_summary:
    '按路由形状与状态码类别汇总访问日志的请求数、错误数与时间分布，用于定位哪类请求开始报错、何时开始；不返回来源地址、客户端标识与原始路径',
  get_access_attribution:
    '按访问日志编号读取 AI 网关一次请求的链路归因：协议、路径形状、命中的聚合与资源名称、候选序号与失败原因，不含密钥信息',
  query_audit_logs:
    '分页查询审计日志：时间、动作、目标类型与名称、操作人标记；用于回答配置何时被改过，不返回来源地址与客户端信息',
  get_ai_usage: '查询 AI 用量报表：按聚合或模型维度列出请求数、输入输出计量与费用估算',
  get_traffic_stats: '查询流量趋势统计：按时间粒度返回请求数与流量字节数',
  list_check_runs: '列出最近的体检任务：类型、状态、开始与结束时间、检查数与失败数',
  list_status_events: '列出最近的状态页事件：标题、严重级别、状态与起止时间',
  list_maintenance_windows:
    '列出监控维护窗口：名称、关联范围、起止时间与是否启用，用于判断当前是否处于维护期',
  search_knowledge:
    '检索当前版本使用文档的片段，用于回答配置方法、口径与功能位置问题；不编造文档中不存在的内容',
  list_triggers:
    '列出触发器清单（编号、名称、类型、时间表达式或事件键、启停状态与最近触发时间）；按名称定位触发器用，不含提示词模板与投递配置',
  list_outputs:
    '列出产出清单（编号、标题、类型、时间表达式、启停状态与最近生成时间）；按名称定位产出用，不含定义正文与投递配置',
  diagnose_issue:
    '对指定时间窗做确定性全链路诊断：跨模块只读取证并输出因果时间线、已确认或疑似判定、根因置信度与修复步骤建议；纯本地只读，不执行任何写操作',
  get_access_errors:
    '按时间窗汇总访问错误与回退命中：按状态码类别、路由形状与目标统计错误序列及过期快照回退次数；不返回原始路径、来源地址与请求详情；访问日志默认保留 90 天',
  get_subscription_checks:
    '读取指定订阅或全部订阅在时间窗内的拉取与体检记录：时间、触发方式、状态、HTTP 状态码与错误类别；不含源地址与原始错误文本',
  get_ai_failure_timeline:
    '读取时间窗内 AI 网关失败序列：时间、聚合与模型、候选序号、尝试次数、客户端与上游状态与错误类别；不含上游密钥标识与上游地址',
  get_mcp_check_status:
    '读取 MCP 服务器与聚合成员的最近检查状态（状态、时间、错误码）；仅保留最近一次检查状态，没有巡检历史表；不含端点地址、令牌与原始错误文本',
  get_object_history:
    '按对象读取变更历史：资源或聚合的版本记录与按对象精确过滤的审计轨迹（动作、时间、目标名）；不含版本正文与审计详情原文',
  get_status_event:
    '读取单个状态页事件详情：事件字段、全部状态更新与关联监控在事件窗口内的状态变化区间；用于复盘与时间线取证',
  get_config_changes:
    '按时间窗读取配置变更时间线：对象、动作、操作者用户名与是否来自审批提案；不含审计详情原文、来源地址与客户端信息；审计记录保留 365 天',
  diff_config_version:
    '按对象与版本号对比两个历史版本的配置差异：资源返回差异行，聚合返回变更字段类别与前后字节数；不含版本正文，地址类内容脱敏显示',
  analyze_config_impact:
    '分析资源或聚合被哪些聚合引用、受影响公开链接条数、缓存条数、绑定令牌计数与关联 AI 映射；纯本地只读，不含公开路径、令牌值、地址与缓存内容',
  simulate_mihomo_client:
    '以 mihomo / Nikki 客户端视角检查整包配置聚合：在进程内请求本机公开入口，校验状态码、格式、节点、策略组与规则计数并输出脱敏报告；不携带管理员凭据，不访问外部网络，不返回节点名与地址',
  simulate_tvbox_client:
    '以 TVBox 客户端视角检查 TVBox 聚合：在进程内请求本机公开入口的多仓与单仓输出，校验状态码、格式与站点计数，并标注过期快照与部分成员失败；不携带管理员凭据，不访问外部网络，不返回站点名与地址',
  simulate_legado_client:
    '以 Legado / 阅读客户端视角检查书源聚合：在进程内请求本机公开入口，校验状态码、格式与书源计数，并核对响应头计数；不携带管理员凭据，不访问外部网络，不返回书源名与站点地址',
  simulate_ai_gateway_client:
    '以 OpenAI / Anthropic 兼容客户端视角检查 AI 网关聚合：在进程内分别以两种协议凭据形态请求模型清单，校验鉴权、结构与模型数量；不发起推理，不调用上游，不消耗额度，不返回模型名与地址',
  simulate_mcp_client:
    '以 MCP 客户端视角检查内置、资源服务器或聚合端点：在进程内请求真实处理器做匿名鉴权探针，并以虚拟令牌上下文执行初始化与工具清单分页计数；不调用工具，不触发上游刷新，不携带管理员凭据，不返回工具名与端点地址',
  drill_subscription_fallback:
    '在进程内合成沙箱演练订阅聚合的快照回退机制：用桩注入引擎超时与失败，验证快照回退、冷却窗口、刷新后再失败与全停用预检；不读取真实配置与快照正文，不调用订阅引擎，不修改任何配置，不代表当前订阅源可用性',
  drill_ai_failover:
    '在进程内合成沙箱演练 AI 聚合的故障转移机制：用占位凭据与桩注入超时、认证失败与全失败，验证候选切换、凭据切换与不可重试停止；不解密真实密钥，不调用真实上游，不写冷却与额度，不代表当前上游可用性',
  drill_notification_retry:
    '在进程内合成沙箱演练通知渠道的重试机制：压缩重试间隔并用桩注入可重试与不可重试失败，验证重试次数、终态与渠道类型差异；不读取渠道配置，不真实投递，不写投递记录，不代表渠道当前可用性',
  analyze_ai_usage:
    '分析 AI 用量趋势、构成与调用质量：返回窗口总览、按天趋势、模型与聚合及角色构成、访问日志质量摘要与固定码建议；纯本地只读，不含凭据、公开链接与上游地址，建议不自动修改配置',
  detect_ai_spend_anomaly:
    '按固定阈值探测异常消费：对比基线写出请求数、用量、估算费用与错误率突增；纯本地只读，不自动通知、不生成提案、不修改任何配置，阈值不可通过入参调整',
  get_ai_budget_status:
    '读取当前周期预算状态：聚合预算与路由目标、密钥限额计数、模型预算与工作台角色预算；纯本地只读，密钥维度只出计数，不输出密钥名称、掩码与编号',
  list_notification_channels: NOTIFICATION_CHANNEL_TOOL_DESCRIPTION,
});

type Schema = Record<string, unknown>;
const d = (schema: Schema, description: string): Schema => ({ ...schema, description });
const str = (extra: Schema): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema): Schema => ({ type: 'integer', ...extra });
const enumOf = (values: readonly string[]): Schema => ({ enum: [...values] });
/** 关键词：长度与字符集受限（禁 / \ ? # % 与控制字符；通配符处理交给源路由既有实现）。 */
const TEXT_PATTERN = '^[^/\\\\?#%\\u0000-\\u001f\\u007f]*$';
const KEYWORD = str({ maxLength: 100, pattern: TEXT_PATTERN });
const PAGE = int({ minimum: 1, maximum: 1000 });
const PAGE_SIZE = int({ minimum: 1, maximum: 50 });
/** 数值型标识：安全正整数（≤ 12 位，与源路由 `^[1-9][0-9]{0,11}$` 同域）。 */
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999 });
/** 字符串标识：限定字符集与长度，禁路径分隔、查询串与控制字符（T7-03-1）。 */
const SAFE_ID = str({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_:-]+$' });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const P = {
  kind: d(
    enumOf(['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model']),
    '资源类型筛选',
  ),
  model: d(
    enumOf(['chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation']),
    'AI 模型资源子类型筛选',
  ),
  enabled: d(enumOf(['all', 'on', 'off']), '启用状态筛选：all 全部、on 仅启用、off 仅停用'),
  q: d(KEYWORD, '名称关键词，不区分大小写的包含匹配'),
  page: d(PAGE, '页码，从 1 起'),
  pageSize: d(PAGE_SIZE, '每页条数，1 到 50'),
  id: d(NUMERIC_ID, '对象编号，正整数'),
  stringId: d(SAFE_ID, '对象标识串，仅字母、数字、下划线、冒号与短横线'),
  group: d(str({ maxLength: 20, pattern: TEXT_PATTERN }), '主机分组筛选'),
  status: d(enumOf(['online', 'offline', 'pending']), '在线状态筛选'),
  expiry: d(
    enumOf(['all', 'expired', 'within7d', 'unset']),
    '到期筛选：all 全部、expired 已过期、within7d 七天内到期、unset 未设置',
  ),
  range: d(
    enumOf(['1h', '24h', '7d', '30d']),
    '时间范围：最近 1 小时、24 小时、7 天或 30 天，默认 24 小时',
  ),
  auditRange: d(
    enumOf(['7d', '30d', '90d', 'all']),
    '时间范围：最近 7 天、30 天、90 天或全部，默认 30 天',
  ),
  trafficRange: d(enumOf(['24h', '7d', '30d']), '时间范围：最近 24 小时、7 天或 30 天'),
  scope: d(enumOf(['aggregate', 'model']), '统计维度：aggregate 按聚合、model 按模型'),
  period: d(enumOf(['day', 'month']), '统计周期：day 按天、month 按月'),
  tzMinutes: d(int({ minimum: -1439, maximum: 1439 }), '时区偏移分钟数，默认按服务本地时区'),
  type: d(enumOf(['subscription', 'book-source', 'tvbox']), '体检类型筛选'),
  checkStatus: d(
    enumOf(['all', 'queued', 'running', 'finished', 'failed', 'cancelled']),
    '体检状态筛选',
  ),
} satisfies Record<string, Schema>;

/** 取证对象类型枚举（封闭；订阅使用 subscriptionId 字符串标识，其余为数字编号）。 */
export const FORENSICS_OBJECT_TYPES = [
  'resource',
  'aggregate',
  'subscription',
  'monitor',
  'host',
  'mcp_server',
] as const;
/** 典型故障类型枚举（确定性判定；提示只缩小展示重点，不改变判定逻辑）。 */
export const FORENSICS_FAULT_TYPES = [
  'subscription_source_fallback',
  'member_disabled',
  'rule_error',
  'ai_upstream_failure',
  'mcp_check_failed',
] as const;
const SUBSCRIPTION_ID = str({ minLength: 1, maxLength: 64, pattern: '^sub_[a-f0-9]{40}$' });
const FORENSICS_OBJECT_TYPE = d(enumOf([...FORENSICS_OBJECT_TYPES]), '对象类型枚举');
const FORENSICS_OBJECT_ID = d(NUMERIC_ID, '对象编号，正整数（订阅请用 subscriptionId）');
const FORENSICS_RANGE = d(
  enumOf(['1h', '24h', '7d', '30d']),
  '时间范围：最近 1 小时、24 小时、7 天或 30 天，默认 24 小时',
);
const CONFIG_CHANGE_OBJECT_TYPE = d(
  enumOf([
    'resource',
    'aggregate',
    'subscription',
    'monitor',
    'host',
    'mcp_server',
    'trigger',
    'output',
    'notification_channel',
    'mcp_aggregation',
    'status_event',
    'maintenance_window',
    'settings',
    'plugin',
    'ai_capability',
  ]),
  '对象类型筛选枚举',
);
const CONFIG_VERSION_OBJECT_TYPE = d(
  enumOf(['resource', 'aggregate']),
  '对象类型：resource 资源、aggregate 聚合',
);
const VERSION_NO = d(NUMERIC_ID, '版本号，正整数');
const AGGREGATE_ID_INPUT = d(NUMERIC_ID, '聚合编号，正整数');
const BUDGET_DAYS = d({ type: 'integer', enum: [7, 30, 90] }, '统计窗口天数：7、30 或 90，默认 30');
// prettier-ignore
const BUDGET_REPORT_SCOPE = d(enumOf(['all', 'aggregate', 'model', 'key', 'workbench']), '查询范围：all 全部、aggregate 聚合、model 模型、key 密钥、workbench 工作台角色，默认 all');
const CLIENT_MCP_TARGET_TYPE = d(
  enumOf(['builtin', 'server', 'aggregation']),
  'MCP 端点类型：builtin 内置、server 资源服务器、aggregation 聚合',
);
const CLIENT_MCP_TARGET_ID = d(NUMERIC_ID, '端点编号，正整数（内置端点不传）');

export const TOOL_INPUT_SCHEMAS: Readonly<Record<ToolName, Schema>> = Object.freeze({
  list_resources: obj({
    kind: P.kind,
    model: P.model,
    enabled: P.enabled,
    q: P.q,
    page: P.page,
    pageSize: P.pageSize,
  }),
  get_resource: obj({ id: P.id }, ['id']),
  // 批次 5（裁决 5 / T26-01）：能力入参只留分页——不开放关键词 q（对隐藏列模糊匹配
  // 构成推断通道），AI 模型行在能力出参中排除。
  validate_resource: obj({ page: P.page, pageSize: P.pageSize }),
  // 批次 6（01 §4.1 #1）：入参只收资源编号；审计范围限定规则类资源，出参不含规则原文。
  analyze_mihomo_rules: obj({ id: P.id }, ['id']),
  list_aggregates: obj({
    kind: d(
      enumOf(['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file']),
      '聚合类型筛选',
    ),
    enabled: P.enabled,
    q: P.q,
    page: P.page,
    pageSize: P.pageSize,
  }),
  get_aggregate: obj({ id: P.id }, ['id']),
  list_subscriptions: obj({}),
  get_subscription: obj({ id: P.stringId }, ['id']),
  list_hosts: obj({
    q: P.q,
    group: P.group,
    status: P.status,
    expiry: P.expiry,
    page: P.page,
    pageSize: P.pageSize,
  }),
  list_monitors: obj({ page: P.page, pageSize: P.pageSize }),
  get_access_summary: obj({ range: P.range }),
  get_access_attribution: obj({ id: P.id }, ['id']),
  query_audit_logs: obj({ range: P.auditRange, q: P.q, page: P.page, pageSize: P.pageSize }),
  get_ai_usage: obj({ scope: P.scope, period: P.period, page: P.page, pageSize: P.pageSize }),
  get_traffic_stats: obj({ range: P.trafficRange, tzMinutes: P.tzMinutes }),
  list_check_runs: obj({ type: P.type, status: P.checkStatus, page: P.page, pageSize: P.pageSize }),
  list_status_events: obj({ page: P.page, pageSize: P.pageSize }),
  list_maintenance_windows: obj({}),
  search_knowledge: obj(
    { q: d(str({ minLength: 2, maxLength: 200 }), '检索关键词，最多 200 字符') },
    ['q'],
  ),
  list_triggers: obj({}),
  list_outputs: obj({}),
  diagnose_issue: obj(
    {
      range: FORENSICS_RANGE,
      objectType: FORENSICS_OBJECT_TYPE,
      objectId: FORENSICS_OBJECT_ID,
      subscriptionId: d(SUBSCRIPTION_ID, '订阅标识（对象类型为订阅时使用）'),
      hint: d(
        enumOf([...FORENSICS_FAULT_TYPES]),
        '故障类型提示枚举（仅缩小展示重点，不改变判定逻辑）',
      ),
    },
    ['range'],
  ),
  get_access_errors: obj({ range: FORENSICS_RANGE }),
  get_subscription_checks: obj({
    range: FORENSICS_RANGE,
    subscriptionId: d(SUBSCRIPTION_ID, '订阅标识（省略表示全部订阅）'),
  }),
  get_ai_failure_timeline: obj({
    range: FORENSICS_RANGE,
    aggregateId: d(NUMERIC_ID, '聚合编号（可选）'),
    model: d(str({ maxLength: 120, pattern: '^[A-Za-z0-9_.:-]*$' }), '模型名筛选（可选）'),
  }),
  get_mcp_check_status: obj({
    serverId: d(NUMERIC_ID, 'MCP 服务器编号（可选）'),
    aggregationId: d(NUMERIC_ID, 'MCP 聚合编号（可选）'),
  }),
  get_object_history: obj(
    {
      range: FORENSICS_RANGE,
      objectType: FORENSICS_OBJECT_TYPE,
      objectId: FORENSICS_OBJECT_ID,
      subscriptionId: d(SUBSCRIPTION_ID, '订阅标识（对象类型为订阅时使用）'),
    },
    ['objectType'],
  ),
  get_status_event: obj({ eventId: d(NUMERIC_ID, '状态页事件编号，正整数') }, ['eventId']),
  get_config_changes: obj({
    range: FORENSICS_RANGE,
    objectType: CONFIG_CHANGE_OBJECT_TYPE,
    objectId: FORENSICS_OBJECT_ID,
    subscriptionId: d(SUBSCRIPTION_ID, '订阅标识（对象类型为订阅时使用）'),
  }),
  diff_config_version: obj(
    {
      objectType: CONFIG_VERSION_OBJECT_TYPE,
      id: d(NUMERIC_ID, '对象编号，正整数'),
      fromVersionNo: VERSION_NO,
      toVersionNo: VERSION_NO,
    },
    ['objectType', 'id', 'fromVersionNo', 'toVersionNo'],
  ),
  analyze_config_impact: obj(
    {
      objectType: CONFIG_VERSION_OBJECT_TYPE,
      id: d(NUMERIC_ID, '对象编号，正整数'),
    },
    ['objectType', 'id'],
  ),
  simulate_mihomo_client: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  simulate_tvbox_client: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  simulate_legado_client: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  simulate_ai_gateway_client: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  simulate_mcp_client: obj({ targetType: CLIENT_MCP_TARGET_TYPE, targetId: CLIENT_MCP_TARGET_ID }, [
    'targetType',
  ]),
  drill_subscription_fallback: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  drill_ai_failover: obj({ aggregateId: AGGREGATE_ID_INPUT }, ['aggregateId']),
  drill_notification_retry: obj({ channelId: d(NUMERIC_ID, '渠道编号，正整数') }, ['channelId']),
  analyze_ai_usage: obj({
    days: BUDGET_DAYS,
    aggregateId: d(NUMERIC_ID, '聚合编号，正整数（可选）'),
  }),
  detect_ai_spend_anomaly: obj({ days: BUDGET_DAYS }),
  get_ai_budget_status: obj({ scope: BUDGET_REPORT_SCOPE }),
  list_notification_channels: NOTIFICATION_CHANNEL_TOOL_INPUT_SCHEMA,
});

/** 展开全部工具定义里的属性名（含描述），供 MIN-2 / 卫生测试与分发器校验复用。 */
export function isToolName(value: unknown): value is ToolName {
  return typeof value === 'string' && (TOOL_NAMES as readonly string[]).includes(value);
}

/**
 * 非路由只读特例（M-6 终审修复，Phase 3 批次 1 泛化为集合，单一事实来源）：
 * 进程内只读投影能力——声明为非路由（method='PUT' 伪方法、source='tool'），但语义为只读。
 * 集合 `{ list_triggers, list_outputs }` 全部经本判定；可读性 / 可见性 / 可分发判定对它放行
 * （默认停用 + 指定角色 + 无人值守排除由其余维度约束）。
 * 声明规则两处 / registry 首落库 / dispatcher.assertReadable /
 * conversations.selectAgentCapabilities / getDispatchableCapability 均共用本判定，不得各自复制字面量。
 */
export const READONLY_LIST_TOOL_NAMES: readonly string[] = Object.freeze([
  'list_triggers',
  'list_outputs',
]);

export function isReadonlyListTool(toolName: unknown, risk: unknown, source: unknown): boolean {
  return (
    typeof toolName === 'string' &&
    READONLY_LIST_TOOL_NAMES.includes(toolName) &&
    risk === 'read' &&
    source === 'tool'
  );
}
