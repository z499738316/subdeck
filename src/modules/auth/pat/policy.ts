/*
 * PAT 路由级访问策略（4.7.0，06-decision-02 冻结口径）。
 *
 * 只做纯判定，不依赖 Fastify/DB：
 * - 只读（readonly）：仅 GET/HEAD；其他已注册方法 403（不执行 handler）。
 * - 只读拒绝面（06-decision-03 S-01）：只读 PAT 403，读写 PAT 与 Cookie 会话可用。
 *   用于含费用等敏感聚合数据的只读 GET（AI 成本 CSV 导出）：方法本身是 GET，
 *   不能归入 Cookie-only，也不能沿用“只读 GET 放行”的默认规则。
 * - Cookie-only 高敏面：所有 PAT（含 readwrite）403，仅浏览器 Cookie 会话可用：
 *   备份导出、所有 secrets reveal、所有 token/访问密钥的创建/轮换/删除/物理清除
 *   （MCP、主机、聚合、状态页、PAT 本身，含 PAT purge）、主机安装脚本/离线包/
 *   安装链接/安装命令、改密与 2FA、令牌管理、整包配置明文下载、
 *   含现有访问密钥/订阅令牌的受保护链接、
 *   会携带已存凭据出站的测试/体检/拉取/同步/可用性端点（settings/ai、AI 模型测试与
 *   拉取、上游密钥、通知渠道、MCP check/test-call、书源体检、资源来源同步、资源
 *   可用性）。
 * - MCP 配置面（S-09）：servers/aggregations 的创建/更新/删除、成员写入、tools
 *   读写与内置工具管理面（/api/v1/mcp/tools 及 actions/reset）全部仅 Cookie。tools 读会触发上游 tools/list（已存 header/env 出站或 stdio
 *   spawn），tools 写会先刷新再保存；配置写可改 URL/command/args/env/headers，形成
 *   「PAT 写配置、Cookie 触发外发/执行」的间接路径。列表/详情不返回 env/header/命令
 *   明文（仅计数），保持 PAT 只读可用。
 * - 用已注册路由模板（request.routeOptions.url）精确匹配，覆盖所有方法和子路径；
 *   未注册路径/方法仍走 404/405，不因为策略改成 403。
 * - body/query 才能判定的旁路（聚合/订阅 accessToken 写入、MCP plaintext 导出）
 *   在 handler 内二次断言，见 routes/pat-cookie-only.js。
 */

const READ_METHODS = new Set(['GET', 'HEAD']);
const ALL_METHODS: null = null;

/**
 * 路由模板 → 受限方法集合；`ALL_METHODS` 表示该路由所有方法都仅 Cookie。
 * 模板按“路径形状”归一：参数名与 Fastify 正则约束（如 `:id(^[1-9]...$)`）
 * 都折叠为 `:param`，避免注册端参数名/约束差异导致漏判。
 * 导出供 AI 暴露门禁/启动校验复用（形状归一只此一份，禁止另抄）。
 */
export function routeShape(url: unknown): string {
  if (typeof url !== 'string') return '';
  return url.replace(/:[A-Za-z0-9_]+(?:\([^)]*\))?/g, ':param');
}

