import { api } from './api.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  formatDateTime,
  timeAgo,
  debounce,
  mountModal,
  toast,
  helpButtonHtml,
  openHelpDialog,
} from './ui.js';
import {
  aiBudgetUsageCardHtml,
  mountAiBudgetUsageCard,
} from './ai-budget.js';

const ACCESS_KIND_LABELS = {
  subscription: '订阅链接',
  rules: '代理规则',
  replacerule: '书源净化规则',
  tocrule: '书源目录规则',
  tvbox: 'TVBox',
  booksource: '书源合集',
  raw: '通用文件',
  ai: 'AI 网关',
  family: '状态页',
};

const ACCESS_KIND_OPTIONS = [
  ['', '全部类型'],
  ['subscription', '订阅链接'],
  ['rules', '代理规则'],
  ['replacerule', '书源净化规则'],
  ['tocrule', '书源目录规则'],
  ['tvbox', 'TVBox'],
  ['booksource', '书源合集'],
  ['ai', 'AI 网关'],
  ['family', '状态页'],
  // 「通用文件」永远排最后（与资源配置页任务 D 的用户意图一致）。
  ['raw', '通用文件'],
];

const KIND_LABELS = {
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
};

const PROTOCOL_LABELS = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

const ACTION_LABELS = {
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
  'ai.chat': 'AI 助手对话',
  'resource.ai_budget_update': '更新 AI 预算',
  'resource.ai_upstream_key_create': '新增上游密钥',
  'resource.ai_upstream_key_update': '更新上游密钥',
  'resource.ai_upstream_key_delete': '吊销上游密钥',
  'aggregate.ai_budget_update': '更新聚合预算',
  'settings.update': '更新系统设置',
  'aggregate.create': '新建聚合',
  'aggregate.update': '更新聚合',
  'aggregate.delete': '删除聚合',
  'aggregate.enable': '启用聚合',
  'aggregate.disable': '停用聚合',
  'mcp.create': '新建 MCP 服务器',
  'mcp.update': '更新 MCP 服务器',
  'mcp.delete': '删除 MCP 服务器',
  'mcp.check': '检查 MCP 服务器',
  'mcp.export': '导出 MCP 配置',
  'mcp.builtin_toggle': '启停内置 MCP',
  'mcp.tools_update': '更新 MCP 工具开关',
  'mcp.token_create': '创建 MCP Token',
  'mcp.token_rotate': '轮换 MCP Token',
  'mcp.token_revoke': '撤销 MCP Token',
  'mcp.call': 'MCP 工具调用',
  'mcp.denied': 'MCP 调用被拒绝',
  'mcp.rate_limited': 'MCP 调用被限流',
  'family.service.create': '新建家庭服务',
  'family.service.update': '更新家庭服务',
  'family.service.delete': '删除家庭服务',
  'family.service.check': '检查家庭服务',
  'family.check_all': '全部检查家庭服务',
  'family.status_page.update': '更新公开状态页',
  'family.status_page.link': '复制状态页链接',
  'family.probe.update': '更新全局探测开关',
  'client.guide_copy': '复制客户端接入信息',
  'client.labels.update': '更新客户端显示名称',
  'subscription.create': '新建代理订阅',
  'subscription.update': '更新代理订阅',
  'subscription.delete': '删除代理订阅',
  'subscription.enable': '启用代理订阅',
  'subscription.disable': '停用代理订阅',
  'subscription.link': '复制订阅链接',
  'subscription.check': '订阅体检',
  'subscription.check_all': '订阅批量体检',
  'resource.restore': '恢复资源版本',
  'resource.sync': '同步资源来源',
  'notification.create': '新建通知渠道',
  'notification.update': '更新通知渠道',
  'notification.delete': '删除通知渠道',
  'notification.enable': '启用通知渠道',
  'notification.disable': '停用通知渠道',
  'notification.test': '测试通知渠道',
  'book_source.check_run': '书源批量体检',
  'book_source.check_cancel': '取消书源体检',
  'book_source.check_single': '书源单个体检',
};

const DETAIL_LABELS = {
  kind: '类型',
  source: '来源',
  bytes: '大小',
  sourceChanged: '来源已更换',
  aiKeyChanged: '更新 AI Key',
  copiedFrom: '复制来源',
  subscriptions: '代理订阅成员',
  fields: '更新字段',
  usernameChanged: '修改账号',
  passwordChanged: '修改密码',
  enabled: '启用状态',
  renamed: '重命名',
  desiredKind: '目标类型',
  model: '模型',
  modelName: '上游模型',
  protocol: '协议',
  // 1.13.0 AI 日志改造新增的 detail 键。
  request_type: '请求类型',
  cache: '缓存 tokens',
  request_id: '请求 ID',
  upstream_request_id: '上游请求 ID',
  upstream_resource: '上游资源',
  error: '错误',
  no_usage_from_upstream: '上游未报告用量',
  // 1.31.0 MCP 审计字段。
  token: 'Token 名称',
  tokenName: 'Token 名称',
  tokenId: 'Token ID',
  tokenPrefix: 'Token 前缀',
  prefix: 'Token 前缀',
  oldPrefix: '旧前缀',
  tool: '工具',
  profile: 'Profile',
  scope: 'Scope',
  status: '状态',
  durationMs: '耗时',
  affectedTokens: '受影响 Token 数',
  affectedTokenCount: '受影响 Token 数',
  categories: '分类变更',
  tools: '工具变更',
  changed: '变更数量',
  version: '工具版本',
  listChangedSent: '已通知客户端',
  reason: '原因',
  retryAfter: '重试等待（秒）',
  plaintext: '是否明文导出',
  servers: '服务器数',
  builtinCount: '内置项数',
  reset: '恢复默认',
};

const REQUEST_TYPE_LABELS = {
  messages: '消息请求',
  chat_completions: 'Chat Completions',
  responses: 'Responses',
  responses_compact: 'Responses Compact',
  count_tokens: 'Token 计数',
};

const ERROR_TYPE_LABELS = {
  upstream_error: '上游错误',
  http_error: '请求错误',
  internal_error: '网关内部错误',
};

const ENDPOINT_TYPE_LABELS = {
  openai: 'Chat Completions',
  'openai-response': 'Responses',
  'openai-response-compact': 'Responses Compact',
  anthropic: 'Anthropic Messages',
};

// 设置字段与审计明细字段共用的中文名。审计抽屉只显示这里的白名单字段。
const FIELD_LABELS = {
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
  sourceAutoUpdate: '自动更新来源',
  sourceInterval: '来源更新间隔',
  accessToken: '访问密钥',
  'ai.protocol': '协议',
  'ai.baseUrl': '接口地址',
  'ai.model': '模型',
  'ai.auth': '鉴权方式',
  'ai.thinkingPolicy': '思考策略',
  'ai.allowPrivate': '允许内网',
  'ai.endpoints': '端点类型',
  'ai.pricing.mode': '计费方式',
  'ai.pricing.expression': '计费表达式',
  'ai.pricing.input': '输入价格',
  'ai.pricing.output': '输出价格',
  'ai.pricing.cacheWrite': '缓存写入价格',
  'ai.pricing.cacheRead': '缓存读取价格',
  'ai.pricing.multiplier': '计费倍率',
  'ai.pricing.configured': '启用计费',
  'ai.apiKey': 'AI 密钥',
  bookSourceHeaders: '书源请求头',
  copiedFrom: '复制来源',
  collection: '组合订阅',
  'config.subscriptions': '代理订阅成员',
  'config.ruleType': '规则子类型',
  'config.behavior': '规则行为',
  'config.format': '输出格式',
  'config.mode': '成员模式',
  'config.healthFilter': '健康过滤',
  'config.modelIds': 'AI 模型成员',
  'config.strategy': '切换策略',
  'config.failover': '故障转移',
  'config.modelWeights': '模型权重',
  'config.sources': 'TVBox 源',
  'config.customResourceIds': '自定义 TVBox 源',
  ruleIds: '规则资源成员',
  'config.resourceIds': '书源成员',
  'options.mixedPort': '混合端口',
  'options.allowLan': '允许局域网',
  'options.ipv6': 'IPv6',
  'options.dns': 'DNS 模式',
  displayName: '显示名称',
  remark: '备注',
  source: '来源类型',
  sourceHost: '来源主机',
  ua: 'User-Agent',
  subUserinfo: '订阅用户信息',
  noCache: '禁用缓存',
  noFlow: '流量信息',
  mergeSources: '合并来源',
  tag: '标签',
  process: '处理链',
  'content.bytes': '内容大小',
  username: '账号',
  password: '密码',
  type: '类型',
  events: '事件订阅',
  allowPrivate: '允许内网',
  target: '目标地址',
  headerName: '鉴权头名称',
  headerValue: '鉴权头值',
  token: 'PushPlus Token',
  signingSecret: '签名密钥',
  configAvailable: '配置可用',
  aiBaseUrl: 'AI 接口地址',
  aiModel: 'AI 模型',
  aiApiKey: 'AI 密钥',
  publicBaseUrl: '公开地址',
  icpNumber: 'ICP 备案号',
  policeNumber: '公安备案号',
  aiThinkingOverride: '思考覆盖',
  aiThinkingMode: '思考模式',
  aiThinkingMinMaxTokens: '思考阈值',
  logRetentionDays: '访问日志保留天数',
  checkAutoEnabled: '订阅自动体检',
  checkIntervalHours: '订阅体检间隔',
  checkFlowThreshold: '订阅流量阈值',
  checkExpireDays: '订阅到期提醒天数',
  bookSourceCheckAutoEnabled: '书源自动体检',
  bookSourceCheckIntervalHours: '书源体检间隔',
  notificationDedupeMinutes: '通知去重分钟数',
  versionRetentionCount: '版本保留数量',
  versionRetentionDays: '版本保留天数',
};

const RANGE_LABELS = {
  '24h': '24 小时',
  '7d': '7 天',
  '30d': '30 天',
  '90d': '90 天',
  all: '全部时间',
};

const view = {
  tab: 'traffic',
  trafficRange: '24h',
  aiRange: '24h',
  accessRange: '7d',
  accessKind: '',
  accessStatus: 'all',
  accessQ: '',
  accessCombo: '',
  accessComboLabel: '',
  accessStream: false,
  accessPage: 1,
  auditRange: '30d',
  auditQ: '',
  auditPage: 1,
  notifyLimit: 20,
  traffic: null,
  ai: null,
  access: null,
  audit: null,
  notify: null,
  keys: { traffic: '', ai: '', access: '', audit: '', notify: '' },
  // AI 渠道 · 模型组合筛选：选项来自当前窗口统计，不新增 API。
  comboOptions: [],
  comboOptionsKey: '',
  aiCombo: '',
  aiComboLabel: '',
  // 按单位用量的独立筛选：只作用于单位卡、估算摘要与单位明细表。
  aiUnitCombo: '',
  aiUnitComboLabel: '',
  loading: false,
  error: '',
  seq: 0,
};
function formatCount(value) {
  const n = Number(value) || 0;
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('zh-CN');
}

function formatDuration(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${n} ms`;
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} s`;
}

function formatPercent(part, total) {
  if (!total) return '0%';
  const value = (part / total) * 100;
  return value < 1 ? `${value.toFixed(1)}%` : `${Math.round(value)}%`;
}

/**
 * 预估费用展示（1.26.0）：未配置与免费严格区分；服务端返回未舍入值，
 * 因此 0 < value 且四舍五入到 2 位为 0 时显示 <¥0.01。总费用与明细共用。
 */
function formatEstimatedCost(value, pricingConfigured) {
  if (pricingConfigured !== true || value === null || value === undefined) {
    return '未配置';
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '未配置';
  if (n === 0) return '¥0.00';
  if (Math.round(n * 100) === 0) return '<¥0.01';
  return `¥${new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)}`;
}

const BILLING_MODE_SHORT = { usage: '按量', per_request: '按次', per_unit: '按单位', expression: '表达式' };
const BILLING_MODE_LABELS = {
  usage: '按量计费',
  per_request: '按次计费',
  per_unit: '按单位计费',
  expression: '表达式计费',
};
const BILLING_MODE_TITLES = {
  usage: '按量：token 费 + 请求附加费',
  per_request: '按次：每条固定价',
  per_unit: '按单位：用量单位 × 单价 × 倍率',
  expression: '表达式：逐条求值汇总',
};

function billingModeShort(mode) {
  return BILLING_MODE_SHORT[mode] || '';
}

function formatCostAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return '¥0.00';
  if (Math.round(n * 100) === 0) return '<¥0.01';
  return `¥${new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)}`;
}

function billingModesOf(channels) {
  const modes = [];
  for (const item of channels) {
    if (item?.billingConfigured !== true && item?.pricingConfigured !== true) continue;
    const mode = item.billingMode;
    if (BILLING_MODE_SHORT[mode] && !modes.includes(mode)) modes.push(mode);
  }
  return modes;
}

function holidayDataLine(ai) {
  const rows = Array.isArray(ai?.holidayData) ? ai.holidayData : [];
  if (!rows.length) return '';
  const parts = rows.map((row) => {
    const label =
      row.source === 'manual'
        ? '手动覆盖'
        : row.source === 'remote'
          ? '远程'
          : row.source === 'builtin'
            ? '内置'
            : '未获取';
    return `${row.year} ${label}`;
  });
  const weekday = rows.some((row) => row.source !== 'manual' && row.source !== 'remote' && row.source !== 'builtin')
    ? '（按周一至周五）'
    : '';
  return `<p class="logs-hint holiday-data-hint" data-testid="stats-holiday-data">节假日数据：${escapeHtml(
    parts.join(' · ')
  )}${weekday}</p>`;
}

