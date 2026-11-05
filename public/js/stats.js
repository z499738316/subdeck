import { api } from './api.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  formatDateTime,
  timeAgo,
  debounce,
  mountModal,
} from './ui.js';

const ACCESS_KIND_LABELS = {
  subscription: '订阅链接',
  rules: '代理规则',
  replacerule: '书源净化规则',
  tocrule: '书源目录规则',
  tvbox: 'TVBox',
  booksource: '书源合集',
  raw: '通用文件',
  ai: 'AI 网关',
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
  'settings.update': '更新系统设置',
  'aggregate.create': '新建聚合',
  'aggregate.update': '更新聚合',
  'aggregate.delete': '删除聚合',
  'aggregate.enable': '启用聚合',
  'aggregate.disable': '停用聚合',
  'subscription.create': '新建代理订阅',
  'subscription.update': '更新代理订阅',
  'subscription.delete': '删除代理订阅',
  'subscription.enable': '启用代理订阅',
  'subscription.disable': '停用代理订阅',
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

const FIELD_LABELS = {
  aiBaseUrl: 'AI 接口地址',
  aiModel: 'AI 模型',
  aiApiKey: 'AI 密钥',
  publicBaseUrl: '公开地址',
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
  accessRange: '7d',
  accessKind: '',
  accessStatus: 'all',
  accessQ: '',
  accessModel: '',
  accessStream: false,
  accessPage: 1,
  auditRange: '30d',
  auditQ: '',
  auditPage: 1,
  notifyLimit: 20,
  traffic: null,
  access: null,
  audit: null,
  notify: null,
  keys: { traffic: '', access: '', audit: '', notify: '' },
  // 模型下拉选项：来自当前窗口的流量统计（stats.ai.models），不新增 API。
  modelOptions: [],
  modelOptionsKey: '',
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
function chartFigureHtml(series, valueKey, { title, format, tip, tableHtml }) {
  const maxValue = Math.max(0, ...series.map((point) => Number(point[valueKey]) || 0));
  const scaleMax = niceMax(maxValue);
  const ticks = [scaleMax, scaleMax / 2, 0];

  const columns = series
    .map((point) => {
      const value = Number(point[valueKey]) || 0;
      const height = value > 0 ? Math.max(1.5, (value / scaleMax) * 100) : 0;
      const tipText = tip ? tip(point, value) : `${point.label} · ${format(value)}`;
      return `
        <button type="button" class="viz-col" data-tip="${escapeHtml(tipText)}"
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
 * AI Token 消耗趋势（1.13.1）：柱高是每个时间桶的输入 + 输出合计，悬停与
 * 数据表再拆分输入/输出。口径由服务端 logs.js 计算，与「Token 总量」一致：
 * 不含 count_tokens 请求。窗口内没有 token 消耗时返回空串，不占版面。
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
        <td class="num">${formatCount(point.total)}</td>
      </tr>`
    )
    .join('');
  const tableHtml = `
            <table>
              <thead><tr><th>时间</th><th class="num">输入</th><th class="num">输出</th><th class="num">合计</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>`;
  return chartFigureHtml(series, 'total', {
    title: 'Token 消耗',
    format: (value) => `${formatCount(value)} tokens`,
    tip: (point) =>
      `${point.label} · 合计 ${formatCount(point.total)}（↓${formatCount(point.input)} ↑${formatCount(point.output)}）`,
    tableHtml,
  });
}

/**
 * 统计页 AI 消耗区块（1.13.0）：调用数 / token 总量（↓输入 ↑输出分列）/
 * 平均首字时间 / 流式占比 + token 消耗趋势图（1.13.1）+ 按模型明细表。
 * 窗口内没有 AI 请求时整块隐藏。
 * avgFirstByteMs=0 表示没有采集到首字时间（老数据），渲染 '—'。
 */
function aiSectionHtml(ai) {
  if (!ai || !ai.requests) return '';
  const streamPercent = `${Math.round((Number(ai.streamRatio) || 0) * 100)}%`;
  const tokenChart = tokenChartHtml(ai);
  const tiles = `
    <div class="logs-stats">
      <div class="logs-stat">
        <span class="logs-stat-label">AI 调用数</span>
        <strong class="logs-stat-value">${formatCount(ai.requests)}</strong>
        <small>${ai.countRequests ? `含 Token 计数 ${formatCount(ai.countRequests)} 次` : '失败 ' + formatCount(ai.errors) + ' 次'}</small>
      </div>
      <div class="logs-stat">
        <span class="logs-stat-label">Token 总量</span>
        <strong class="logs-stat-value">${formatCount((ai.tokens?.input || 0) + (ai.tokens?.output || 0))}</strong>
        <small class="ai-tokens-split"><span class="in">↓${formatCount(ai.tokens?.input)}</span><span class="out">↑${formatCount(ai.tokens?.output)}</span></small>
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
    </div>`;

  const rows = ai.models?.length
    ? ai.models
        .map(
          (item) => `
      <tr>
        <td data-label="模型"><strong>${escapeHtml(item.model || '（未记录）')}</strong></td>
        <td class="num" data-label="请求">${formatCount(item.requests)}</td>
        <td class="num" data-label="Tokens"><span class="ai-tokens-split"><span class="in">↓${formatCount(item.inputTokens)}</span><span class="out">↑${formatCount(item.outputTokens)}</span></span></td>
        <td class="num" data-label="失败">${item.errors ? `<span class="logs-status error">${formatCount(item.errors)}</span>` : '<span class="logs-muted">0</span>'}</td>
        <td class="num logs-nowrap" data-label="平均首字">${item.avgFirstByteMs ? formatDuration(item.avgFirstByteMs) : '—'}</td>
        <td class="num" data-label="流式">${formatPercent(item.streamRequests, item.requests)}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="logs-table-empty">没有按模型的明细。</td></tr>';

  return `
    <article class="logs-card">
      <header class="logs-card-head">
        <div><h2>AI 消耗</h2><p>同一时间窗口内 AI 网关的调用量、token 与响应速度</p></div>
      </header>
      ${tiles}
      ${
        tokenChart
          ? `<div class="logs-subchart">
              <header class="logs-subchart-head">
                <div>
                  <h3>Token 消耗趋势</h3>
                  <p>每个时间桶的输入与输出 token 合计，不含 Token 计数请求</p>
                </div>
                <span class="viz-total">合计 ↓${formatCount(ai.tokens?.input)} ↑${formatCount(ai.tokens?.output)}</span>
              </header>
              ${tokenChart}
            </div>`
          : ''
      }
      <div class="logs-table-wrap">
        <table class="logs-table mobile-cards">
          <thead><tr><th>模型</th><th class="num">请求</th><th class="num">Tokens ↓输入 ↑输出</th><th class="num">失败</th><th class="num">平均首字</th><th class="num">流式</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </article>`;
}

/**
 * 统计页 AI 区块的组装：总量卡片、Token 趋势与按模型明细。
 * 模型可用性已移到「资源配置 → AI 模型」卡片的「可用性」按钮，
 * 按单个资源归属统计，不再放在这里做全局聚合。
 */

function trafficPanel(data) {
  const totals = data.totals;
  const errorRate = formatPercent(totals.errors, totals.requests);
  const aiShare = formatPercent(totals.aiRequests, totals.requests);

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
      <div class="logs-stat">
        <span class="logs-stat-label">AI 网关调用</span>
        <strong class="logs-stat-value">${formatCount(totals.aiRequests)}</strong>
        <small>占全部请求 ${aiShare}</small>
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
      ${aiSectionHtml(data.ai)}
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

  // 模型下拉与「只看流式」只在类型 = AI 网关时出现，其余类型筛选不受影响。
  // 选项来自当前窗口流量统计的 models 列表；已选中的模型即使不在
  // 统计前 12 名也保留为选项，避免下拉回显丢失。
  const modelChoices = [...view.modelOptions];
  if (view.accessModel && !modelChoices.includes(view.accessModel)) {
    modelChoices.push(view.accessModel);
  }
  const aiFilters =
    view.accessKind === 'ai'
      ? `
        ${selectFilter(
          'access-model',
          [['', '全部模型'], ...modelChoices.map((model) => [model, model])],
          view.accessModel,
          '模型'
        )}
        <label class="logs-filter-check">
          <input type="checkbox" data-filter="access-stream" ${view.accessStream ? 'checked' : ''}>
          <span>只看流式</span>
        </label>`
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
      <p class="logs-footnote">访问日志保留 ${Number(data.retentionDays) || 90} 天（可在系统设置调整），查询参数不会记录，公开链接中的 token 不会进入日志。点击行可查看完整详情。</p>
    </section>`;
}

function detailText(detail) {
  if (!detail || typeof detail !== 'object') return '';
  const parts = [];
  for (const [key, raw] of Object.entries(detail)) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (raw === false && key !== 'enabled') continue;
    if (Array.isArray(raw) && !raw.length) continue;
    const label = DETAIL_LABELS[key] || key;
    let value;
    if (key === 'kind' || key === 'desiredKind') {
      value = KIND_LABELS[raw] || raw;
    } else if (key === 'source') {
      value = raw === 'remote' ? '第三方链接' : '手动填写';
    } else if (key === 'bytes') {
      value = formatBytes(raw);
    } else if (key === 'fields' && Array.isArray(raw)) {
      value = raw.map((field) => FIELD_LABELS[field] || field).join('、');
    } else if (key === 'subscriptions') {
      value = `${Number(raw) || 0} 个`;
    } else if (key === 'copiedFrom') {
      value = `#${raw}`;
    } else if (key === 'protocol') {
      value = PROTOCOL_LABELS[raw] || raw;
    } else if (key === 'request_type') {
      value = REQUEST_TYPE_LABELS[raw] || String(raw);
    } else if (key === 'cache' && typeof raw === 'object') {
      value = `读 ${formatTokens(raw.read_tokens)} · 写 ${formatTokens(raw.creation_tokens)}`;
    } else if (key === 'error' && typeof raw === 'object') {
      const type = ERROR_TYPE_LABELS[raw.type] || raw.type || '未知错误';
      const upstream = raw.code ? `，上游状态 ${raw.code}` : '';
      value = `${type}${upstream}，返回状态 ${raw.status_code || 0}`;
    } else if (key === 'enabled') {
      value = raw ? '已启用' : '已停用';
    } else if (raw === true) {
      value = '是';
    } else if (raw === false) {
      value = '否';
    } else if (Array.isArray(raw)) {
      value = raw.join('、');
    } else if (typeof raw === 'object') {
      // 未识别的嵌套对象兜底序列化，避免渲染成 [object Object]。
      try {
        value = JSON.stringify(raw);
      } catch {
        value = String(raw);
      }
    } else {
      value = String(raw);
    }
    parts.push(`${label}：${value}`);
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
    push('上游资源', row.detail?.upstream_resource || row.detail?.modelName || '');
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
  });
}

/* ------------------------- 通知记录（第 4 标签） ------------------------- */

const NOTIFY_EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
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

function auditPanel(data) {
  const rows = data.items.length
    ? data.items
        .map((row) => {
          const detail = detailText(row.detail);
          return `
      <tr>
        <td class="logs-id" title="日志 ID">#${Number(row.id) || 0}</td>
        <td class="logs-time">${escapeHtml(formatDateTime(row.createdAt))}</td>
        <td data-label="操作"><span class="logs-action ${actionClass(row.action)}">${escapeHtml(ACTION_LABELS[row.action] || row.action)}</span></td>
        <td data-label="对象">
          <div class="logs-target">
            <strong>${escapeHtml(row.targetName || '—')}</strong>
            <small>${escapeHtml(KIND_LABELS[row.targetType] || row.targetType || '')}</small>
          </div>
        </td>
        <td class="logs-detail" data-label="详情">${detail ? escapeHtml(detail) : '<span class="logs-muted">—</span>'}</td>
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
          <input data-search="audit" type="search" placeholder="搜索操作、对象或账号"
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
      <p class="logs-footnote">操作日志保留 ${365} 天，只记录配置变更、登录和密钥查看等动作，不保存密码、API Key 或订阅内容。</p>
    </section>`;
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
    </div>`;

  const panel = page.querySelector('#logs-panel');
  const refreshButton = page.querySelector('[data-refresh]');

  function currentKey() {
    if (view.tab === 'traffic') return view.trafficRange;
    if (view.tab === 'access') {
      return `${view.accessRange}|${view.accessKind}|${view.accessStatus}|${view.accessQ}|${view.accessModel}|${view.accessStream ? 1 : 0}|${view.accessPage}`;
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
    } else if (view.tab === 'access') {
      panel.innerHTML = accessPanel(data);
    } else if (view.tab === 'notify') {
      panel.innerHTML = notifyPanel(data);
    } else {
      panel.innerHTML = auditPanel(data);
    }
    restorePanelFocus(focus);
    updatePanelBusy();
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
      } else if (tab === 'access') {
        // kind=ai 时模型下拉选项取自同窗口的流量统计（stats.ai.models，
        // 不新增 API）；统计请求失败不影响日志列表本身。90d 超出统计
        // 范围上限，用 30d 窗口的模型列表近似。
        const wantModels = view.accessKind === 'ai';
        const statsRange = view.accessRange === '90d' ? '30d' : view.accessRange;
        const modelKey = `${view.accessKind}|${statsRange}`;
        const [logsData, statsData] = await Promise.all([
          api.accessLogs({
            range: view.accessRange,
            kind: view.accessKind,
            status: view.accessStatus,
            q: view.accessQ,
            model: wantModels ? view.accessModel : '',
            stream: wantModels && view.accessStream ? '1' : '',
            page: view.accessPage,
          }),
          wantModels && view.modelOptionsKey !== modelKey
            ? api
                .trafficStats({ range: statsRange, tz: -new Date().getTimezoneOffset() })
                .catch(() => null)
            : Promise.resolve(undefined),
        ]);
        data = logsData;
        if (statsData?.ai?.models) {
          view.modelOptions = statsData.ai.models.map((item) => item.model).filter(Boolean);
          view.modelOptionsKey = modelKey;
        } else if (!wantModels) {
          view.modelOptionsKey = '';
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
      if (scope !== 'traffic') return;
      view.trafficRange = range;
      page.querySelectorAll('[data-scope="traffic"]').forEach((button) => {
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

  page.addEventListener('change', (event) => {
    const select = event.target.closest('[data-filter]');
    if (!select) return;
    const filter = select.dataset.filter;
    if (filter === 'access-range') {
      view.accessRange = select.value;
      view.accessPage = 1;
    } else if (filter === 'access-kind') {
      view.accessKind = select.value;
      // 模型/流式筛选只对 AI 网关有意义，切走时重置，避免隐形过滤。
      if (select.value !== 'ai') {
        view.accessModel = '';
        view.accessStream = false;
      }
      view.accessPage = 1;
    } else if (filter === 'access-model') {
      view.accessModel = select.value;
      view.accessPage = 1;
    } else if (filter === 'access-stream') {
      view.accessStream = Boolean(select.checked);
      view.accessPage = 1;
    } else if (filter === 'access-status') {
      view.accessStatus = select.value;
      view.accessPage = 1;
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