const COOKIE_ONLY = new Map<string, Set<string> | null>(
  (
    [
      // 令牌管理与账号安全（purge 为子路径模板，不会自动继承 :id，须单独登记）
      ['/api/v1/settings/access-tokens', ALL_METHODS],
      ['/api/v1/settings/access-tokens/:id', ALL_METHODS],
      ['/api/v1/settings/access-tokens/:id/actions/purge', ALL_METHODS],
      ['/api/v1/settings/password', ALL_METHODS],
      ['/api/v1/settings/2fa', ALL_METHODS],
      ['/api/v1/settings/2fa/setup', ALL_METHODS],
      ['/api/v1/settings/2fa/enable', ALL_METHODS],
      ['/api/v1/settings/2fa/disable', ALL_METHODS],
      // AI 请求采样：配置/样本/清空全部仅 Cookie 会话（含只读 PAT 也不可查看）
      ['/api/v1/ai/sampling/config', ALL_METHODS],
      ['/api/v1/ai/sampling/samples', ALL_METHODS],
      ['/api/v1/ai/sampling/samples/:id', ALL_METHODS],
      ['/api/v1/ai/sampling/clear', ALL_METHODS],
      // 备份导出（含 subdeck.db + secret.key）
      ['/api/v1/settings/backup/export', ALL_METHODS],
      // 自动备份配置/状态/立即备份：可改变含 secret.key 的备份去向（外带通道）
      ['/api/v1/settings/backup/auto', ALL_METHODS],
      ['/api/v1/settings/backup/auto/status', ALL_METHODS],
      ['/api/v1/settings/backup/auto/run', ALL_METHODS],
      // 所有 secrets reveal（批次 5：设置级全局揭示随旧助手下线删除；资源级保留）
      ['/api/v1/resources/:id/secrets/ai-key/reveal', ALL_METHODS],
      ['/api/v1/hosts/:id/secrets/token/reveal', ALL_METHODS],
      ['/api/v1/monitors/:id/secrets/target/reveal', ALL_METHODS],
      ['/api/v1/status-pages/current/secrets/token/reveal', ALL_METHODS],
      // 状态页 token/slug（update 在重新启用时也会轮换 token）
      ['/api/v1/status-pages/current/actions/rotate-token', ALL_METHODS],
      ['/api/v1/status-pages/current/actions/reset-slug', ALL_METHODS],
      ['/api/v1/status-pages/current', new Set(['PUT'])],
      // 主机 token 与安装资产
      ['/api/v1/hosts/:id/actions/rotate-token', ALL_METHODS],
      ['/api/v1/hosts/:id/actions/install-command', ALL_METHODS],
      ['/api/v1/hosts/:id/actions/install-link', ALL_METHODS],
      ['/api/v1/hosts/:id/install-script', ALL_METHODS],
      ['/api/v1/hosts/:id/offline-package', ALL_METHODS],
      // 聚合访问密钥创建/轮换/删除/专属链接（列表与编辑台账仍可 readwrite）
      ['/api/v1/aggregates/:id/keys', new Set(['POST'])],
      ['/api/v1/aggregates/:id/keys/:keyId/rotate', ALL_METHODS],
      ['/api/v1/aggregates/:id/keys/:keyId/link', ALL_METHODS],
      ['/api/v1/aggregates/:id/keys/:keyId', new Set(['DELETE'])],
      // 整包配置明文下载（含默认访问密钥与订阅访问令牌）
      ['/api/v1/aggregates/:id/profile/download', ALL_METHODS],
      // 受保护链接：响应含现有访问密钥/订阅令牌（与 keys/:keyId/link 同口径）
      ['/api/v1/aggregates/:id/links', ALL_METHODS],
      ['/api/v1/subscriptions/:id/actions/create-link', ALL_METHODS],
      // 会携带已存凭据出站的测试/体检端点（S-05：改上游地址 + 测试的外发通道；
      // 批次 5：设置级 ai/test 随旧助手下线删除，工作台 config/test 在 Cookie-only 清单）
      ['/api/v1/ai/models/actions/test', ALL_METHODS],
      ['/api/v1/resources/:id/ai-upstream-keys/:keyId/actions/test', ALL_METHODS],
      ['/api/v1/notification-channels/actions/test', ALL_METHODS],
      ['/api/v1/notification-channels/:id/actions/test', ALL_METHODS],
      ['/api/v1/mcp/servers/:id/actions/check', ALL_METHODS],
      ['/api/v1/mcp/servers/:id/actions/test-call', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id/actions/check', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id/servers/:sid/actions/check', ALL_METHODS],
      ['/api/v1/book-source-checks/:hash/actions/check', ALL_METHODS],
      // S-09：MCP 配置面——PAT 不得写入上游配置，也不得触发 tools 刷新
      // （GET/PUT tools 会 ensure/fetch 上游：已存 header/env 出站或 stdio spawn）。
      // 列表/详情只返回计数，不返回 env/header/命令明文，保持只读 PAT 可用。
      // 内置 MCP 工具管理面（GET/PUT tools 与 reset）：所有 PAT 一律 Cookie-only，
      // 拒绝读取/修改工具开关与触发 tools/list_changed 广播。
      ['/api/v1/mcp/tools', ALL_METHODS],
      ['/api/v1/mcp/tools/actions/reset', ALL_METHODS],
      ['/api/v1/mcp/servers', new Set(['POST'])],
      ['/api/v1/mcp/servers/:id/tools', ALL_METHODS],
      ['/api/v1/mcp/servers/:id', new Set(['PUT', 'DELETE'])],
      ['/api/v1/mcp/aggregations', new Set(['POST'])],
      ['/api/v1/mcp/aggregations/:id/tools', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id', new Set(['PUT', 'DELETE'])],
      ['/api/v1/mcp/aggregations/:id/servers', new Set(['POST'])],
      ['/api/v1/mcp/aggregations/:id/servers/:sid', new Set(['PUT', 'DELETE'])],
      // 06-decision-01：MCP 聚合版本历史/恢复（含只读列表/详情/diff）收紧为 Cookie-only，
      // 避免 PAT 读取成员拓扑或恢复历史 host 改写当前密文凭据的出站目标。
      ['/api/v1/mcp/aggregations/:id/versions', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id/versions/diff', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id/versions/:versionId', ALL_METHODS],
      ['/api/v1/mcp/aggregations/:id/versions/:versionId/actions/restore', ALL_METHODS],
      // 06-decision-03 补修：用已存上游凭据出站的拉取/同步，以及只读 GET 的可用性
      // （策略在 onRequest 判定，早于 body 解析与任何上游请求）。
      ['/api/v1/ai/models/actions/fetch', ALL_METHODS],
      ['/api/v1/resources/:id/actions/sync', ALL_METHODS],
      ['/api/v1/resources/:id/availability', ALL_METHODS],
      // MCP Token 创建/轮换/吊销
      ['/api/v1/mcp/tokens', new Set(['POST'])],
      ['/api/v1/mcp/tokens/:id', new Set(['DELETE'])],
      ['/api/v1/mcp/tokens/:id/actions/rotate', ALL_METHODS],
      ['/api/v1/mcp/servers/:id/tokens', new Set(['POST'])],
      ['/api/v1/mcp/aggregations/:id/tokens', new Set(['POST'])],
      // 插件系统 L2（受控插件宿主与插件管理）：全部操作仅 Cookie 会话
      ['/api/v1/extensions/plugins', ALL_METHODS],
      ['/api/v1/extensions/plugins/preview', ALL_METHODS],
      ['/api/v1/extensions/plugins/check-updates', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/actions/start', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/actions/stop', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/actions/restart', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/actions/enable', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/actions/disable', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/config', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/upgrade', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/rollback', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/settings', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/logs', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/logs/download', ALL_METHODS],
      ['/api/v1/extensions/plugins/:id/ui-token', ALL_METHODS],
      // AI 工作台（Phase 1 批次 1）：本前缀只对管理员登录会话开放，所有 PAT（含
      // readwrite）一律 403；子路径不继承，日后每条新路由在此逐条登记。
      ['/api/v1/ai-workbench/capabilities', ALL_METHODS],
      ['/api/v1/ai-workbench/knowledge/search', ALL_METHODS],
      // AI 工作台（Phase 1 批次 2）：会话/消息（可创建运行）/运行/事件流/工具调用/
      // 中止（可推进运行状态），全部逐条登记，子路径不继承。
      ['/api/v1/ai-workbench/conversations', ALL_METHODS],
      ['/api/v1/ai-workbench/conversations/:id', ALL_METHODS],
      ['/api/v1/ai-workbench/conversations/:id/messages', ALL_METHODS],
      ['/api/v1/ai-workbench/runs', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id/events', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id/tool-calls', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id/stop', ALL_METHODS],
      // AI 工作台（Phase 1 批次 3）：提案（可推进提案状态并触发写执行）/能力覆盖（可重新启用能力）
      // 全部逐条登记，子路径不继承。
      ['/api/v1/ai-workbench/proposals', ALL_METHODS],
      ['/api/v1/ai-workbench/proposals/:id', ALL_METHODS],
      ['/api/v1/ai-workbench/proposals/:id/approve', ALL_METHODS],
      ['/api/v1/ai-workbench/proposals/:id/reject', ALL_METHODS],
      ['/api/v1/ai-workbench/proposals/:id/cancel', ALL_METHODS],
      ['/api/v1/ai-workbench/capabilities/:toolName', ALL_METHODS],
      // AI 工作台（Phase 1 批次 4）：配置读写与连通测试（可改上游地址并携带已存密钥
      // 出站，T23-01/02）与角色名单（工作台自身管理面，T23-03），逐条登记，子路径不继承。
      ['/api/v1/ai-workbench/config', ALL_METHODS],
      ['/api/v1/ai-workbench/config/test', ALL_METHODS],
      ['/api/v1/ai-workbench/roles', ALL_METHODS],
      // Phase 4 批 7：外部 MCP 工具授权管理面（Cookie-only，PAT 含 readwrite 一律 403）。
      ['/api/v1/ai-workbench/external-tools', ALL_METHODS],
      ['/api/v1/ai-workbench/external-tools/grants', ALL_METHODS],
      // Phase 4 批 5：角色管理写入（改名/改提示词/工具/预算/启停）、会话导出、反馈读写。
      ['/api/v1/ai-workbench/roles/:id', ALL_METHODS],
      ['/api/v1/ai-workbench/conversations/:id/export', ALL_METHODS],
      ['/api/v1/ai-workbench/messages/:id/feedback', ALL_METHODS],
      ['/api/v1/ai-workbench/feedback', ALL_METHODS],
      // AI 工作台（Phase 2 批次 1）：触发器只读列表 / 详情（正文含提示词模板与投递配置，
      // 管理面数据），逐条登记，子路径不继承；触发器无独立写端点，写操作一律经提案。
      ['/api/v1/ai-workbench/triggers', ALL_METHODS],
      ['/api/v1/ai-workbench/triggers/:id', ALL_METHODS],
      // Phase 3 批 1：产出只读列表 / 详情（正文、定义与投递配置敏感，逐条登记不继承）。
      ['/api/v1/ai-workbench/outputs', ALL_METHODS],
      ['/api/v1/ai-workbench/outputs/:id', ALL_METHODS],
      // Phase 3 批 2：产出读数与 7 条取证 / 诊断只读路由（子路径不继承，逐条登记）。
      ['/api/v1/ai-workbench/outputs/:id/readings', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/diagnose', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/access-errors', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/subscription-checks', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/ai-failures', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/mcp-checks', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/object-history', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/status-event', ALL_METHODS],
      // Phase 4 批 1：配置时光机与影响分析 3 条只读路由（逐条登记，子路径不继承）。
      ['/api/v1/ai-workbench/forensics/config-changes', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/config-diff', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/config-impact', ALL_METHODS],
      // Phase 4 批 2：虚拟客户端模拟器 5 条只读路由（逐条登记，子路径不继承）。
      ['/api/v1/ai-workbench/forensics/client-mihomo', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/client-tvbox', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/client-legado', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/client-ai-gateway', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/client-mcp', ALL_METHODS],
      // Phase 4 批 3：混沌自检 3 条只读路由（逐条登记，子路径不继承）。
      ['/api/v1/ai-workbench/forensics/chaos-subscription', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/chaos-ai-failover', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/chaos-notification-retry', ALL_METHODS],
      // Phase 4 批 4：AI 预算管家 3 条只读路由（逐条登记，子路径不继承）。
      ['/api/v1/ai-workbench/forensics/ai-usage-analysis', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/ai-spend-anomaly', ALL_METHODS],
      ['/api/v1/ai-workbench/forensics/ai-budget-status', ALL_METHODS],
      // Phase 4 批 6：通知渠道只读窄投影与计划查询 / 整体确认（逐条登记，子路径不继承）。
      ['/api/v1/ai-workbench/forensics/notification-channels', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id/plan', ALL_METHODS],
      ['/api/v1/ai-workbench/runs/:id/plan/approve', ALL_METHODS],
      // 自动运行面板（批次 3，N1 / T-S-01）：无人值守高危控制只对 Cookie 会话开放
      // （读写 PAT 不可开关自动运行 / 调日上限，与启用能力、建触发器、审批同口径）。
      ['/api/v1/settings/automation', new Set(['PUT'])],
    ] as Array<[string, Set<string> | null]>
  ).map(([url, methods]) => [routeShape(url), methods]),
);

export const COOKIE_ONLY_ROUTES = Object.freeze([...COOKIE_ONLY.keys()]);

/**
 * 只读拒绝面：只读 PAT 403，读写 PAT 放行（Cookie 会话不受 PAT 策略约束）。
 * 06-decision-03：AI 成本 CSV 导出含费用聚合数据，按裁决收紧为读写 PAT 可用。
 */
const READONLY_DENIED = new Map<string, Set<string> | null>(
  (
    [['/api/v1/ai/usage/export', new Set(['GET', 'HEAD'])]] as Array<[string, Set<string> | null]>
  ).map(([url, methods]) => [routeShape(url), methods]),
);

export const READONLY_DENIED_ROUTES = Object.freeze([...READONLY_DENIED.keys()]);

type PatAccessDecision =
  { allowed: true } | { allowed: false; status: 403; reason: 'readonly' | 'cookie_only' };

/** 方法统一大写；未知方法按原值参与匹配（非 GET/HEAD 即写方法）。 */
export function normalizeMethod(method: unknown): string {
  return String(method || '').toUpperCase();
}

export function isReadMethod(method: unknown): boolean {
  return READ_METHODS.has(normalizeMethod(method));
}

/** 该路由 + 方法是否只允许 Cookie 会话（所有 PAT 403）。 */
export function isCookieOnlyRoute(routeUrl: unknown, method: unknown): boolean {
  if (typeof routeUrl !== 'string') return false;
  const methods = COOKIE_ONLY.get(routeShape(routeUrl));
  if (methods === undefined) return false;
  if (methods === ALL_METHODS) return true;
  return methods.has(normalizeMethod(method));
}

/** 该路由 + 方法是否拒绝只读 PAT（读写 PAT 与 Cookie 会话放行）。 */
export function isReadonlyDeniedRoute(routeUrl: unknown, method: unknown): boolean {
  if (typeof routeUrl !== 'string') return false;
  const methods = READONLY_DENIED.get(routeShape(routeUrl));
  if (methods === undefined) return false;
  if (methods === ALL_METHODS) return true;
  return methods.has(normalizeMethod(method));
}

/**
 * 评估 PAT 请求是否放行：放行返回 `{ allowed: true }`；拒绝返回
 * `{ allowed: false, status: 403, reason }`，reason 为 readonly 或 cookie_only。
 */
export function evaluatePatAccess({
  permission,
  method,
  routeUrl,
}: {
  permission?: unknown;
  method?: unknown;
  routeUrl?: unknown;
}): PatAccessDecision {
  if (isCookieOnlyRoute(routeUrl, method)) {
    return { allowed: false, status: 403, reason: 'cookie_only' };
  }
  if (permission !== 'readwrite' && isReadonlyDeniedRoute(routeUrl, method)) {
    return { allowed: false, status: 403, reason: 'readonly' };
  }
  if (permission !== 'readwrite' && !isReadMethod(method)) {
    return { allowed: false, status: 403, reason: 'readonly' };
  }
  return { allowed: true };
}