function totalCostView(ai, channels) {
  const priced = channels.filter(
    (item) => item?.billingConfigured === true || item?.pricingConfigured === true
  );
  const costRaw = ai?.estimatedCost;
  const hasCost = costRaw !== null && costRaw !== undefined && Number.isFinite(Number(costRaw));
  const modes = billingModesOf(channels);
  const modeText = modes.length === 1
    ? BILLING_MODE_SHORT[modes[0]]
    : modes.length > 1
      ? '混合计费'
      : '';
  let state = ai?.costStatus;
  if (!['unconfigured', 'free', 'estimated', 'partial', 'error'].includes(state)) {
    const hasError = priced.some((item) => item.costStatus === 'error');
    const partial = Boolean(ai?.costPartial) || priced.some((item) => item.costPartial);
    if (!priced.length) state = 'unconfigured';
    else if (!hasCost && hasError) state = 'error';
    else if (partial) state = 'partial';
    else if (Number(costRaw) === 0) state = 'free';
    else state = hasCost ? 'estimated' : 'unconfigured';
  }
  if (state === 'error' && hasCost) state = 'partial';
  if (state !== 'error' && hasCost && Number(costRaw) === 0 && state !== 'partial') state = 'free';
  if (!priced.length) state = 'unconfigured';

  const amountText =
    state === 'unconfigured'
      ? '未配置'
      : state === 'error'
        ? '求值失败'
        : formatCostAmount(costRaw);
  let statusText = modeText;
  if (state === 'partial') statusText = modeText ? `${modeText} · 部分估算` : '部分估算';
  else if (state === 'error') statusText = modeText ? `${modeText} · 求值失败` : '求值失败';
  else if (state === 'free') statusText = modeText ? `${modeText} · 免费` : '免费';
  else if (state === 'unconfigured') statusText = '';

  const evaluated = priced.reduce(
    (sum, item) => sum + (Number(item.costEvaluatedRequests) || 0),
    0
  );
  const total = priced.reduce((sum, item) => sum + (Number(item.costTotalRequests) || 0), 0);
  const expressionErrors = priced.reduce(
    (sum, item) => sum + (Number(item.expressionErrorRequests) || 0),
    0
  );
  const unconfigured = channels.length > priced.length;
  const unattributed = Number(ai?.unattributedRequests) || 0;
  const missingYears = Array.isArray(ai?.holidayDataMissingYears)
    ? ai.holidayDataMissingYears
    : [];
  const meta = [];
  if (state === 'unconfigured') {
    meta.push('在「AI 模型 → 计费」中启用后显示预估');
  } else if (state === 'error') {
    meta.push(
      expressionErrors
        ? `有 ${formatCount(expressionErrors)} 条表达式求值失败，未计入总计`
        : '有表达式求值失败，未计入总计'
    );
  } else {
    if (modeText) {
      const modeLine = modes.length > 1
        ? '混合计费 · 各渠道按各自模式估算'
        : modes[0] === 'per_request'
          ? '按次 · 计费请求数 × 每次价，不乘倍率'
          : modes[0] === 'per_unit'
            ? '按单位 · 用量单位 × 单价 × 倍率（未知费用不计入总计）'
            : modes[0] === 'expression'
              ? '表达式 · 逐条请求求值后汇总'
              : '按量 · 按当前价格估算（token 费 + 请求附加费）× 倍率';
      meta.push(modeLine);
    }
    meta.push('按当前配置估算，不代表上游账单');
    if (state === 'partial') {
      meta.push(
        `部分估算：最近 ${formatCount(evaluated)} / 共 ${formatCount(
          total
        )} 条已求值，实际费用可能更高；总计为下限`
      );
    }
    if (expressionErrors) meta.push(`有 ${formatCount(expressionErrors)} 条表达式求值失败，未计入总计`);
  }
  if (missingYears.length) {
    meta.push(
      `${missingYears.join('、')} 年节假日数据缺失，已按非节假日/周一至周五处理`
    );
  }
  if (unattributed) meta.push(`未归属渠道的 ${formatCount(unattributed)} 次请求未计入总费用`);
  if (unconfigured) meta.push('仅含可归属且已配置计费的渠道');

  const aria = `总预估费用 ${amountText}${
    statusText ? `，${statusText.replace(/\s*·\s*/g, '，')}` : ''
  }；按当前配置估算，不代表上游账单`;
  return {
    state,
    amountText,
    statusText,
    metaHtml: meta.map((line) => `<small>${escapeHtml(line)}</small>`).join(''),
    aria,
  };
}

function channelModeChip(item) {
  if (!item?.billingMode || !BILLING_MODE_SHORT[item.billingMode]) return '';
  if (item.billingConfigured !== true && item.pricingConfigured !== true) return '';
  const label = BILLING_MODE_SHORT[item.billingMode];
  return `<span class="ai-mode-chip" title="计费方式：${escapeHtml(label)}">${escapeHtml(
    label
  )}</span>`;
}

function channelCostHtml(item) {
  const status = item?.costStatus;
  const unknown = Math.max(0, Number(item?.costUnknownRequests) || 0);
  const estimated = Math.max(
    0,
    Number(item?.units?.estimatedRequests ?? item?.estimatedRequests) || 0
  );
  const unknownFlag = unknown
    ? `<span class="ai-cost-flag danger" title="无法取得用量，不计入费用预算">未知 ${formatCount(
        unknown
      )}</span>`
    : '';
  const estimatedFlag = estimated
    ? `<span class="ai-cost-flag warn" title="上游未返回精确用量，按估算值计入预算">估算 ${formatCount(
        estimated
      )}</span>`
    : '';
  if (status === 'unconfigured') {
    return '<span class="logs-muted">未配置</span>';
  }
  if (status === 'error') {
    if (unknown > 0 && item?.estimatedCost === null) {
      return `<span class="ai-cost-cell-value danger">未知</span>${unknownFlag}<small class="ai-cost-sub">未知费用不计入预算</small>`;
    }
    return `<span class="ai-cost-cell-value danger">求值失败</span><small class="ai-cost-sub">${
      item.costMessage && item.costMessage.includes('表达式')
        ? '请检查表达式'
        : `${formatCount(item.expressionErrorRequests)} 条；未计入总计`
    }</small>`;
  }
  const amount = formatCostAmount(item.estimatedCost);
  if (status === 'partial') {
    return `<span class="ai-cost-cell-value">${escapeHtml(
      amount
    )}</span> ${unknownFlag}${estimatedFlag}<small class="ai-cost-sub">最近 ${formatCount(
      item.costEvaluatedRequests
    )} / 共 ${formatCount(item.costTotalRequests)} 条</small>`;
  }
  const free = Number(item.estimatedCost) === 0;
  return `<span class="ai-cost-cell-value">${escapeHtml(amount)}</span>${
    free ? ' <span class="ai-cost-flag success">免费</span>' : ''
  }${estimatedFlag ? ` ${estimatedFlag}` : ''}${unknownFlag ? ` ${unknownFlag}` : ''}`;
}

function channelCostTitle(item) {
  return BILLING_MODE_TITLES[item?.billingMode] || '按当前配置估算';
}

function rangeButtons(scope, current) {
  return `
    <div class="range-switch" role="group" aria-label="时间范围">
      ${['24h', '7d', '30d']
        .map(
          (range) => `
        <button type="button" class="range-btn ${current === range ? 'active' : ''}"
          data-range="${range}" data-scope="${scope}"
          aria-pressed="${current === range}">${RANGE_LABELS[range]}</button>`
        )
        .join('')}
    </div>`;
}

function loadingHtml() {
  return `<div class="logs-loading"><span class="agg-spinner"></span>正在读取日志…</div>`;
}

function errorHtml(message) {
  return `
    <div class="logs-empty">
      <div class="logs-empty-icon">${icon('alert', 24)}</div>
      <h2>加载失败</h2>
      <p>${escapeHtml(message || '请稍后重试')}</p>
      <button type="button" class="btn ghost" data-retry>${icon('refresh', 15)}<span>重试</span></button>
    </div>`;
}

function niceMax(value) {
  const n = Number(value) || 0;
  if (n <= 4) return 4;
  const exponent = Math.floor(Math.log10(n));
  const base = 10 ** exponent;
  const normalized = n / base;
  const step =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 4 ? 4 : normalized <= 6 ? 6 : normalized <= 8 ? 8 : 10;
  return step * base;
}

function showAxisLabel(index, total) {
  if (index === 0 || index === total - 1) return true;
  return index % Math.ceil(total / 6) === 0;
}

/**
 * 通用柱状图（1.13.1 抽成可复用片段）：柱高取 valueKey，悬停文案可由 tip
 * 自定义，数据表由调用方传入。表头/总计留给外层卡片。
 */
function chartFigureHtml(series, valueKey, { title, format, tip, tableHtml, columnKey }) {
  const maxValue = Math.max(0, ...series.map((point) => Number(point[valueKey]) || 0));
  const scaleMax = niceMax(maxValue);
  const ticks = [scaleMax, scaleMax / 2, 0];

  const columns = series
    .map((point) => {
      const value = Number(point[valueKey]) || 0;
      const height = value > 0 ? Math.max(1.5, (value / scaleMax) * 100) : 0;
      const tipText = tip ? tip(point, value) : `${point.label} · ${format(value)}`;
      const vizKey = columnKey ? columnKey(point) : '';
      return `
        <button type="button" class="viz-col" data-tip="${escapeHtml(tipText)}"
          ${vizKey ? `data-viz-key="${escapeHtml(vizKey)}"` : ''}
          aria-label="${escapeHtml(`${point.label}，${title} ${format(value)}`)}">
          <span class="viz-bar" style="height:${height.toFixed(2)}%"></span>
        </button>`;
    })
    .join('');

  const axis = series
    .map(
      (point, index) =>
        `<span>${showAxisLabel(index, series.length) ? escapeHtml(point.label) : ''}</span>`
    )
    .join('');

  return `
      <figure class="viz">
        <div class="viz-frame">
          <div class="viz-y" aria-hidden="true">
            ${ticks.map((tick) => `<span>${valueKey === 'bytes' ? formatBytes(Math.round(tick)) : formatCount(tick)}</span>`).join('')}
          </div>
          <div class="viz-body">
            <div class="viz-grid" aria-hidden="true"><i></i><i></i><i></i></div>
            <div class="viz-cols">${columns}</div>
          </div>
        </div>
        <div class="viz-x" aria-hidden="true">${axis}</div>
        <details class="viz-data">
          <summary>查看数据表</summary>
          <div class="viz-data-scroll">
            ${tableHtml}
          </div>
        </details>
      </figure>`;
}

function chartHtml(series, valueKey, { title, description, format, totalLabel }) {
  const rows = series
    .map(
      (point) => `
      <tr>
        <td>${escapeHtml(point.label)}</td>
        <td class="num">${formatCount(point.requests)}</td>
        <td class="num">${formatBytes(point.bytes)}</td>
        <td class="num">${formatCount(point.errors)}</td>
      </tr>`
    )
    .join('');
  const tableHtml = `
            <table>
              <thead><tr><th>时间</th><th class="num">请求</th><th class="num">流量</th><th class="num">失败</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>`;

  return `
    <article class="logs-card viz-card">
      <header class="logs-card-head">
        <div>
          <h2>${escapeHtml(title)}</h2>
          <p>${escapeHtml(description)}</p>
        </div>
        <span class="viz-total">${escapeHtml(totalLabel)}</span>
      </header>
      ${chartFigureHtml(series, valueKey, { title, format, tableHtml })}
    </article>`;
}

function accessKindTag(kind) {
  return `<span class="logs-kind" data-kind="${escapeHtml(kind)}">${escapeHtml(ACCESS_KIND_LABELS[kind] || kind || '未知')}</span>`;
}

function statusTag(status) {
  const code = Number(status) || 0;
  const cls = code >= 400 ? 'error' : 'ok';
  return `<span class="logs-status ${cls}">${code || '—'}</span>`;
}

function targetCell(row) {
  const name = row.targetName || '未识别目标';
  const meta = [];
  const path = row.path || (row.slug ? `/${row.slug}` : '');
  if (path) meta.push(path);
  // AI 网关的 variant 就是路径末尾的接口，避免同一信息显示两次。
  if (row.variant && !path.endsWith(row.variant)) meta.push(row.variant);
  if (row.detail?.modelName) meta.push(row.detail.modelName);
  if (row.detail?.model) meta.push(row.detail.model);
  const protocol = row.detail?.protocol
    ? PROTOCOL_LABELS[row.detail.protocol] || row.detail.protocol
    : '';
  // 模型名称通常已经写明提供方（例如“备用模型 · OpenAI”），不再重复协议。
  if (protocol && !meta.some((part) => part.toLowerCase().includes(protocol.toLowerCase()))) {
    meta.push(protocol);
  }
  return `
    <div class="logs-target">
      <strong>${escapeHtml(name)}</strong>
      ${meta.length ? `<small>${meta.map((part) => escapeHtml(part)).join(' · ')}</small>` : ''}
    </div>`;
}

function sourceCell(ip, userAgent) {
  return `
    <div class="logs-source">
      <span>${escapeHtml(ip || '—')}</span>
      ${userAgent ? `<small title="${escapeHtml(userAgent)}">${escapeHtml(userAgent)}</small>` : ''}
    </div>`;
}

function formatTokens(value) {
  return (Number(value) || 0).toLocaleString('zh-CN');
}

/**
 * 访问日志「摘要」列（1.13.0）：
 * - ai 行：模型名（上游实际模型不同时追加 → 实际模型）· ↓input ↑output tokens ·
 *   流式/非流式 · 首字耗时；失败行加错误类型徽标，count_tokens / 本地估算加标注；
 * - subscription / rules / tvbox 行：slug + variant；
 * - raw 行：detail 来源（有则显示）。
 * 老数据（model=''、tokens=0、无 detail 指标）渲染 '—'，不得报错。
 */
function summaryCell(row) {
  if (row.kind === 'ai') {
    const model = row.model || row.detail?.model || '';
    const upstream = row.upstreamModel || '';
    const hasMetrics = Boolean(
      model || row.inputTokens || row.outputTokens || row.firstByteMs || row.detail?.request_type
    );
    if (!hasMetrics) return '<span class="logs-muted">—</span>';
    const badges = [];
    const requestType = row.detail?.request_type;
    if (requestType && requestType !== 'messages') {
      badges.push(
        `<span class="summary-badge">${escapeHtml(REQUEST_TYPE_LABELS[requestType] || requestType)}</span>`
      );
    }
    badges.push(
      `<span class="summary-badge">${row.isStream ? '流式' : '非流式'}</span>`
    );
    const error = row.detail?.error;
    if (error && error.type) {
      const code = error.status_code ? ` ${escapeHtml(String(error.status_code))}` : '';
      badges.push(
        `<span class="summary-badge error">${escapeHtml(ERROR_TYPE_LABELS[error.type] || error.type)}${code}</span>`
      );
    }
    if (row.detail?.no_usage_from_upstream) {
      badges.push('<span class="summary-badge">本地估算</span>');
    }
    const meta = [];
    if (row.inputTokens || row.outputTokens) {
      meta.push(`↓${formatTokens(row.inputTokens)} ↑${formatTokens(row.outputTokens)} tokens`);
    }
    if (row.firstByteMs > 0) meta.push(`首字 ${formatDuration(row.firstByteMs)}`);
    const label = upstream && upstream !== model ? `${model} → ${upstream}` : model;
    return `
      <div class="logs-summary">
        ${model ? `<strong title="${escapeHtml(label)}">${escapeHtml(label)}</strong>` : ''}
        ${meta.length ? `<small>${escapeHtml(meta.join(' · '))}</small>` : ''}
        <span class="summary-badges">${badges.join('')}</span>
      </div>`;
  }
  if (row.kind === 'raw') {
    const source = row.detail?.source;
    if (!source) return '<span class="logs-muted">—</span>';
    return `<span class="logs-muted">${escapeHtml(source === 'remote' ? '第三方链接' : '手动填写')}</span>`;
  }
  const parts = [];
  if (row.slug) parts.push(row.slug);
  if (row.variant) parts.push(row.variant);
  return parts.length
    ? `<span class="logs-muted">${escapeHtml(parts.join(' · '))}</span>`
    : '<span class="logs-muted">—</span>';
}

/**
 * AI Token 消耗趋势（1.30.0 第 16 组）：柱高 = 每个时间桶的
 * 「输入（非缓存）+ 输出 + 缓存读取 + 缓存写入」，与「Token 总量」卡片一致。
 * 悬停与数据表拆分四项；缓存读取 / 写入单列，不重复计入输入。
 * 窗口内没有 token 消耗时返回空串，不占版面；仅缓存窗口 total > 0 仍渲染。
 */
function tokenChartHtml(ai) {
  const series = ai?.series;
  if (!Array.isArray(series) || !series.length) return '';
  const total = series.reduce((sum, point) => sum + (Number(point.total) || 0), 0);
  if (!total) return '';
  const rows = series
    .map(
      (point) => `
      <tr>
        <td>${escapeHtml(point.label)}</td>
        <td class="num">${formatCount(point.input)}</td>
        <td class="num">${formatCount(point.output)}</td>
        <td class="num">${formatCount(point.cacheRead)}</td>
        <td class="num">${formatCount(point.cacheWrite)}</td>
        <td class="num">${formatCount(point.total)}</td>
      </tr>`
    )
    .join('');
  const tableHtml = `
            <table data-testid="ai-token-trend-table">
              <caption class="sr-only">Token 消耗趋势数据表：时间、输入（非缓存）、输出、缓存读取、缓存写入、合计</caption>
              <thead><tr><th scope="col">时间</th><th scope="col" class="num">输入（非缓存）</th><th scope="col" class="num">输出</th><th scope="col" class="num">缓存读取</th><th scope="col" class="num">缓存写入</th><th scope="col" class="num">合计</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>`;
  return chartFigureHtml(series, 'total', {
    title: 'Token 消耗',
    format: (value) => `${formatCount(value)} tokens`,
    tip: (point) =>
      `${point.label} · 合计 ${formatCount(point.total)}\n` +
      `输入（非缓存）${formatCount(point.input)} · 输出 ${formatCount(point.output)}\n` +
      `缓存读取 ${formatCount(point.cacheRead)} · 缓存写入 ${formatCount(point.cacheWrite)}`,
    tableHtml,
    columnKey: (point) => point.label,
  });
}

/**
 * 「渠道 · 模型」组合筛选的编码：值放进 <option>，key 用 none 代表
 * 未记录渠道；解析时再还原成 API 参数。选项由当前统计窗口的实际组合生成，
 * 已选但不在新窗口的组合由调用方补回，避免回显丢失。
 */
function comboValue(channelKey, model) {
  return JSON.stringify([channelKey || 'none', model || '']);
}

function parseCombo(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const key = String(parsed[0] || 'none');
    return {
      channelKey: key === 'none' ? '' : key,
      model: String(parsed[1] || ''),
    };
  } catch {
    return null;
  }
}

function comboText(item) {
  return `${item.channel || '未记录渠道'} · ${item.model || '（未记录模型）'}`;
}

function comboOptionsFor(items, selected, selectedLabel) {
  const options = [['', '全部渠道 · 全部模型']];
  const seen = new Set();
  for (const item of items) {
    const value = comboValue(item.channelKey, item.model);
    if (seen.has(value)) continue;
    seen.add(value);
    options.push([value, comboText(item)]);
  }
  if (selected && !seen.has(selected)) {
    options.push([selected, selectedLabel || '已选组合']);
  }
  return options;
}

function channelQueryForKey(key) {
  if (!key) return { channel: '__none__' };
  if (key.startsWith('id:')) return { resource_id: key.slice(3) };
  if (key.startsWith('slug:')) return { resource_slug: key.slice(5) };
  if (key.startsWith('hist:')) return { channel: key.slice(5) };
  return {};
}

/**
 * 单张 token 卡的精确值：data-value / title / aria-label 保留完整整数，
 * 可见值沿用 formatCount；≥10,000 时追加 sr-only 精确值，保证不省略。
 */
function aiTokenValueParts(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return {
    value: n,
    display: formatCount(n),
    exact: formatTokens(n),
    srSuffix: n >= 10_000 ? `<span class="sr-only">（精确值 ${formatTokens(n)}）</span>` : '',
  };
}

function aiTokenCardHtml({
  token,
  testid,
  label,
  value,
  glyph,
  glyphClass = '',
  desc1,
  desc2 = '',
  title,
  isTotal = false,
}) {
  const parts = aiTokenValueParts(value);
  const labelId = `ai-token-card-${token}-label`;
  const descId = `ai-token-card-${token}-desc`;
  return `
      <div class="logs-stat ai-token-card${isTotal ? ' is-total' : ''}"
        data-token="${token}" data-testid="${testid}" role="group"
        aria-labelledby="${labelId}" aria-describedby="${descId}">
        <span class="logs-stat-label ai-token-label" id="${labelId}">
          <span class="ai-token-glyph ${glyphClass}" aria-hidden="true">${glyph}</span>
          ${label}
        </span>
        <div class="ai-token-value-row">
          <strong class="logs-stat-value ai-token-value" data-value="${parts.value}"
            title="${escapeHtml(`${title}精确值：${parts.exact} tokens`)}"
            aria-label="${escapeHtml(`${label} ${parts.exact} tokens，精确值 ${parts.exact}`)}">${parts.display}${parts.srSuffix}</strong>
          <span class="ai-token-unit" aria-hidden="true">tokens</span>
        </div>
        <small class="ai-token-desc" id="${descId}">${desc1}</small>
        ${desc2 ? `<small class="ai-token-desc">${desc2}</small>` : ''}
      </div>`;
}

/**
 * Token 五卡（1.30.0 第 16 组）：总量 / 输入（非缓存）/ 输出 / 缓存读取 /
 * 缓存写入。数字唯一来源是服务端 ai.tokens.total / billableInput / output /
 * cacheRead / cacheWrite，前端不得用原始 input 重算总量。
 */
function aiTokenCardsHtml(tokens) {
  const tokenTotal = Math.max(0, Number(tokens?.total) || 0);
  const tokenInput = Math.max(0, Number(tokens?.billableInput) || 0);
  const tokenOutput = Math.max(0, Number(tokens?.output) || 0);
  const tokenCacheRead = Math.max(0, Number(tokens?.cacheRead) || 0);
  const tokenCacheWrite = Math.max(0, Number(tokens?.cacheWrite) || 0);
  const cards = [
    aiTokenCardHtml({
      token: 'total',
      testid: 'ai-token-total',
      label: 'Token 总量',
      value: tokenTotal,
      glyph: 'Σ',
      glyphClass: 'is-total',
      desc1: '= 输入 + 输出 + 缓存读取 + 缓存写入',
      desc2: '规模统计，不代表费用',
      title: 'Token 总量 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入。仅反映规模，不代表费用。',
      isTotal: true,
    }),
    aiTokenCardHtml({
      token: 'input',
      testid: 'ai-token-input',
      label: '输入',
      value: tokenInput,
      glyph: icon('arrowDown', 12),
      glyphClass: 'is-input',
      desc1: '非缓存输入',
      desc2: 'OpenAI 已扣除缓存命中',
      title: '非缓存输入 token。Anthropic input_tokens 不含缓存；OpenAI 原始输入含缓存命中，展示时已扣除。',
    }),
    aiTokenCardHtml({
      token: 'output',
      testid: 'ai-token-output',
      label: '输出',
      value: tokenOutput,
      glyph: icon('arrowUp', 12),
      glyphClass: 'is-output',
      desc1: '上游 output_tokens',
      title: '上游返回的 output_tokens。',
    }),
    aiTokenCardHtml({
      token: 'cacheRead',
      testid: 'ai-token-cache-read',
      label: '缓存读取',
      value: tokenCacheRead,
      glyph: icon('download', 12),
      glyphClass: 'is-cache-read',
      desc1: 'cache_read / cached_tokens',
      desc2: '不计入输入',
      title: 'Anthropic cache_read_input_tokens 或 OpenAI cached_tokens；单独统计，不重复计入输入。',
    }),
    aiTokenCardHtml({
      token: 'cacheWrite',
      testid: 'ai-token-cache-write',
      label: '缓存写入',
      value: tokenCacheWrite,
      glyph: icon('upload', 12),
      glyphClass: 'is-cache-write',
      desc1: 'cache_creation',
      desc2: 'OpenAI 恒为 0',
      title: 'Anthropic cache_creation_input_tokens；OpenAI 不上报，按 0 计。',
    }),
  ];
  return { tokenTotal, cards };
}

/**
 * Token 口径说明（1.30.1）：公式 + 6 条口径，默认收进「Token 口径说明」弹层。
 * 文本与 02-ui §4.2 逐字一致；只做呈现搬移，不改变统计口径。
 */
export function aiTokenHelpHtml() {
  return `<div class="ai-token-notes" id="ai-token-notes" data-testid="ai-token-notes">
    <p class="ai-token-formula" data-testid="ai-token-formula">Token 总量 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入</p>
    <ul>
      <li>输入：Anthropic 的 input_tokens 不含缓存；OpenAI 的原始输入包含缓存命中，展示时已扣除。</li>
      <li>缓存读取：Anthropic cache_read_input_tokens / OpenAI cached_tokens；单列统计，不重复计入输入。</li>
      <li>缓存写入：Anthropic cache_creation_input_tokens；OpenAI 不上报，按 0 计。</li>
      <li>总量只反映规模，不代表费用；不同 token 类型单价不同，费用见「总预估费用」。</li>
      <li>历史记录未采集缓存明细时按 0 展示，不代表上游一定未使用缓存。</li>
      <li>Token 统计不含 count_tokens 请求，调用次数包含。</li>
    </ul>
  </div>`;
}

/**
 * 渠道 · 模型明细行（10 列，1.30.0 第 16 组）：输入主值为非缓存输入，
 * 原始输入放小字；OpenAI 行按「原始输入 = 输入 + 缓存读」给出等式；
 * 缓存读取 / 写入单列两行，桌面直接可见。
 */
function aiGroupsRowsHtml(shown) {
  if (!shown.length) {
    return '<tr><td colspan="10" class="logs-table-empty">没有符合筛选的渠道与模型组合。</td></tr>';
  }
  return shown
    .map((item) => {
      const rawInput = Math.max(0, Number(item.inputTokens) || 0);
      const billableInput = Math.max(0, Number(item.billableInputTokens) || 0);
      const cacheRead = Math.max(0, Number(item.cacheReadTokens) || 0);
      const cacheWrite = Math.max(0, Number(item.cacheWriteTokens) || 0);
      const equation =
        rawInput > billableInput && rawInput === billableInput + cacheRead
          ? ` = 输入 ${formatCount(billableInput)} + 缓存读 ${formatCount(cacheRead)}`
          : '';
      return `
      <tr data-channel-key="${escapeHtml(item.channelKey || '')}" data-model="${escapeHtml(item.model || '')}">
        <td data-label="渠道"><strong class="ai-channel ${item.channel ? '' : 'ai-channel-missing'}">${escapeHtml(item.channel || '—')}</strong>${channelModeChip(item)}</td>
        <td data-label="模型"><span class="${item.model ? '' : 'logs-muted'}">${escapeHtml(item.model || '（未记录）')}</span></td>
        <td class="num" data-label="请求">${formatCount(item.requests)}</td>
        <td class="num" data-label="输入（非缓存）"><span>${formatCount(billableInput)}</span><small class="ai-billable-input ai-raw-input">原始输入 ${formatCount(rawInput)}${equation}</small></td>
        <td class="num" data-label="输出">${formatCount(item.outputTokens)}</td>
        <td class="num ai-cache-cell" data-label="缓存读取 / 写入"><span class="ai-cache-pair"><span class="ai-cache-read">读 ${formatCount(cacheRead)}</span><span class="ai-cache-write">写 ${formatCount(cacheWrite)}</span></span></td>
        <td class="num ai-cost-cell" data-label="预估费用" title="${escapeHtml(channelCostTitle(item))}">${channelCostHtml(item)}</td>
        <td class="num" data-label="失败">${item.errors ? `<span class="logs-status error">${formatCount(item.errors)}</span>` : '<span class="logs-muted">0</span>'}</td>
        <td class="num logs-nowrap" data-label="平均首字">${item.avgFirstByteMs ? formatDuration(item.avgFirstByteMs) : '—'}</td>
        <td class="num" data-label="流式">${formatPercent(item.streamRequests, item.requests)}</td>
      </tr>`;
    })
    .join('');
}

function aiGroupsSelection(ai) {
  const channels = Array.isArray(ai?.channels) ? ai.channels : [];
  /*
   * AI 消耗筛选严格来自当前窗口的可归属分组：不补幽灵选项。
   * 已选组合消失（切时间范围、资源被删）时回退到「全部渠道 · 全部模型」。
   */
  let selectedCombo = parseCombo(view.aiCombo);
  if (
    selectedCombo &&
    !channels.some(
      (item) => comboValue(item.channelKey, item.model) === view.aiCombo
    )
  ) {
    view.aiCombo = '';
    view.aiComboLabel = '';
    selectedCombo = null;
  }
  const filtered = selectedCombo
    ? channels.filter(
        (item) =>
          (item.channelKey || '') === selectedCombo.channelKey &&
          (item.model || '') === selectedCombo.model
      )
    : channels;
  return { channels, selectedCombo, filtered, shown: filtered.slice(0, 12) };
}

function aiGroupsCountText({ channels, selectedCombo, filtered }) {
  return selectedCombo
    ? `筛选后 ${formatCount(filtered.length)} / ${formatCount(channels.length)} 组`
    : `${formatCount(channels.length)} 组`;
}

function aiGroupsFootnotesHtml(ai, selectedCombo) {
  const channels = Array.isArray(ai?.channels) ? ai.channels : [];
  const unattributed = Number(ai?.unattributedRequests) || 0;
  let html = '';
  if (!selectedCombo && channels.length > 12) {
    html += `<p class="logs-footnote ai-groups-hint">仅显示前 12 组，共 ${formatCount(channels.length)} 组；总预估费用按全部 ${formatCount(channels.length)} 组计算。</p>`;
  }
  if (channels.length > 0 && unattributed > 0) {
    html += `<p class="logs-footnote ai-groups-hidden-note">未归属渠道的 ${formatCount(unattributed)} 次请求未在明细展示；调用与 Token 总量仍包含它们。</p>`;
  }
  if (selectedCombo) {
    html +=
      '<p class="logs-footnote ai-filter-scope-note" data-ai-filter-note>筛选只影响本表；上方卡片与趋势仍为全部渠道合计。</p>';
  }
  return html;
}

/* ------------------------------------------------------------------ */
/* 按单位用量（非对话模型，P2）                                        */
/* ------------------------------------------------------------------ */

const AI_UNIT_METRICS = [
  ['characters', '字符', '字符'],
  ['audioSeconds', '音频秒', '秒'],
  ['images', '图片', '张'],
  ['videoSeconds', '视频秒', '秒'],
];
const AI_TYPE_SHORT = {
  chat: '对话',
  embedding: '向量',
  rerank: '重排',
  tts: '语音合成',
  asr: '语音识别',
  image: '图像',
  video: '视频',
  moderation: '审核',
};

function aiTypeBadgeHtml(modelType) {
  const type = String(modelType || 'chat');
  return `<span class="ai-type-badge" data-ai-model-type="${escapeHtml(type)}"><i aria-hidden="true"></i>${escapeHtml(
    AI_TYPE_SHORT[type] || type
  )}</span>`;
}

function channelHasNonChatUsage(item) {
  const type = String(item?.modelType || '');
  return Boolean(type) && type !== 'chat';
}

function aiUnitSelection(ai) {
  const channels = Array.isArray(ai?.channels) ? ai.channels : [];
  const candidates = channels.filter(channelHasNonChatUsage);
  let selectedCombo = parseCombo(view.aiUnitCombo);
  if (
    selectedCombo &&
    !candidates.some((item) => comboValue(item.channelKey, item.model) === view.aiUnitCombo)
  ) {
    view.aiUnitCombo = '';
    view.aiUnitComboLabel = '';
    selectedCombo = null;
  }
  const filtered = selectedCombo
    ? candidates.filter(
        (item) =>
          (item.channelKey || '') === selectedCombo.channelKey &&
          (item.model || '') === selectedCombo.model
      )
    : candidates;
  return { candidates, selectedCombo, filtered, shown: filtered.slice(0, 12) };
}

function aiUnitTotals(ai, selection) {
  const totals = {
    characters: 0,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    requests: 0,
    estimatedRequests: 0,
    costUnknownRequests: 0,
  };
  if (!selection.selectedCombo) {
    const units = ai?.units || {};
    for (const [key] of AI_UNIT_METRICS) {
      totals[key] = Math.max(0, Number(units[key]) || 0);
    }
    totals.estimatedRequests = Math.max(0, Number(units.estimatedRequests) || 0);
    totals.costUnknownRequests = Math.max(0, Number(units.costUnknownRequests) || 0);
  } else {
    for (const item of selection.filtered) {
      for (const [key] of AI_UNIT_METRICS) {
        totals[key] += Math.max(0, Number(item.units?.[key]) || 0);
      }
      totals.estimatedRequests += Math.max(0, Number(item.units?.estimatedRequests) || 0);
      totals.costUnknownRequests += Math.max(0, Number(item.units?.costUnknownRequests) || 0);
    }
  }
  totals.requests = selection.filtered.reduce(
    (sum, item) => sum + Math.max(0, Number(item.units?.requests) || 0),
    0
  );
  return totals;
}

function aiUnitCardsHtml(totals) {
  return AI_UNIT_METRICS.map(
    ([key, label, unit]) => `<div class="logs-stat ai-unit-stat" data-unit="${key}" data-value="${totals[key]}">
      <span class="logs-stat-label">${label}</span>
      <strong class="logs-stat-value">${formatCount(totals[key])}</strong>
      <small>${unit}</small>
    </div>`
  ).join('');
}

function aiUnitMetaText(totals) {
  if (!totals.estimatedRequests && !totals.costUnknownRequests) {
    return '本窗口没有估算或未知用量';
  }
  return `估算 ${formatCount(totals.estimatedRequests)} 次 · 费用未知 ${formatCount(
    totals.costUnknownRequests
  )} 次（未知费用不计入预算）`;
}

function aiUnitFlagsHtml(item) {
  const estimated = Math.max(0, Number(item?.units?.estimatedRequests) || 0);
  const unknown = Math.max(0, Number(item?.units?.costUnknownRequests) || 0);
  const parts = [];
  if (estimated) {
    parts.push(
      `<span class="ai-cost-flag warn" title="上游未返回精确用量，按估算值计入预算">估算 ${formatCount(
        estimated
      )}</span>`
    );
  }
  if (unknown) {
    parts.push(
      `<span class="ai-cost-flag danger" title="无法取得用量，不计入费用预算">未知 ${formatCount(
        unknown
      )}</span>`
    );
  }
  return parts.length ? parts.join(' ') : '<span class="logs-muted">—</span>';
}

function aiUnitRowsHtml(shown) {
  if (!shown.length) {
    return '<tr><td colspan="10" class="logs-table-empty">当前时间范围没有非对话模型请求；字符、音频秒、图片、视频秒均为 0。</td></tr>';
  }
  return shown
    .map((item) => {
      const units = item.units || {};
      return `
      <tr data-channel-key="${escapeHtml(item.channelKey || '')}" data-model="${escapeHtml(item.model || '')}">
        <td data-label="渠道"><strong class="ai-channel ${item.channel ? '' : 'ai-channel-missing'}">${escapeHtml(item.channel || '—')}</strong>${channelModeChip(item)}</td>
        <td data-label="模型"><span class="${item.model ? '' : 'logs-muted'}">${escapeHtml(item.model || '（未记录）')}</span></td>
        <td data-label="类型">${aiTypeBadgeHtml(item.modelType)}</td>
        <td class="num" data-label="字符">${formatCount(units.characters)}</td>
        <td class="num" data-label="音频秒">${formatCount(units.audioSeconds)}</td>
        <td class="num" data-label="图片">${formatCount(units.images)}</td>
        <td class="num" data-label="视频秒">${formatCount(units.videoSeconds)}</td>
        <td class="num" data-label="请求">${formatCount(units.requests)}</td>
        <td data-label="估算·未知">${aiUnitFlagsHtml(item)}</td>
        <td class="num ai-cost-cell" data-label="预估费用" title="${escapeHtml(channelCostTitle(item))}">${channelCostHtml(item)}</td>
      </tr>`;
    })
    .join('');
}

function aiUnitCountText({ candidates, selectedCombo, filtered }) {
  return selectedCombo
    ? `筛选后 ${formatCount(filtered.length)} / ${formatCount(candidates.length)} 组`
    : `${formatCount(candidates.length)} 组`;
}

function aiUnitFiltersHtml({ candidates, selectedCombo }) {
  const options = [['', '全部渠道 · 全部模型']];
  const seen = new Set();
  for (const item of candidates) {
    if (!item.channel) continue;
    const value = comboValue(item.channelKey, item.model);
    if (seen.has(value)) continue;
    seen.add(value);
    options.push([value, comboText(item)]);
  }
  return `<div class="logs-filters ai-unit-filters">
      ${selectFilter('ai-unit-combo', options, selectedCombo ? view.aiUnitCombo : '', '渠道 · 模型')}
    </div>`;
}

function aiUnitPanelHtml(ai) {
  const selection = aiUnitSelection(ai);
  const totals = aiUnitTotals(ai, selection);
  return `
    <article class="logs-card ai-unit-card" data-testid="ai-unit-card">
      <header class="logs-card-head">
        <div>
          <h2>按单位用量（非对话模型）</h2>
          <p>字符 / 音频秒 / 图片 / 视频秒；按当前时间范围与筛选合计，与 Token 明细分开统计。</p>
        </div>
        <span class="viz-total" data-ai-unit-count>${aiUnitCountText(selection)}</span>
      </header>
      <div class="logs-stats ai-unit-grid" data-testid="ai-unit-cards">${aiUnitCardsHtml(totals)}</div>
      <p class="logs-hint ai-unit-meta" data-testid="ai-unit-meta">${escapeHtml(
        aiUnitMetaText(totals)
      )}</p>
      ${aiUnitFiltersHtml(selection)}
      <div class="logs-table-wrap">
        <table class="logs-table ai-unit-table mobile-cards" data-testid="ai-unit-table">
          <thead><tr><th>渠道</th><th>模型</th><th>类型</th><th class="num">字符</th><th class="num">音频秒</th><th class="num">图片</th><th class="num">视频秒</th><th class="num">请求</th><th>估算·未知</th><th class="num">预估费用</th></tr></thead>
          <tbody>${aiUnitRowsHtml(selection.shown)}</tbody>
        </table>
      </div>
    </article>`;
}

/**
 * 「AI 消耗」标签（1.26.0，1.30.0 第 16 组调整）：Token 五卡 + 公式 / 口径
 * 说明、调用指标四卡、Token 趋势（柱高 = 四项之和）与渠道 · 模型明细。
 * token 不含 count_tokens，调用次数包含；明细按渠道身份 + 模型分组，
 * 最多展示前 12 组，但筛选选项仍使用服务端返回的全部组合。
 */
function aiPanel(data) {
  const ai = data?.ai || {};
  const rangeLabel = RANGE_LABELS[data?.range] || data?.range || '';
  const head = `
    <div class="logs-panel-head">
      ${rangeButtons('ai', view.aiRange)}
      <span class="logs-hint">Token 统计不含 count_tokens 请求，调用次数包含。</span>
    </div>`;

  if (!ai.requests) {
    return `
      <section class="logs-panel">
        ${head}
        ${aiBudgetUsageCardHtml()}
        <div class="logs-empty">
          <div class="logs-empty-icon">${icon('sparkles', 24)}</div>
          <h2>还没有 AI 网关调用</h2>
          <p>${escapeHtml(rangeLabel)}内没有记录到 AI 请求，切换时间范围或稍后再看。</p>
        </div>
      </section>`;
  }

  const { tokenTotal, cards: tokenCards } = aiTokenCardsHtml(ai.tokens);
  const tokenInput = Math.max(0, Number(ai.tokens?.billableInput) || 0);
  const tokenOutput = Math.max(0, Number(ai.tokens?.output) || 0);
  const tokenCacheRead = Math.max(0, Number(ai.tokens?.cacheRead) || 0);
  const tokenCacheWrite = Math.max(0, Number(ai.tokens?.cacheWrite) || 0);
  const errorRate = formatPercent(ai.errors, ai.requests);
  const streamPercent = `${Math.round((Number(ai.streamRatio) || 0) * 100)}%`;

  const zeroNote =
    tokenTotal === 0
      ? '<p class="logs-footnote ai-token-zero-note">当前窗口 Token 均为 0；可能只包含 Token 计数或失败请求。Token 统计不含 count_tokens 请求。</p>'
      : '';

  const tokenSection = `
    <section class="ai-token-section" aria-labelledby="ai-token-title" aria-describedby="ai-token-subtitle">
      <div class="logs-card-head ai-token-head">
        <div>
          <div class="title-with-help">
            <h2 id="ai-token-title">Token 消耗（按类型）</h2>
            ${helpButtonHtml('ai-token', 'Token 口径说明', { testid: 'ai-token-help' })}
          </div>
          <p id="ai-token-subtitle" data-testid="ai-token-subtitle">单位：tokens；当前时间范围合计。输入为非缓存输入，与趋势、明细同口径。</p>
        </div>
        <span class="ai-token-scope" data-testid="ai-token-scope">5 项合计 = Token 总量</span>
      </div>
      <div class="logs-stats ai-token-grid" data-testid="ai-token-cards">${tokenCards.join('')}
      </div>
      ${zeroNote}
    </section>`;

  const opsSection = `
    <section class="ai-ops-section" aria-labelledby="ai-ops-title">
      <div class="logs-card-head ai-ops-head">
        <div>
          <h2 id="ai-ops-title">调用指标</h2>
          <p>调用次数包含 count_tokens；上方 Token 卡片不含。</p>
        </div>
      </div>
      <div class="logs-stats ai-ops-grid">
        <div class="logs-stat">
          <span class="logs-stat-label">AI 调用数</span>
          <strong class="logs-stat-value">${formatCount(ai.requests)}</strong>
          <small>${ai.countRequests ? `含 Token 计数 ${formatCount(ai.countRequests)} 次` : '不含 Token 计数请求'}</small>
        </div>
        <div class="logs-stat">
          <span class="logs-stat-label">失败请求</span>
          <strong class="logs-stat-value ${ai.errors ? 'danger' : ''}">${formatCount(ai.errors)}</strong>
          <small>${errorRate} 失败率</small>
        </div>
        <div class="logs-stat">
          <span class="logs-stat-label">平均首字时间</span>
          <strong class="logs-stat-value">${ai.avgFirstByteMs ? formatDuration(ai.avgFirstByteMs) : '—'}</strong>
          <small>上游首个数据帧</small>
        </div>
        <div class="logs-stat">
          <span class="logs-stat-label">流式占比</span>
          <strong class="logs-stat-value">${streamPercent}</strong>
          <small>流式 ${formatCount(ai.streamRequests)} 次</small>
        </div>
      </div>
    </section>`;

  const trendSummary =
    `合计 ${formatCount(tokenTotal)} · 输入 ${formatCount(tokenInput)} · 输出 ${formatCount(tokenOutput)}` +
    ` · 缓存读取 ${formatCount(tokenCacheRead)} · 缓存写入 ${formatCount(tokenCacheWrite)}`;
  const tokenChart = tokenChartHtml(ai);
  let trendBlock = '';
  if (tokenChart) {
    trendBlock = `
    <article class="logs-card ai-token-chart" data-testid="ai-token-trend">
      <header class="logs-card-head">
        <div><h2>Token 消耗趋势</h2><p>柱高 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入，与「Token 总量」一致</p></div>
        <span class="viz-total ai-token-chart-summary" data-testid="ai-token-trend-summary">${trendSummary}</span>
      </header>
      ${tokenChart}
      <p class="logs-footnote ai-token-chart-note">缓存读取 / 写入单列，不重复计入输入；悬停或展开数据表查看四项。</p>
    </article>`;
  } else if (tokenTotal > 0) {
    trendBlock = `
    <article class="logs-card ai-token-chart" data-testid="ai-token-trend">
      <header class="logs-card-head">
        <div><h2>Token 消耗趋势</h2><p>柱高 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入，与「Token 总量」一致</p></div>
        <span class="viz-total ai-token-chart-summary" data-testid="ai-token-trend-summary">${trendSummary}</span>
      </header>
      <p class="logs-footnote ai-token-chart-note">当前窗口没有可用的趋势分桶数据，卡片合计仍为准。</p>
    </article>`;
  }

  const { channels, selectedCombo, filtered, shown } = aiGroupsSelection(ai);
  const rows = aiGroupsRowsHtml(shown);
  const unattributed = Number(ai.unattributedRequests) || 0;
  const cost = totalCostView(ai, channels);
  const costAmountAttr =
    ai.estimatedCost !== null &&
    ai.estimatedCost !== undefined &&
    Number.isFinite(Number(ai.estimatedCost))
      ? Number(ai.estimatedCost)
      : '';
  const costCard = `
    <article class="logs-card ai-cost-card" data-pricing-state="${cost.state}" aria-label="${escapeHtml(
      cost.aria
    )}">
      <div class="ai-cost-main">
        <span class="ai-cost-label">总预估费用</span>
        <strong class="ai-cost-value" data-amount="${costAmountAttr}">${escapeHtml(cost.amountText)}</strong>
        ${cost.statusText ? `<span class="ai-cost-status">${escapeHtml(cost.statusText)}</span>` : ''}
      </div>
      <div class="ai-cost-meta ai-cost-note">${cost.metaHtml}</div>
    </article>`;

  /*
   * AI 消耗只列出可归属分组；channel 缺失属防御场景，显示 — 且不生成筛选项。
   */
  const comboOptions = [['', '全部渠道 · 全部模型']];
  const seenCombos = new Set();
  for (const item of channels) {
    if (!item.channel) continue;
    const value = comboValue(item.channelKey, item.model);
    if (seenCombos.has(value)) continue;
    seenCombos.add(value);
    comboOptions.push([value, comboText(item)]);
  }
  const comboFilter = channels.length
    ? `<div class="logs-filters ai-combo-filters">
        ${selectFilter('ai-combo', comboOptions, view.aiCombo, '渠道 · 模型')}
      </div>`
    : '';
  const emptyState = `
    <div class="ai-groups-empty">
      <p>当前时间范围内没有可归属渠道的 AI 请求</p>
      <small>调用与 Token 总量仍包含这些请求；原始记录见「访问日志」。</small>
    </div>`;

  return `
    <section class="logs-panel">
      ${head}
      ${aiBudgetUsageCardHtml()}
      ${costCard}
      ${holidayDataLine(ai)}
      ${tokenSection}
      ${opsSection}
      ${trendBlock}
      ${aiUnitPanelHtml(ai)}
      <article class="logs-card ai-groups-card">
        <header class="logs-card-head">
          <div><h2>渠道与模型明细</h2><p>按渠道路径（资源 ID → slug → 历史名称）与模型分组，各自独立汇总；输入为非缓存输入，缓存读取 / 写入单列，不重复计入输入。</p></div>
          <span class="viz-total" data-ai-groups-count>${aiGroupsCountText({ channels, selectedCombo, filtered })}</span>
        </header>
        ${comboFilter}
        ${
          channels.length === 0
            ? emptyState
            : `<div class="logs-table-wrap">
                <table class="logs-table ai-groups-table mobile-cards" data-testid="ai-groups-table">
                  <thead><tr><th>渠道</th><th>模型</th><th class="num">请求</th><th class="num">输入（非缓存）</th><th class="num">输出</th><th class="num">缓存读取 / 写入</th><th class="num">预估费用</th><th class="num">失败</th><th class="num">平均首字</th><th class="num">流式</th></tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>`
        }
        <div data-ai-groups-footnotes>${aiGroupsFootnotesHtml(ai, selectedCombo)}</div>
      </article>
    </section>`;
}

// 供统计页 DOM / 文案单元测试直接渲染 AI 面板（不影响运行时）。
export { aiPanel, tokenChartHtml };

/**
 * 统计页 AI 区块的组装：总量卡片、Token 趋势与按模型明细。
 * 模型可用性已移到「资源配置 → AI 模型」卡片的「可用性」按钮，
 * 按单个资源归属统计，不再放在这里做全局聚合。
 */

function trafficPanel(data) {
  const totals = data.totals;
  const errorRate = formatPercent(totals.errors, totals.requests);

  const statTiles = `
    <div class="logs-stats">
      <div class="logs-stat">
        <span class="logs-stat-label">请求总数</span>
        <strong class="logs-stat-value">${formatCount(totals.requests)}</strong>
        <small>覆盖 ${formatCount(totals.targets)} 个目标</small>
      </div>
      <div class="logs-stat">
        <span class="logs-stat-label">总流量</span>
        <strong class="logs-stat-value">${formatBytes(totals.bytes)}</strong>
        <small>按响应内容估算</small>
      </div>
      <div class="logs-stat">
        <span class="logs-stat-label">失败请求</span>
        <strong class="logs-stat-value ${totals.errors ? 'danger' : ''}">${formatCount(totals.errors)}</strong>
        <small>${errorRate} 失败率</small>
      </div>
    </div>`;

  const charts = `
    <div class="logs-chart-grid">
      ${chartHtml(data.series, 'requests', {
        title: '请求趋势',
        description: `${RANGE_LABELS[data.range] || data.range}内公开链接被请求的次数`,
        format: (value) => `${formatCount(value)} 次`,
        totalLabel: `${formatCount(totals.requests)} 次`,
      })}
      ${chartHtml(data.series, 'bytes', {
        title: '流量趋势',
        description: `${RANGE_LABELS[data.range] || data.range}内响应内容的总大小`,
        format: (value) => formatBytes(value),
        totalLabel: formatBytes(totals.bytes),
      })}
    </div>`;

  const kindMax = Math.max(1, ...data.kinds.map((item) => item.requests));
  const kindRows = data.kinds.length
    ? data.kinds
        .map(
          (item) => `
      <div class="logs-breakdown-row">
        ${accessKindTag(item.kind)}
        <div class="logs-meter" aria-hidden="true"><i style="width:${((item.requests / kindMax) * 100).toFixed(1)}%"></i></div>
        <span class="logs-breakdown-value">${formatCount(item.requests)}<small>${formatBytes(item.bytes)}</small></span>
      </div>`
        )
        .join('')
    : '<p class="logs-muted">这个时间范围内还没有访问记录。</p>';

  const variantRows = data.variants.length
    ? data.variants
        .map(
          (item) => `
      <div class="logs-variant-row">
        ${accessKindTag(item.kind)}
        <span class="logs-variant-name">${escapeHtml(item.variant || '默认输出')}</span>
        <span class="logs-variant-value">${formatCount(item.requests)} 次<small>${formatBytes(item.bytes)}</small></span>
      </div>`
        )
        .join('')
    : '<p class="logs-muted">还没有格式调用记录。</p>';

  const targetRows = data.targets.length
    ? data.targets
        .map(
          (item) => `
      <tr>
        <td data-label="目标">${targetCell(item)}</td>
        <td class="num" data-label="请求">${formatCount(item.requests)}</td>
        <td class="num" data-label="流量">${formatBytes(item.bytes)}</td>
        <td class="num" data-label="失败">${item.errors ? `<span class="logs-status error">${formatCount(item.errors)}</span>` : '<span class="logs-muted">0</span>'}</td>
        <td class="num logs-nowrap" data-label="最近" title="${escapeHtml(formatDateTime(item.lastAt))}">${escapeHtml(timeAgo(item.lastAt))}</td>
      </tr>`
        )
        .join('')
    : `<tr><td colspan="5" class="logs-table-empty">还没有目标访问记录。</td></tr>`;

  return `
    <section class="logs-panel">
      <div class="logs-panel-head">
        ${rangeButtons('traffic', view.trafficRange)}
        <span class="logs-hint">统计只包含公开代理订阅、规则、TVBox、书源与 AI 网关请求，不含工作台操作。</span>
      </div>
      ${statTiles}
      ${charts}
      <div class="logs-two-col">
        <article class="logs-card">
          <header class="logs-card-head"><div><h2>调用类型</h2><p>按公开入口拆分请求量</p></div></header>
          <div class="logs-breakdown">${kindRows}</div>
        </article>
        <article class="logs-card">
          <header class="logs-card-head"><div><h2>输出格式</h2><p>订阅格式与 AI 接口端点</p></div></header>
          <div class="logs-variants">${variantRows}</div>
        </article>
      </div>
      <article class="logs-card">
        <header class="logs-card-head"><div><h2>热门目标</h2><p>请求量最高的公开链接（最多 12 个）</p></div></header>
        <div class="logs-table-wrap">
          <table class="logs-table mobile-cards">
            <thead><tr><th>目标</th><th class="num">请求</th><th class="num">流量</th><th class="num">失败</th><th class="num">最近</th></tr></thead>
            <tbody>${targetRows}</tbody>
          </table>
        </div>
      </article>
      <p class="logs-footnote">AI 网关请求已计入请求总数、失败与流量趋势；Token 消耗和渠道 · 模型明细见「AI 消耗」标签。</p>
    </section>`;
}

function selectFilter(name, options, value, label) {
  return `
    <label class="logs-filter">
      <span>${label}</span>
      <select class="logs-select" data-filter="${name}">
        ${options
          .map(
            ([key, text]) =>
              `<option value="${escapeHtml(key)}" ${String(value) === String(key) ? 'selected' : ''}>${escapeHtml(text)}</option>`
          )
          .join('')}
      </select>
    </label>`;
}

function pagerHtml(tab, data) {
  if (!data.total) return '';
  const page = Number(data.page) || 1;
  const pages = Number(data.totalPages) || 1;
  return `
    <footer class="logs-pager">
      <span>共 ${formatCount(data.total)} 条记录</span>
      <div class="logs-pager-actions">
        <button type="button" class="btn ghost small" data-page-dir="-1" data-page-tab="${tab}" ${page <= 1 ? 'disabled' : ''}>
          ${icon('chevronLeft', 14)}<span>上一页</span>
        </button>
        <span class="logs-page-info">第 ${page} / ${pages} 页</span>
        <button type="button" class="btn ghost small" data-page-dir="1" data-page-tab="${tab}" ${page >= pages ? 'disabled' : ''}>
          <span>下一页</span>${icon('chevronRight', 14)}
        </button>
      </div>
    </footer>`;
}

function accessComboOptions() {
  return comboOptionsFor(view.comboOptions, view.accessCombo, view.accessComboLabel);
}

/** 组合筛选值 → 访问日志 API 参数；渠道身份与模型同时精确匹配。 */
function accessComboQuery() {
  const combo = parseCombo(view.accessCombo);
  if (!combo) return {};
  return {
    ...channelQueryForKey(combo.channelKey),
    ...(combo.model ? { model: combo.model } : {}),
  };
}

function accessPanel(data) {
  const rows = data.items.length
    ? data.items
        .map(
          (row) => `
      <tr data-log-id="${Number(row.id) || 0}" title="点击查看完整详情">
        <td class="logs-id" title="日志 ID">#${Number(row.id) || 0}</td>
        <td class="logs-time">${escapeHtml(formatDateTime(row.createdAt))}</td>
        <td data-label="类型">${accessKindTag(row.kind)}</td>
        <td data-label="目标">${targetCell(row)}</td>
        <td data-label="摘要">${summaryCell(row)}</td>
        <td data-label="状态">${statusTag(row.status)}</td>
        <td class="num" data-label="流量">${formatBytes(row.bytes)}</td>
        <td class="num logs-nowrap" data-label="耗时">${formatDuration(row.durationMs)}</td>
        <td class="logs-source-cell" data-label="来源">${sourceCell(row.ip, row.userAgent)}</td>
      </tr>`
        )
        .join('')
    : `<tr><td colspan="9" class="logs-table-empty">当前筛选条件下没有访问记录。</td></tr>`;

  // 「渠道 · 模型」与「只看流式」只在类型 = AI 网关时出现，其余类型筛选
  // 不受影响。选项来自当前窗口流量统计；已选中的组合即使不在新窗口出现也
  // 保留为选项，避免下拉回显丢失。
  const aiFilters =
    view.accessKind === 'ai'
      ? `
        ${selectFilter('access-combo', accessComboOptions(), view.accessCombo, '渠道 · 模型')}
        <label class="logs-filter-check">
          <input type="checkbox" data-filter="access-stream" ${view.accessStream ? 'checked' : ''}>
          <span>只看流式</span>
        </label>
        ${
          view.accessRange === '90d'
            ? '<span class="logs-hint">渠道与模型选项来自最近 30 天</span>'
            : ''
        }`
      : '';

  return `
    <section class="logs-panel">
      <div class="logs-filters">
        ${selectFilter(
          'access-range',
          ['24h', '7d', '30d', '90d'].map((key) => [key, RANGE_LABELS[key]]),
          view.accessRange,
          '范围'
        )}
        ${selectFilter('access-kind', ACCESS_KIND_OPTIONS, view.accessKind, '类型')}
        ${selectFilter(
          'access-status',
          [
            ['all', '全部状态'],
            ['success', '成功（< 400）'],
            ['error', '失败（≥ 400）'],
          ],
          view.accessStatus,
          '状态'
        )}${aiFilters}
        <label class="search logs-search">
          ${icon('search', 16)}
          <input data-search="access" type="search" placeholder="搜索名称、路径或请求 ID"
            value="${escapeHtml(view.accessQ)}" aria-label="搜索访问日志">
        </label>
      </div>
      <article class="logs-card">
        <div class="logs-table-wrap">
          <table class="logs-table access-table mobile-cards">
            <thead>
              <tr><th class="logs-id">ID</th><th>时间</th><th>类型</th><th>目标</th><th>摘要</th><th>状态</th><th class="num">流量</th><th class="num">耗时</th><th>来源</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${pagerHtml('access', data)}
      </article>
      <p class="logs-footnote">访问日志保留 ${Number(data.retentionDays) || 90} 天（可在「日志设置」调整），查询参数不会记录，公开链接中的 token 不会进入日志。点击行可查看完整详情。</p>
    </section>`;
}

function detailValueText(key, raw) {
  if (key === 'kind' || key === 'desiredKind') return KIND_LABELS[raw] || raw;
  if (key === 'source') return raw === 'remote' ? '第三方链接' : '手动填写';
  if (key === 'bytes') return formatBytes(raw);
  if (key === 'fields' && Array.isArray(raw)) {
    return raw.map((field) => FIELD_LABELS[field] || field).join('、');
  }
  if (key === 'subscriptions') return `${Number(raw) || 0} 个`;
  if (key === 'copiedFrom') return `#${raw}`;
  if (key === 'protocol') return PROTOCOL_LABELS[raw] || raw;
  if (key === 'request_type') return REQUEST_TYPE_LABELS[raw] || String(raw);
  if (key === 'cache' && typeof raw === 'object') {
    return `读 ${formatTokens(raw.read_tokens)} · 写 ${formatTokens(raw.creation_tokens)}`;
  }
  if (key === 'error' && typeof raw === 'object') {
    const type = ERROR_TYPE_LABELS[raw.type] || raw.type || '未知错误';
    const upstream = raw.code ? `，上游状态 ${raw.code}` : '';
    return `${type}${upstream}，返回状态 ${raw.status_code || 0}`;
  }
  if (key === 'enabled') return raw ? '已启用' : '已停用';
  if (raw === true) return '是';
  if (raw === false) return '否';
  if (Array.isArray(raw)) return raw.join('、');
  if (typeof raw === 'object') {
    // 未识别的嵌套对象兜底序列化，避免渲染成 [object Object]。
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  return String(raw);
}

function detailText(detail) {
  if (!detail || typeof detail !== 'object') return '';
  const parts = [];
  for (const [key, raw] of Object.entries(detail)) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (raw === false && key !== 'enabled') continue;
    if (Array.isArray(raw) && !raw.length) continue;
    const label = DETAIL_LABELS[key] || key;
    parts.push(`${label}：${detailValueText(key, raw)}`);
  }
  return parts.join(' · ');
}

function actionClass(action) {
  if (action.endsWith('_failed')) return 'danger';
  if (action.endsWith('.delete') || action.endsWith('.disable')) return 'warn';
  if (action === 'auth.login' || action === 'auth.setup') return 'ok';
  return '';
}

/* ------------------------- 访问日志详情抽屉（1.13.0） ------------------------- */

// 抽屉里已单列展示的 detail 键；其余键走 detailText 中文映射兜底展示。
const DETAIL_HANDLED_KEYS = new Set([
  'model',
  'modelName',
  'protocol',
  'request_type',
  'endpoint_type',
  'cache',
  'request_id',
  'upstream_request_id',
  'upstream_resource',
  'resource_id',
  'resource_slug',
  'error',
  'no_usage_from_upstream',
]);

function logDetailRows(row) {
  const rows = [];
  const push = (label, value) => {
    if (value !== '' && value != null) rows.push([label, String(value)]);
  };
  push('时间', formatDateTime(row.createdAt));
  push('日志 ID', row.id);
  push('类型', ACCESS_KIND_LABELS[row.kind] || row.kind || '未知');
  push('目标', [row.targetName, row.slug].filter(Boolean).join(' · '));
  push('请求', [row.method, row.path].filter(Boolean).join(' '));
  if (row.status) push('状态', `${row.status}${row.status >= 400 ? '（失败）' : ''}`);
  push('流量', formatBytes(row.bytes));
  push('总耗时', formatDuration(row.durationMs));
  if (row.kind === 'ai') {
    // 老数据没有 AI 指标列：空值一律渲染 '—'，不报错。
    push('首字时间', row.firstByteMs ? formatDuration(row.firstByteMs) : '—');
    // 渠道与模型分开两行：渠道优先用服务端按当前资源解析的名称，
    // 删除/历史行回退 detail 中的记录，仍无法归属时明确标注，不猜。
    push(
      '渠道',
      row.channelName ||
        row.detail?.upstream_resource ||
        row.detail?.modelName ||
        '未记录渠道'
    );
    const model = row.model || row.detail?.model || '';
    push(
      '模型',
      model
        ? row.upstreamModel && row.upstreamModel !== model
          ? `${model} → ${row.upstreamModel}`
          : model
        : '—'
    );
    push(
      'Tokens',
      row.inputTokens || row.outputTokens
        ? `↓${formatTokens(row.inputTokens)} 输入 · ↑${formatTokens(row.outputTokens)} 输出`
        : '—'
    );
    const cache = row.detail?.cache;
    if (cache && (cache.read_tokens || cache.creation_tokens)) {
      push('缓存 Tokens', `读 ${formatTokens(cache.read_tokens)} · 写 ${formatTokens(cache.creation_tokens)}`);
    }
    push('传输方式', row.isStream ? '流式' : '非流式');
    const requestType = row.detail?.request_type;
    push('请求类型', REQUEST_TYPE_LABELS[requestType] || requestType || '');
    push('协议', PROTOCOL_LABELS[row.detail?.protocol] || row.detail?.protocol || '');
    push(
      '端点类型',
      ENDPOINT_TYPE_LABELS[row.detail?.endpoint_type] || row.detail?.endpoint_type || ''
    );
    // 网关自己生成的请求 ID，与响应的 request-id / x-request-id 头一致；
    // 只有 1.17 起写入的新日志有，老数据为空。
    push('请求 ID', row.detail?.request_id || '');
    push('上游请求 ID', row.detail?.upstream_request_id || '');
    if (row.detail?.no_usage_from_upstream) push('用量来源', '上游未报告，本地估算');
    const error = row.detail?.error;
    if (error) {
      const type = ERROR_TYPE_LABELS[error.type] || error.type || '未知错误';
      const upstreamCode = error.code ? `，上游 ${error.code}` : '';
      push('错误', `${type}（返回 ${error.status_code || 0}${upstreamCode}）`);
    }
  }
  push('来源 IP', row.ip || '');
  push('User-Agent', row.userAgent || '');
  const rest = Object.fromEntries(
    Object.entries(row.detail || {}).filter(([key]) => !DETAIL_HANDLED_KEYS.has(key))
  );
  push('详情', detailText(rest));
  return rows;
}

function openLogDetail(row) {
  mountModal({
    title: '访问日志详情',
    subtitle: `${ACCESS_KIND_LABELS[row.kind] || row.kind} · ${formatDateTime(row.createdAt)}`,
    bodyHtml: `
      <dl class="log-detail-list">
        ${logDetailRows(row)
          .map(
            ([label, value]) =>
              `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`
          )
          .join('')}
      </dl>`,
    drawer: true,
    width: 560,
    trapFocus: true,
  });
}

/* ------------------------- 通知记录（第 4 标签） ------------------------- */

const NOTIFY_EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  test: '测试',
};

// 结果值由后端固定为 success / failed / skipped；未知值按「跳过」以外的
// 中性文案兜底，避免历史数据或新结果导致页面出现空白。
const NOTIFY_RESULT_LABELS = {
  success: { text: '成功', tone: 'ok' },
  failed: { text: '失败', tone: 'error' },
  skipped: { text: '跳过', tone: 'warn' },
};

function notifyResultTag(result) {
  const meta = NOTIFY_RESULT_LABELS[result] || { text: result || '未知', tone: 'muted' };
  return `<span class="delivery-result ${meta.tone}" data-result="${escapeHtml(result || 'unknown')}"><i aria-hidden="true"></i>${escapeHtml(meta.text)}</span>`;
}

function notifyLoadingHtml() {
  return `<div class="logs-loading notify-loading"><span class="agg-spinner"></span>正在读取通知记录…</div>`;
}

function notifyErrorHtml(message) {
  return `
    <div class="logs-empty">
      <div class="logs-empty-icon">${icon('alert', 24)}</div>
      <h2>无法读取通知记录</h2>
      <p>${escapeHtml(message || '请稍后重试')}</p>
      <button type="button" class="btn ghost" data-retry>${icon('refresh', 15)}<span>重试</span></button>
    </div>`;
}

function notifyPanel(data) {
  const days = Number(data.days) || 30;
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) {
    return `
      <section class="logs-panel notify-records-panel">
        <div class="logs-panel-head">
          <span class="logs-hint">最近 ${days} 天，按时间倒序；首屏 20 条，最多显示 100 条。</span>
        </div>
        <div class="logs-empty">
          <div class="logs-empty-icon">${icon('send', 24)}</div>
          <h2>还没有发送记录</h2>
          <p>配置通知渠道后，测试通知和事件提醒会显示在这里。</p>
          <div class="empty-actions">
            <button type="button" class="btn ghost" data-open-notify-settings>${icon('settings', 15)}<span>前往设置添加渠道</span></button>
          </div>
        </div>
        <p class="logs-footnote">保留最近 100 条 / ${days} 天；删除渠道不删除历史记录。</p>
      </section>`;
  }

  const limit = Math.min(100, Math.max(20, Number(view.notifyLimit) || 20));
  const rows = items
    .slice(0, limit)
    .map(
      (row) => `
      <tr>
        <td class="notify-time" data-label="时间">${escapeHtml(formatDateTime(row.createdAt) || '—')}</td>
        <td data-label="事件"><span class="notify-event">${escapeHtml(row.eventLabel || NOTIFY_EVENT_LABELS[row.eventType] || row.eventType || '—')}</span></td>
        <td data-label="对象"><div class="logs-target"><strong>${escapeHtml(row.objectName || '—')}</strong></div></td>
        <td data-label="渠道">${escapeHtml(row.channelName || '—')}</td>
        <td data-label="结果">${notifyResultTag(row.result)}</td>
        <td class="notify-reason" data-label="原因">${row.reason ? escapeHtml(row.reason) : '<span class="logs-muted">—</span>'}</td>
      </tr>`
    )
    .join('');

  const shown = Math.min(limit, items.length);
  const more = shown < items.length && limit < 100;
  return `
    <section class="logs-panel notify-records-panel">
      <div class="logs-panel-head">
        <span class="logs-hint">最近 ${days} 天，按时间倒序；首屏 20 条，最多显示 100 条。</span>
      </div>
      <article class="logs-card">
        <div class="logs-table-wrap notification-deliveries">
          <table class="logs-table delivery-table mobile-cards">
            <colgroup>
              <col style="width:19%"><col style="width:18%"><col style="width:18%">
              <col style="width:13%"><col style="width:11%"><col style="width:21%">
            </colgroup>
            <thead>
              <tr><th>时间</th><th>事件</th><th>对象</th><th>渠道</th><th>结果</th><th>原因</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <footer class="logs-more">
          <span class="logs-more-count">已显示 ${shown} / 100 条</span>
          ${more ? '<button type="button" class="btn ghost small" data-notify-more>显示更多（最多 100 条）</button>' : ''}
        </footer>
      </article>
      <p class="logs-footnote">保留最近 100 条 / ${days} 天；删除渠道不删除历史记录。</p>
    </section>`;
}

/* ------------------------- 操作日志字段级明细（1.27.0） ------------------------- */

const AUDIT_SECRET_LABELS = {
  set: '已设置',
  updated: '已更新',
  cleared: '已清除',
  copied: '随复制保留',
};

const AUDIT_ENUM_LABELS = {
  kind: KIND_LABELS,
  ruleType: { proxy: '代理', replace: '书源净化', toc: '书源目录' },
  'config.strategy': {
    random: '随机切换',
    round_robin: '轮询',
    first: '首个生效',
    weighted: '权重',
    normal: '常规',
    fallback: '故障转移',
  },
  'config.mode': { all: '全部', selected: '手动选择' },
  'config.healthFilter': { all: '全部', reachable: '仅可用' },
  'config.dns': { system: '系统', 'fake-ip': 'Fake-IP' },
  'ai.protocol': PROTOCOL_LABELS,
  // 新记录只会出现 auto / none；Bearer / x-api-key 用于展示历史审计原值。
  'ai.auth': { auto: '自动', none: '不需要鉴权', bearer: 'Bearer', 'x-api-key': 'x-api-key' },
  'ai.thinkingPolicy': { auto: '自动', disabled: '关闭', always: '总是', never: '从不' },
  'ai.pricing.mode': { usage: '按量', per_request: '按次', expression: '表达式' },
  aiThinkingOverride: { none: '不覆盖', always: '总是关闭思考', never: '从不关闭思考' },
  aiThinkingMode: { off: '关闭', passthrough: '透传' },
  source: { local: '手动填写', manual: '手动填写', remote: '第三方链接' },
  'notification.type': { feishu: '飞书', pushplus: 'PushPlus', webhook: 'Webhook' },
};

function auditEnumLabel(field, value) {
  const map = AUDIT_ENUM_LABELS[field];
  if (map && Object.prototype.hasOwnProperty.call(map, value)) return map[value];
  return value;
}

function compactAuditText(value, max = 60) {
  const text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

function structuredAuditDetail(detail) {
  return Boolean(
    detail &&
      typeof detail === 'object' &&
      (detail.v === 1 || Array.isArray(detail.changes) || (detail.content && typeof detail.content === 'object'))
  );
}

function auditSummaryText(row) {
  const detail = row?.detail;
  if (!detail || typeof detail !== 'object' || !Object.keys(detail).length) return '';
  if (!structuredAuditDetail(detail)) {
    return compactAuditText(detailText(detail) || '—', 60);
  }
  let summary = String(detail.summary || '').trim();
  if (!summary) {
    const labels = (Array.isArray(detail.changes) ? detail.changes : [])
      .map((entry) => FIELD_LABELS[entry?.field] || entry?.label || entry?.field)
      .filter(Boolean);
    if (labels.length) summary = [...new Set(labels)].slice(0, 3).join('、');
    else if (detail.content) summary = detail.content.versionNo ? `内容（v${detail.content.versionNo}）` : '内容已更新';
    else summary = '无字段变化';
  }

  let prefix = '';
  const action = String(row.action || '');
  if (action.endsWith('.delete')) {
    prefix = '删除前快照 · ';
  } else if (detail.snapshot && action === 'resource.duplicate') {
    const copied = (Array.isArray(detail.changes) ? detail.changes : []).find(
      (entry) => entry?.field === 'copiedFrom'
    );
    prefix = copied?.to ? `复制自 ${String(copied.to).slice(0, 80)} · ` : '复制快照 · ';
  } else if (detail.snapshot && (action.endsWith('.create') || action === 'auth.setup')) {
    prefix = '创建快照 · ';
  } else if (detail.snapshot) {
    prefix = '操作快照 · ';
  }

  let text = `${prefix}${summary || '无字段变化'}`;
  if (detail.truncated && !/等 \d+ 项|已截断/.test(text)) {
    const omitted = Number(detail.omitted) || 0;
    text += omitted > 0 ? ` · 等 ${omitted} 项` : ' · 已截断';
  }
  return compactAuditText(text, 60);
}

function auditDetailCell(row) {
  const summary = auditSummaryText(row);
  if (!summary) return '<span class="logs-muted">—</span>';
  return `<div class="audit-summary"><span class="audit-summary-text">${escapeHtml(summary)}</span><span class="audit-summary-hint" aria-hidden="true">查看 ›</span></div>`;
}

function auditValueText(entry, value) {
  if (entry.field === 'content.bytes') return formatBytes(value);
  if (entry.type === 'bool') {
    if (String(entry.field || '') === 'enabled' || String(entry.field || '').endsWith('.enabled')) {
      return value ? '已启用' : '已停用';
    }
    return value ? '是' : '否';
  }
  if (entry.type === 'url') return String(value);
  if (entry.type === 'enum') return String(auditEnumLabel(entry.field, value));
  if (entry.field === 'events') return NOTIFY_EVENT_LABELS[value] || String(value);
  return String(value);
}

function auditEmptyValue() {
  return '—';
}

function auditValueInner(entry, value) {
  if (Array.isArray(value)) {
    return auditChips(
      value.map((item) => (entry.field === 'events' ? NOTIFY_EVENT_LABELS[item] || item : item))
    );
  }
  if (value === undefined || value === null) return auditEmptyValue();
  if (value === '') return '（空）';
  if (entry.type === 'code') {
    const text = String(value);
    const chars = Array.from(text).length;
    const lines = text.split('\n').length;
    const pre = `<pre class="audit-code">${escapeHtml(text)}</pre>`;
    if (chars > 600 || lines > 12) {
      return `<details class="audit-code-details"><summary>展开完整表达式（${chars} 字符）</summary>${pre}</details>`;
    }
    return pre;
  }
  return escapeHtml(auditValueText(entry, value));
}

function auditValueCell(entry, side, value) {
  const label = side === 'old' ? '旧值' : side === 'new' ? '新值' : side === 'before' ? '删除前' : '创建时';
  const className = `${
    side === 'old' || side === 'before'
      ? ' audit-value-old'
      : side === 'new'
        ? ' audit-value-new'
        : ''
  }${entry.type === 'url' ? ' audit-mono' : ''}`;
  return `<div class="audit-change-cell"><span class="audit-change-label">${label}</span><div class="audit-change-value${className}">${auditValueInner(entry, value)}</div></div>`;
}

function auditChips(values, kind = '') {
  const list = (Array.isArray(values) ? values : []).filter(
    (value) => ['string', 'number', 'boolean'].includes(typeof value)
  );
  if (!list.length) return '（空）';
  const className = kind === 'add' ? 'audit-chip add' : kind === 'remove' ? 'audit-chip remove' : 'audit-chip';
  const render = (value, index) =>
    `<span class="${className}">${kind === 'add' ? '+' : kind === 'remove' ? '−' : ''}${escapeHtml(String(value))}</span>`;
  const visible = list.slice(0, 6);
  const rest = list.slice(6);
  return `<div class="audit-chips">${visible
    .map(render)
    .join('')}${
    rest.length
      ? `<details class="audit-more"><summary tabindex="0">展开其余 ${rest.length} 项</summary>${rest
          .map(render)
          .join('')}</details>`
      : ''
  }</div>`;
}

function auditSecretText(entry) {
  const status = AUDIT_SECRET_LABELS[entry.change] || '状态已记录';
  if (entry.field === 'headerValue' || entry.field === 'bookSourceHeaders') {
    if (entry.change === 'updated') return '请求头值已更新（不记录内容）';
    if (entry.change === 'set') return '请求头值已设置';
    if (entry.change === 'cleared') return '请求头值已清除';
  }
  return status;
}

function auditChangeHtml(entry, ctx = {}) {
  if (!entry || typeof entry !== 'object') return '';
  const label = FIELD_LABELS[entry.field] || entry.label || entry.field || '字段';
  const field = String(entry.field || '');
  const truncated = entry.truncated ? '<span class="audit-trunc-tag">已截断</span>' : '';
  const head = `<div class="audit-change-head"><span class="audit-change-name">${escapeHtml(label)}</span><code class="audit-change-key">${escapeHtml(field)}</code>${truncated}</div>`;

  if (entry.type === 'secret' || entry.secret) {
    const status = auditSecretText(entry);
    const tone = entry.change === 'cleared' ? ' data-change="cleared"' : entry.change === 'copied' ? ' data-change="copied"' : '';
    return `<li class="audit-change">${head}<div class="audit-change-values audit-change-secret-values"><span class="audit-secret"${tone}>${escapeHtml(status)}</span></div></li>`;
  }

  if (entry.type === 'members') {
    const from = Number.isFinite(Number(entry.from)) ? Number(entry.from) : 0;
    const to = Number.isFinite(Number(entry.to)) ? Number(entry.to) : 0;
    const parts = [
      `<div class="audit-change-cell"><span class="audit-change-label">成员数</span><div class="audit-change-value">${from} → ${to}</div></div>`,
    ];
    if (Array.isArray(entry.added) && entry.added.length) {
      parts.push(
        `<div class="audit-change-cell audit-width-all"><span class="audit-change-label">新增</span>${auditChips(entry.added, 'add')}</div>`
      );
    }
    if (Array.isArray(entry.removed) && entry.removed.length) {
      parts.push(
        `<div class="audit-change-cell audit-width-all"><span class="audit-change-label">移除</span>${auditChips(entry.removed, 'remove')}</div>`
      );
    }
    return `<li class="audit-change">${head}<div class="audit-change-values audit-change-members">${parts.join('')}</div></li>`;
  }

  if (entry.type === 'length') {
    return `<li class="audit-change">${head}<div class="audit-change-values">${auditValueCell(
      entry,
      'old',
      Number.isFinite(Number(entry.from)) ? `${Number(entry.from)} 字` : '0 字'
    )}<span class="audit-change-arrow" aria-hidden="true">→</span>${auditValueCell(
      entry,
      'new',
      Number.isFinite(Number(entry.to)) ? `${Number(entry.to)} 字` : '0 字'
    )}</div></li>`;
  }

  if (ctx.snapshotSide) {
    const value = ctx.snapshotSide === 'before' ? entry.from : entry.to;
    return `<li class="audit-change">${head}<div class="audit-change-values audit-change-snapshot">${auditValueCell(
      entry,
      ctx.snapshotSide,
      value
    )}</div></li>`;
  }

  return `<li class="audit-change">${head}<div class="audit-change-values">${auditValueCell(
    entry,
    'old',
    entry.from
  )}<span class="audit-change-arrow" aria-hidden="true">→</span>${auditValueCell(
    entry,
    'new',
    entry.to
  )}</div></li>`;
}

function auditContentHtml(content) {
  if (!content || typeof content !== 'object') return '';
  const rows = [];
  const push = (label, value) => {
    if (value === undefined || value === null || value === '') return;
    rows.push(`<dt>${label}</dt><dd>${value}</dd>`);
  };
  if (Number.isFinite(Number(content.bytes))) {
    push('大小', escapeHtml(formatBytes(content.bytes)));
  }
  if (Number.isFinite(Number(content.bytesDelta))) {
    const delta = Number(content.bytesDelta);
    const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
    push('变化量', escapeHtml(`${sign}${formatBytes(Math.abs(delta))}`));
  }
  if (content.versionNo) {
    push(
      '版本',
      escapeHtml(
        content.previousVersionNo
          ? `v${content.previousVersionNo} → v${content.versionNo}`
          : `v${content.versionNo}`
      )
    );
  }
  if (content.hash) {
    push(
      '哈希',
      `<code class="audit-mono">${escapeHtml(String(content.hash).slice(0, 12))}…</code>`
    );
  }
  if (content.sourceHost) {
    push('来源主机', `<code class="audit-mono">${escapeHtml(String(content.sourceHost))}</code>`);
  }
  if (Array.isArray(content.changedFields) && content.changedFields.length) {
    push(
      '变更字段',
      escapeHtml(content.changedFields.map((field) => FIELD_LABELS[field] || field).join('、'))
    );
  }
  const entryParts = [];
  if (Number.isFinite(Number(content.added)) && Number(content.added) !== 0) {
    entryParts.push(`新增 ${Number(content.added)}`);
  }
  if (Number.isFinite(Number(content.removed)) && Number(content.removed) !== 0) {
    entryParts.push(`移除 ${Number(content.removed)}`);
  }
  if (Number.isFinite(Number(content.modified)) && Number(content.modified) !== 0) {
    entryParts.push(`修改 ${Number(content.modified)}`);
  }
  if (entryParts.length) push('条目变化', escapeHtml(entryParts.join(' · ')));
  if (!rows.length) return '';
  const note = content.versionNo
    ? '<p class="audit-note">完整内容差异请到资源版本历史查看。</p>'
    : '<p class="audit-note">版本历史未生成，仅记录字节变化。</p>';
  return `<section class="audit-section audit-content"><div class="audit-section-head"><h3>内容摘要</h3></div><dl class="log-detail-list audit-content-list">${rows.join('')}</dl>${note}${
    content.truncated ? '<p class="audit-warn">内容摘要已截断。</p>' : ''
  }</section>`;
}

function legacyDetailHtml(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
    return '<p class="audit-empty">—</p><p class="audit-note">这条日志没有可展示的详情。</p>';
  }
  const rows = [];
  for (const [key, raw] of Object.entries(detail)) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (raw === false && key !== 'enabled') continue;
    if (Array.isArray(raw) && !raw.length) continue;
    let text;
    try {
      text = detailValueText(key, raw);
    } catch {
      text = '';
    }
    if (!text) continue;
    rows.push(`<dt>${escapeHtml(DETAIL_LABELS[key] || key)}</dt><dd>${escapeHtml(text)}</dd>`);
  }
  if (!rows.length) {
    return '<p class="audit-empty">—</p><p class="audit-note">这条日志没有可展示的详情。</p>';
  }
  return `<dl class="log-detail-list audit-legacy-list">${rows.join('')}</dl>`;
}

function auditSnapshotBadge(detail, action) {
  if (!detail.snapshot) return '';
  if (action.endsWith('.delete')) return '删除前快照';
  if (action === 'resource.duplicate') return '复制快照';
  if (action.endsWith('.create') || action === 'auth.setup') return '创建快照';
  return '操作快照';
}

function auditDetailHtml(row) {
  const detail = row?.detail;
  const action = String(row?.action || '');
  const basic = `
    <dl class="log-detail-list audit-basic">
      <dt>时间</dt><dd>${escapeHtml(formatDateTime(row.createdAt))}</dd>
      <dt>操作</dt><dd>${escapeHtml(ACTION_LABELS[action] || action)} <code class="audit-action-key">${escapeHtml(action)}</code></dd>
      <dt>对象</dt><dd>${escapeHtml(row.targetName || '—')}<small class="audit-muted"> · ${escapeHtml(KIND_LABELS[row.targetType] || row.targetType || '')}</small></dd>
      <dt>账号</dt><dd>${escapeHtml(row.username || '—')}</dd>
      <dt>来源 IP</dt><dd class="audit-mono">${escapeHtml(row.ip || '—')}</dd>
      <dt>User-Agent</dt><dd class="audit-ua">${escapeHtml(row.userAgent || '—')}</dd>
      <dt>日志 ID</dt><dd>#${Number(row.id) || 0}</dd>
    </dl>`;

  if (!detail || typeof detail !== 'object' || Array.isArray(detail) || !structuredAuditDetail(detail)) {
    return `${basic}<section class="audit-section"><div class="audit-section-head"><h3>操作详情</h3></div>${legacyDetailHtml(detail)}</section><p class="audit-sensitive-note">旧版日志只记录了摘要；新日志会展示字段级变更。</p>`;
  }

  const changes = Array.isArray(detail.changes) ? detail.changes : [];
  const content = detail.content && typeof detail.content === 'object' ? detail.content : null;
  const badge = auditSnapshotBadge(detail, action);
  const snapshotSide = action.endsWith('.delete') ? 'before' : 'create';
  const parts = [];
  if (changes.length) {
    const note = detail.snapshot
      ? '<p class="audit-note">以下为操作时的安全字段快照，不是逐字段差异。</p>'
      : '';
    parts.push(
      `<section class="audit-section"><div class="audit-section-head"><h3>字段变更</h3><span class="audit-count">${changes.length} 项</span>${
        badge ? `<span class="audit-badge">${escapeHtml(badge)}</span>` : ''
      }</div>${note}<ol class="audit-change-list">${changes
        .map((entry) => auditChangeHtml(entry, { snapshotSide: detail.snapshot ? snapshotSide : '' }))
        .join('')}</ol></section>`
    );
  }
  if (content) parts.push(auditContentHtml(content));
  if (!changes.length && !content) {
    parts.push(`<p class="audit-empty">${icon('info', 14)} 本次操作没有字段级变化。</p>`);
  }
  if (
    !detail.truncated &&
    changes.length &&
    ['resource.update', 'aggregate.update', 'subscription.update', 'notification.update'].includes(action)
  ) {
    parts.push('<p class="audit-note">未列出的敏感字段本次未发生变化。</p>');
  }
  if (detail.truncated) {
    const omitted = Number(detail.omitted) || 0;
    parts.push(
      omitted > 0
        ? `<p class="audit-warn">明细较长，已省略 ${omitted} 项。</p>`
        : '<p class="audit-warn">部分字段值过长，已截断显示。</p>'
    );
  }
  return `${basic}${parts.join('')}<p class="audit-sensitive-note">密钥、密码、完整 URL 和正文只记录状态，不显示原文。</p>`;
}

function openAuditDetail(row) {
  mountModal({
    title: '操作日志详情',
    subtitle: `${ACTION_LABELS[row.action] || row.action} · ${formatDateTime(row.createdAt)}`,
    bodyHtml: auditDetailHtml(row),
    width: 640,
    drawer: true,
    trapFocus: true,
    onMount: ({ overlay, bodyEl }) => {
      overlay.classList.add('audit-drawer');
      bodyEl.classList.add('audit-drawer-body');
      bodyEl.setAttribute('tabindex', '0');
      bodyEl.setAttribute('role', 'region');
      bodyEl.setAttribute('aria-label', '操作变更明细，可使用方向键滚动');
      bodyEl.setAttribute('data-autofocus', '');
    },
  });
}

function auditPanel(data) {
  const rows = data.items.length
    ? data.items
        .map((row) => {
          return `
      <tr class="audit-row" tabindex="0" data-audit-id="${Number(row.id) || 0}" aria-label="${escapeHtml(
        `${ACTION_LABELS[row.action] || row.action || '操作'}，${row.targetName || '—'}，按 Enter 查看变更详情`
      )}">
        <td class="logs-id" title="日志 ID">#${Number(row.id) || 0}</td>
        <td class="logs-time">${escapeHtml(formatDateTime(row.createdAt))}</td>
        <td data-label="操作"><span class="logs-action ${actionClass(row.action)}">${escapeHtml(ACTION_LABELS[row.action] || row.action)}</span></td>
        <td data-label="对象">
          <div class="logs-target">
            <strong>${escapeHtml(row.targetName || '—')}</strong>
            <small>${escapeHtml(KIND_LABELS[row.targetType] || row.targetType || '')}</small>
          </div>
        </td>
        <td class="logs-detail" data-label="详情">${auditDetailCell(row)}</td>
        <td class="logs-nowrap" data-label="账号">${escapeHtml(row.username || '—')}</td>
        <td class="logs-source-cell" data-label="来源">${sourceCell(row.ip, row.userAgent)}</td>
      </tr>`;
        })
        .join('')
    : `<tr><td colspan="7" class="logs-table-empty">当前筛选条件下没有操作记录。</td></tr>`;

  return `
    <section class="logs-panel">
      <div class="logs-filters">
        ${selectFilter(
          'audit-range',
          ['7d', '30d', '90d', 'all'].map((key) => [key, RANGE_LABELS[key]]),
          view.auditRange,
          '范围'
        )}
        <label class="search logs-search">
          ${icon('search', 16)}
          <input data-search="audit" type="search" placeholder="搜索操作、对象、字段或账号"
            value="${escapeHtml(view.auditQ)}" aria-label="搜索操作日志">
        </label>
      </div>
      <article class="logs-card">
        <div class="logs-table-wrap">
          <table class="logs-table audit-table mobile-cards">
            <thead>
              <tr><th class="logs-id">ID</th><th>时间</th><th>操作</th><th>对象</th><th>详情</th><th>账号</th><th>来源</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${pagerHtml('audit', data)}
      </article>
      <p class="logs-footnote">操作日志记录字段级变更的安全值；密码、密钥、完整 URL、请求头和正文不会保存。操作日志保留 365 天。</p>
    </section>`;
}

/**
 * 「日志设置」弹窗（1.26.0）：入口从设置页迁到统计与日志页头。
 * 访问日志保留 7–365 天（留空 = 90），操作日志固定 365 天。
 */
async function openLogSettings({ onSaved, onSessionExpired } = {}) {
  let settings;
  try {
    settings = (await api.settings()).settings || {};
  } catch (err) {
    if (err.status === 401) return onSessionExpired?.();
    toast(err.message || '无法读取日志设置', 'error');
    return;
  }
  let saving = false;
  const modal = mountModal({
    title: '日志设置',
    subtitle: '访问日志的保留期；操作日志固定保留 365 天。',
    width: 460,
    trapFocus: true,
    bodyHtml: `
      <label class="field">
        <span>访问日志保留天数</span>
        <input id="log-retention" type="number" min="7" max="365" step="1"
          value="${escapeHtml(settings.logRetentionDays || '')}"
          placeholder="留空 = 默认 90 天" autocomplete="off" spellcheck="false" data-autofocus>
        <small>合法范围 7–365 天；留空回落默认 90 天。过期日志每 6 小时自动清理，保存后立即按新保留期执行。</small>
      </label>
      <div class="advanced-box">
        <p><strong>操作日志</strong></p>
        <p>固定保留 365 天，不随访问日志调整；审计记录不保存密码或密钥。</p>
      </div>
      <p class="form-note" id="log-settings-note" aria-live="polite"></p>
    `,
    footerHtml: `
      <button type="button" class="btn ghost" id="log-settings-cancel">取消</button>
      <button type="button" class="btn primary" id="log-settings-save">${icon('save', 15)}<span>保存</span></button>
    `,
  });

  const input = modal.bodyEl.querySelector('#log-retention');
  const note = modal.bodyEl.querySelector('#log-settings-note');
  const saveBtn = modal.footerEl.querySelector('#log-settings-save');
  modal.footerEl.querySelector('#log-settings-cancel').addEventListener('click', () => modal.close());

  const setNote = (text, kind = '') => {
    note.className = `form-note ${kind}`.trim();
    note.textContent = text;
  };

  saveBtn.addEventListener('click', async () => {
    if (saving) return;
    const value = String(input.value || '').trim();
    // 服务端对非法值静默忽略，前端必须先拦截，避免误以为已保存。
    if (value !== '' && (!/^\d+$/.test(value) || Number(value) < 7 || Number(value) > 365)) {
      setNote('保留天数必须是 7–365 的整数，或留空使用默认 90 天', 'error-text');
      return;
    }
    saving = true;
    saveBtn.disabled = true;
    saveBtn.querySelector('span').textContent = '保存中…';
    setNote('正在保存…');
    try {
      const saved = await api.saveSettings({ logRetentionDays: value });
      input.value = saved.settings.logRetentionDays || '';
      setNote(value === '' ? '已恢复默认保留期（90 天）' : '日志保留期已保存', 'success-text');
      toast('日志保留期已保存', 'success');
      // 让访问日志标签按新的保留期重新加载一次。
      view.keys.access = '';
      modal.close();
      onSaved?.();
      return;
    } catch (err) {
      setNote(err.message || '保存失败', 'error-text');
    } finally {
      saving = false;
      if (saveBtn.isConnected) {
        saveBtn.disabled = false;
        saveBtn.querySelector('span').textContent = '保存';
      }
    }
  });
}

export async function renderLogsPage(
  page,
  { onSessionExpired, initialTab = '', onOpenSettings } = {}
) {
  document.title = 'Sub-Deck · 统计与日志';

  // 从设置页「查看通知记录」进入时定位第 4 标签；其余入口每次挂载回到
  // 流量统计，避免上次停留的标签造成“点日志却看到旧页面”的困惑。
  view.tab = initialTab === 'notify' ? 'notify' : 'traffic';
  view.error = '';
  if (initialTab === 'notify') {
    view.notifyLimit = 20;
    view.keys.notify = '';
  }

  const tabs = [
    ['traffic', '流量统计', 'chart'],
    ['ai', 'AI 消耗', 'sparkles'],
    ['access', '访问日志', 'list'],
    ['audit', '操作日志', 'scroll'],
    ['notify', '通知记录', 'send'],
  ];

  page.innerHTML = `
    <div class="page-inner logs-page">
      <header class="page-head">
        <div class="page-title">
          <h1>统计与日志</h1>
          <p>查看公开代理订阅、规则、TVBox、书源与 AI 网关的访问量和流量，追踪后台操作，以及通知渠道的发送结果。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn ghost" data-logs-settings>
            ${icon('settings', 16)}<span>日志设置</span>
          </button>
          <button type="button" class="btn ghost" data-refresh>
            ${icon('refresh', 16)}<span>刷新</span>
          </button>
        </div>
      </header>
      <div class="tabs logs-tabs" role="tablist">
        ${tabs
          .map(
            ([key, label, iconName]) => `
          <button type="button" class="tab ${view.tab === key ? 'active' : ''}"
            data-logs-tab="${key}" role="tab" aria-selected="${view.tab === key}"
            aria-controls="logs-panel">
            ${icon(iconName, 15)}${label}
          </button>`
          )
          .join('')}
      </div>
      <div id="logs-panel" role="tabpanel" aria-label="统计与日志内容"></div>
      <p class="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="ai-token-live"></p>
    </div>`;

  const panel = page.querySelector('#logs-panel');
  const liveRegion = page.querySelector('[data-testid="ai-token-live"]');
  const refreshButton = page.querySelector('[data-refresh]');

  function currentKey() {
    if (view.tab === 'traffic') return view.trafficRange;
    if (view.tab === 'ai') return view.aiRange;
    if (view.tab === 'access') {
      return `${view.accessRange}|${view.accessKind}|${view.accessStatus}|${view.accessQ}|${view.accessCombo}|${view.accessStream ? 1 : 0}|${view.accessPage}`;
    }
    if (view.tab === 'notify') return 'all';
    return `${view.auditRange}|${view.auditQ}|${view.auditPage}`;
  }

  function updateTabs() {
    page.querySelectorAll('[data-logs-tab]').forEach((button) => {
      const active = button.dataset.logsTab === view.tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
  }

  function updateRefreshButton() {
    if (!refreshButton) return;
    refreshButton.disabled = view.loading;
    refreshButton.innerHTML = view.loading
      ? '<span class="agg-spinner"></span><span>刷新中…</span>'
      : `${icon('refresh', 16)}<span>刷新</span>`;
  }

  function updatePanelBusy() {
    if (panel) panel.setAttribute('aria-busy', view.loading ? 'true' : 'false');
  }

  function capturePanelFocus() {
    const active = document.activeElement;
    if (!active || !panel || !panel.contains(active)) return null;
    if (active.matches('[data-search]')) {
      return {
        type: 'search',
        name: active.dataset.search,
        start: active.selectionStart,
        end: active.selectionEnd,
      };
    }
    if (active.matches('[data-range]')) {
      return {
        type: 'range',
        scope: active.dataset.scope,
        range: active.dataset.range,
      };
    }
    if (active.matches('[data-viz-key]')) {
      return { type: 'viz', key: active.dataset.vizKey };
    }
    return null;
  }

  function restorePanelFocus(focus) {
    if (!focus || !panel || !panel.isConnected) return;
    let target = null;
    if (focus.type === 'search') {
      target = panel.querySelector(`[data-search="${focus.name}"]`);
    } else if (focus.type === 'range') {
      target = panel.querySelector(
        `[data-range="${focus.range}"][data-scope="${focus.scope}"]`
      );
    } else if (focus.type === 'viz') {
      target = Array.from(panel.querySelectorAll('[data-viz-key]')).find(
        (node) => node.dataset.vizKey === focus.key
      );
      // 刷新后同一时间桶仍存在则恢复；否则回到当前激活的范围按钮。
      if (!target) target = panel.querySelector('[data-range][aria-pressed="true"]');
    }
    if (!target) return;
    target.focus({ preventScroll: true });
    if (focus.type === 'search' && typeof target.setSelectionRange === 'function') {
      const length = target.value.length;
      const start = Math.min(Number(focus.start) || 0, length);
      const end = Math.min(Number(focus.end) || 0, length);
      try {
        target.setSelectionRange(start, end);
      } catch {
        /* 某些输入类型不支持选区 */
      }
    }
  }

  function paintPanel() {
    if (!panel || !page.isConnected) return;
    const focus = capturePanelFocus();
    const data = view[view.tab];
    if (view.error) {
      panel.innerHTML =
        view.tab === 'notify' ? notifyErrorHtml(view.error) : errorHtml(view.error);
    } else if (!data) {
      panel.innerHTML = view.tab === 'notify' ? notifyLoadingHtml() : loadingHtml();
    } else if (view.tab === 'traffic') {
      panel.innerHTML = trafficPanel(data);
    } else if (view.tab === 'ai') {
      panel.innerHTML = aiPanel(data);
      mountAiBudgetUsageCard(panel, { onSessionExpired });
    } else if (view.tab === 'access') {
      panel.innerHTML = accessPanel(data);
    } else if (view.tab === 'notify') {
      panel.innerHTML = notifyPanel(data);
    } else {
      panel.innerHTML = auditPanel(data);
    }
    restorePanelFocus(focus);
    updatePanelBusy();
    // 范围切换 / 首次加载 / 刷新后播报一次 Token 汇总；筛选不重新渲染，不播报。
    if (liveRegion) {
      if (view.tab === 'ai' && !view.error && view.ai?.ai) {
        const tokens = view.ai.ai.tokens || {};
        liveRegion.textContent =
          `Token 消耗已更新：总量 ${formatCount(tokens.total)}，输入 ${formatCount(tokens.billableInput)}，` +
          `输出 ${formatCount(tokens.output)}，缓存读取 ${formatCount(tokens.cacheRead)}，缓存写入 ${formatCount(tokens.cacheWrite)}`;
      } else {
        liveRegion.textContent = '';
      }
    }
  }

  /*
   * 渠道 · 模型筛选只更新明细 tbody 与组数 / 脚注，不重绘 5 张卡、调用指标
   * 与趋势，也不重新请求；卡片与趋势保持当前窗口合计。
   */
  function updateAiGroupsOnly() {
    if (!panel || !view.ai || view.tab !== 'ai') return;
    const ai = view.ai.ai || {};
    const selection = aiGroupsSelection(ai);
    const tbody = panel.querySelector('[data-testid="ai-groups-table"] tbody');
    if (tbody) tbody.innerHTML = aiGroupsRowsHtml(selection.shown);
    const count = panel.querySelector('[data-ai-groups-count]');
    if (count) count.textContent = aiGroupsCountText(selection);
    const notes = panel.querySelector('[data-ai-groups-footnotes]');
    if (notes) notes.innerHTML = aiGroupsFootnotesHtml(ai, selection.selectedCombo);
    const select = panel.querySelector('[data-filter="ai-combo"]');
    if (select && select.value !== view.aiCombo) select.value = view.aiCombo;
  }

  function updateAiUnitOnly() {
    if (!panel || !view.ai || view.tab !== 'ai') return;
    const ai = view.ai.ai || {};
    const selection = aiUnitSelection(ai);
    const totals = aiUnitTotals(ai, selection);
    const cards = panel.querySelector('[data-testid="ai-unit-cards"]');
    if (cards) cards.innerHTML = aiUnitCardsHtml(totals);
    const meta = panel.querySelector('[data-testid="ai-unit-meta"]');
    if (meta) meta.textContent = aiUnitMetaText(totals);
    const tbody = panel.querySelector('[data-testid="ai-unit-table"] tbody');
    if (tbody) tbody.innerHTML = aiUnitRowsHtml(selection.shown);
    const count = panel.querySelector('[data-ai-unit-count]');
    if (count) count.textContent = aiUnitCountText(selection);
    const select = panel.querySelector('[data-filter="ai-unit-combo"]');
    if (select && select.value !== view.aiUnitCombo) select.value = view.aiUnitCombo;
  }

  async function load(force = false) {
    const tab = view.tab;
    const key = currentKey();
    // 刷新按钮或从设置页跳转时回到首屏 20 条；「显示更多」只改前端上限，
    // 不重复请求 API（GET /api/notification-deliveries 仍最多 100 条）。
    if (force && tab === 'notify') view.notifyLimit = 20;
    if (!force && view.keys[tab] === key && view[tab]) {
      view.error = '';
      paintPanel();
      return;
    }
    const seq = ++view.seq;
    const hasData = Boolean(view[tab]);
    view.loading = true;
    view.error = '';
    // 已有数据时保留当前面板，避免刷新或输入搜索词期间控件被替换、失去焦点。
    if (!hasData) paintPanel();
    else updatePanelBusy();
    updateRefreshButton();
    try {
      let data;
      if (tab === 'traffic') {
        // tz：浏览器时区偏移（分钟，东八区 = 480），服务端按它分桶，
        // 保证图表桶标签与日志列表的本地时间列一致，不依赖容器 TZ。
        data = await api.trafficStats({
          range: view.trafficRange,
          tz: -new Date().getTimezoneOffset(),
        });
      } else if (tab === 'ai') {
        data = await api.trafficStats({
          range: view.aiRange,
          tz: -new Date().getTimezoneOffset(),
        });
      } else if (tab === 'access') {
        // kind=ai 时模型/渠道下拉选项取自同窗口流量统计的 ai.accessChannels
        // （未过滤来源，保留未记录渠道），不新增 API；统计请求失败不影响
        // 日志列表本身。90d 超出统计范围上限，用 30d 窗口的选项近似。
        const wantModels = view.accessKind === 'ai';
        const statsRange = view.accessRange === '90d' ? '30d' : view.accessRange;
        const modelKey = `${view.accessKind}|${statsRange}`;
        const [logsData, statsData] = await Promise.all([
          api.accessLogs({
            range: view.accessRange,
            kind: view.accessKind,
            status: view.accessStatus,
            q: view.accessQ,
            stream: wantModels && view.accessStream ? '1' : '',
            ...(wantModels ? accessComboQuery() : {}),
            page: view.accessPage,
          }),
          wantModels && view.comboOptionsKey !== modelKey
            ? api
                .trafficStats({ range: statsRange, tz: -new Date().getTimezoneOffset() })
                .catch(() => null)
            : Promise.resolve(undefined),
        ]);
        data = logsData;
        if (statsData?.ai) {
          view.comboOptions = [];
          const seenCombos = new Set();
          /*
           * 访问日志必须保留「未记录渠道」筛选，使用独立的未过滤来源；
           * ai.channels 已按 FR-9 隐藏不可归属分组，不能复用于此处。
           */
          const accessChannels = Array.isArray(statsData.ai.accessChannels)
            ? statsData.ai.accessChannels
            : (statsData.ai.channels || []);
          for (const item of accessChannels) {
            const value = comboValue(item.channelKey, item.model);
            if (seenCombos.has(value)) continue;
            seenCombos.add(value);
            view.comboOptions.push({
              channelKey: item.channelKey || '',
              model: item.model || '',
              channel: item.channel || '未记录渠道',
            });
          }
          view.comboOptionsKey = modelKey;
        } else if (!wantModels) {
          view.comboOptionsKey = '';
        }
        view.accessPage = Number(data.page) || 1;
      } else if (tab === 'notify') {
        data = await api.notificationDeliveries();
        if (!Array.isArray(data.items)) data.items = [];
        view.notifyLimit = Math.min(view.notifyLimit, Math.max(20, data.items.length));
      } else {
        data = await api.auditLogs({
          range: view.auditRange,
          q: view.auditQ,
          page: view.auditPage,
        });
        view.auditPage = Number(data.page) || 1;
      }
      if (seq !== view.seq) return;
      view[tab] = data;
      view.keys[tab] = currentKey();
    } catch (err) {
      if (seq !== view.seq) return;
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      view.error = err.message || '日志加载失败';
    } finally {
      if (seq === view.seq) {
        view.loading = false;
        paintPanel();
        updateRefreshButton();
      }
    }
  }

  const scheduleSearch = debounce((tab, value) => {
    if (tab === 'access') {
      view.accessQ = String(value || '').trim();
      view.accessPage = 1;
    } else {
      view.auditQ = String(value || '').trim();
      view.auditPage = 1;
    }
    if (view.tab === tab) load();
  }, 320);

  page.addEventListener('click', (event) => {
    // Token 口径说明：静态文案弹层，不重新请求统计接口。
    const helpTrigger = event.target.closest('[data-help-scope="ai-token"]');
    if (helpTrigger) {
      openHelpDialog({
        trigger: helpTrigger,
        title: 'Token 口径说明',
        bodyHtml: aiTokenHelpHtml(),
        scope: 'ai-token',
      });
      return;
    }

    // 点击操作日志行 → 字段级详情抽屉（1.27.0）。
    const auditRow = event.target.closest('[data-audit-id]');
    if (auditRow && view.tab === 'audit' && view.audit?.items) {
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const selection = window.getSelection ? String(window.getSelection()) : '';
      if (selection) return;
      const id = Number(auditRow.dataset.auditId) || 0;
      const row = view.audit.items.find((item) => Number(item.id) === id);
      if (!row) {
        toast('日志记录已刷新，请重试', 'error');
        return;
      }
      auditRow.focus({ preventScroll: true });
      openAuditDetail(row);
      return;
    }

    // 点击访问日志行 → 右侧详情抽屉（1.13.0）。
    const logRow = event.target.closest('[data-log-id]');
    if (logRow && view.access?.items) {
      const id = Number(logRow.dataset.logId) || 0;
      const row = view.access.items.find((item) => Number(item.id) === id);
      if (row) openLogDetail(row);
      return;
    }

    const tabButton = event.target.closest('[data-logs-tab]');
    if (tabButton) {
      view.tab = tabButton.dataset.logsTab;
      view.error = '';
      updateTabs();
      paintPanel();
      load();
      return;
    }

    const rangeButton = event.target.closest('[data-range]');
    if (rangeButton) {
      const scope = rangeButton.dataset.scope;
      const range = rangeButton.dataset.range;
      if (scope === 'traffic') view.trafficRange = range;
      else if (scope === 'ai') view.aiRange = range;
      else return;
      page.querySelectorAll(`[data-scope="${scope}"]`).forEach((button) => {
        const active = button.dataset.range === range;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      load();
      return;
    }

    const notifyMore = event.target.closest('[data-notify-more]');
    if (notifyMore) {
      view.notifyLimit = Math.min(100, view.notifyLimit + 20);
      paintPanel();
      const nextMore = panel.querySelector('[data-notify-more]');
      if (nextMore) nextMore.focus({ preventScroll: true });
      else {
        panel.setAttribute('tabindex', '-1');
        panel.focus({ preventScroll: true });
      }
      return;
    }

    const openNotifySettings = event.target.closest('[data-open-notify-settings]');
    if (openNotifySettings) {
      onOpenSettings?.();
      return;
    }

    const retry = event.target.closest('[data-retry]');
    if (retry) {
      load(true);
      return;
    }

    if (event.target.closest('[data-refresh]')) {
      load(true);
      return;
    }

    if (event.target.closest('[data-logs-settings]')) {
      void openLogSettings({
        onSessionExpired,
        onSaved: () => {
          if (view.tab === 'access') {
            view.keys.access = '';
            void load(true);
          }
        },
      });
      return;
    }

    const pageButton = event.target.closest('[data-page-dir]');
    if (pageButton) {
      const tab = pageButton.dataset.pageTab;
      const direction = Number(pageButton.dataset.pageDir) || 0;
      const data = view[tab];
      if (!data || !data.totalPages) return;
      if (tab === 'access') {
        view.accessPage = Math.max(1, Math.min(data.totalPages, view.accessPage + direction));
      } else {
        view.auditPage = Math.max(1, Math.min(data.totalPages, view.auditPage + direction));
      }
      load();
    }
  });

  // 操作日志行键盘可达：Enter / Space 打开详情，焦点由 mountModal 关闭后恢复。
  page.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const rowEl = event.target.closest?.('[data-audit-id]');
    if (!rowEl || event.target !== rowEl || view.tab !== 'audit' || !view.audit?.items) return;
    event.preventDefault();
    const id = Number(rowEl.dataset.auditId) || 0;
    const row = view.audit.items.find((item) => Number(item.id) === id);
    if (!row) {
      toast('日志记录已刷新，请重试', 'error');
      return;
    }
    rowEl.focus({ preventScroll: true });
    openAuditDetail(row);
  });

  page.addEventListener('change', (event) => {
    const select = event.target.closest('[data-filter]');
    if (!select) return;
    const filter = select.dataset.filter;
    if (filter === 'access-range') {
      view.accessRange = select.value;
      view.accessPage = 1;
    } else if (filter === 'access-kind') {
      view.accessKind = select.value;
      // 渠道 · 模型 / 流式筛选只对 AI 网关有意义，切走时重置，避免隐形过滤。
      if (select.value !== 'ai') {
        view.accessCombo = '';
        view.accessComboLabel = '';
        view.accessStream = false;
      }
      view.accessPage = 1;
    } else if (filter === 'access-combo') {
      view.accessCombo = select.value;
      view.accessComboLabel = select.selectedOptions?.[0]?.textContent || '';
      view.accessPage = 1;
    } else if (filter === 'access-stream') {
      view.accessStream = Boolean(select.checked);
      view.accessPage = 1;
    } else if (filter === 'access-status') {
      view.accessStatus = select.value;
      view.accessPage = 1;
    } else if (filter === 'ai-combo') {
      // AI 消耗的筛选只作用于明细表，不重新请求统计接口，也不重绘卡片与趋势。
      view.aiCombo = select.value;
      view.aiComboLabel = select.selectedOptions?.[0]?.textContent || '';
      updateAiGroupsOnly();
      return;
    } else if (filter === 'ai-unit-combo') {
      // 单位用量筛选同时更新四张单位卡、估算摘要与单位明细，不影响 Token 区。
      view.aiUnitCombo = select.value;
      view.aiUnitComboLabel = select.selectedOptions?.[0]?.textContent || '';
      updateAiUnitOnly();
      return;
    } else if (filter === 'audit-range') {
      view.auditRange = select.value;
      view.auditPage = 1;
    }
    load();
  });

  page.addEventListener('input', (event) => {
    const input = event.target.closest('[data-search]');
    if (!input) return;
    scheduleSearch(input.dataset.search, input.value);
  });

  updateTabs();
  updateRefreshButton();
  await load(true);
}
