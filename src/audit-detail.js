import { createResourceAudit } from './modules/audit-detail/resources/index.js';
import { createBookSourceHeaderAudit } from './modules/audit-detail/resources/headers.js';
import { createAggregateAudit } from './modules/audit-detail/aggregates/index.js';
import { createSubscriptionAudit } from './modules/audit-detail/subscriptions/index.js';
import { createNotificationAudit } from './modules/audit-detail/notifications/index.js';
import { createAiAudit } from './modules/audit-detail/ai/index.js';

/*
 * 操作日志字段级明细（1.27.0）。
 *
 * 所有写操作只通过本模块生成 detail：白名单字段、集中脱敏、语义化 8KB 裁剪。
 * 约束（见 01-requirements §4/§6）：
 * - detail 始终是合法 JSON；禁止截断 JSON 字符串；
 * - 密钥/密码/header 值/正文永不落库，只落状态；
 * - URL 只保留 scheme://host[:port]/path，订阅地址只保留 host，通知地址只保留 origin；
 * - 任何返回值都不得包含敏感原文；buildAuditDetail 只序列化白名单结构。
 */

export const AUDIT_DETAIL_VERSION = 1;
export const AUDIT_DETAIL_MAX = 8000;
export const AUDIT_DETAIL_BUDGET = 7800;

const ALLOWED_TYPES = new Set([
  'text',
  'bool',
  'number',
  'enum',
  'url',
  'secret',
  'members',
  'list',
  'length',
  'headers',
  'code',
]);
const SECRET_STATUSES = new Set(['set', 'updated', 'cleared', 'copied']);

// P0：裁剪时永不主动丢弃（内容摘要单独处理）。
const P0_FIELDS = new Set([
  'name',
  'slug',
  'enabled',
  'accessToken',
  'ai.apiKey',
  'headerValue',
  'token',
  'signingSecret',
  'ntfyToken',
  'barkKey',
  'gotifyToken',
]);
// P2：最先丢弃的字段（计费、options、标签、事件、描述/备注长度、间隔）。
const P2_FIELDS = new Set([
  'tag',
  'events',
  'process',
  'description',
  'remark',
  'interval',
  'sourceInterval',
]);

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
  'ai.modelType': '模型类型',
  'ai.capabilities': '能力',
  'ai.typeConfig': '类型专属配置',
  'ai.limits': '通用限制',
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
  'ai.pricing.request': '每次请求价格',
  'ai.pricing.multiplier': '计费倍率',
  'ai.pricing.unit': '计费单位',
  'ai.pricing.unitSize': '单位数量',
  'ai.pricing.unitPrice': '单位单价',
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
  'config.scene': '网关场景',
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

/* ----------------------------- 基础清洗 ----------------------------- */

function sliceCodePoints(text, max) {
  if (max <= 0) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 有意把 C0 控制字符和 DEL 清洗成空格
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function clampText(value, max) {
  const text = normalizeText(value);
  const chars = Array.from(text);
  if (chars.length > max) {
    return { value: chars.slice(0, max).join(''), truncated: true };
  }
  return { value: text, truncated: false };
}

function clampExtra(value, max = 500) {
  return clampText(value, max).value;
}

function asFiniteInt(value, { min = null, max = null } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  const int = Math.trunc(n);
  if (min !== null && int < min) return min;
  if (max !== null && int > max) return max;
  return int;
}

function sanitizeList(raw, maxItems, maxItem) {
  const input = Array.isArray(raw) ? raw : [];
  let truncated = false;
  const values = [];
  for (const item of input) {
    if (values.length >= maxItems) {
      truncated = true;
      break;
    }
    if (item === undefined || item === null) continue;
    if (typeof item === 'object') continue; // 绝不产生 [object Object]
    const text = clampText(item, maxItem);
    if (!text.value) continue;
    if (text.truncated) truncated = true;
    values.push(text.value);
  }
  if (input.length > maxItems) truncated = true;
  return { values, truncated };
}

/** URL 掩码：scheme://host[:port]/path；去 userinfo/query/fragment，疑似 token 路径段替换为 ***。 */
export function maskUrl(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  const path = String(parsed.pathname || '')
    .split('/')
    .map((segment) => (/^[A-Za-z0-9_-]{24,}$/.test(segment) ? '***' : segment))
    .join('/');
  return `${parsed.protocol}//${parsed.host}${path}`;
}

/** 订阅来源只保留 host，多行去重，最多 5 个。 */
export function maskHostList(raw) {
  const lines = String(raw == null ? '' : raw)
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const hosts = [];
  for (const line of lines) {
    try {
      const parsed = new URL(line);
      if (!parsed.host || hosts.includes(parsed.host)) continue;
      hosts.push(parsed.host);
    } catch {
      /* 忽略无法解析的地址 */
    }
    if (hosts.length >= 5) break;
  }
  return hosts.join('、');
}

export function maskHost(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  try {
    return new URL(text).host || '';
  } catch {
    return '';
  }
}

/* ----------------------------- 结构构建 ----------------------------- */

function entryPriority(entry) {
  if (P0_FIELDS.has(entry.field)) return 0;
  // 模式变化比普通计费字段更重要，避免大额价格/表达式明细把它裁掉。
  if (entry.field === 'ai.pricing.mode') return 0;
  if (P2_FIELDS.has(entry.field)) return 2;
  if (entry.field.startsWith('ai.pricing.') || entry.field.startsWith('options.')) return 2;
  return 1;
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const field = clampText(raw.field, 120).value;
  if (!field) return null;
  const label = clampText(raw.label, 60).value || FIELD_LABELS[field] || field;
  const type = ALLOWED_TYPES.has(raw.type) ? raw.type : 'text';
  if (type === 'secret' || raw.secret === true) {
    return {
      entry: {
        field,
        label,
        type: 'secret',
        secret: true,
        change: SECRET_STATUSES.has(raw.change) ? raw.change : 'updated',
      },
      truncated: false,
    };
  }

  const entry = { field, label, type };
  let truncated = Boolean(raw.truncated);

  truncated = sanitizeEntryValues(raw, entry, truncated);
  if (truncated) entry.truncated = true;
  return { entry, truncated };
}

function sanitizeEntryValues(raw, entry, truncated) {
  const type = entry.type;
  if (type === 'members') {
    const from = asFiniteInt(raw.from, { min: 0 });
    const to = asFiniteInt(raw.to, { min: 0 });
    if (from !== undefined) entry.from = from;
    if (to !== undefined) entry.to = to;
    if (raw.added !== undefined) {
      const added = sanitizeList(raw.added, 20, 80);
      if (added.values.length) entry.added = added.values;
      if (added.truncated) truncated = true;
    }
    if (raw.removed !== undefined) {
      const removed = sanitizeList(raw.removed, 20, 80);
      if (removed.values.length) entry.removed = removed.values;
      if (removed.truncated) truncated = true;
    }
  } else if (type === 'list' || type === 'headers') {
    for (const side of ['from', 'to']) {
      if (raw[side] === undefined) continue;
      const list = sanitizeList(raw[side], 20, 80);
      entry[side] = list.values;
      if (list.truncated) truncated = true;
    }
  } else if (type === 'bool') {
    if (typeof raw.from === 'boolean') entry.from = raw.from;
    if (typeof raw.to === 'boolean') entry.to = raw.to;
  } else {
    const max = type === 'url' ? 500 : type === 'code' ? 2000 : 200;
    for (const side of ['from', 'to']) {
      if (raw[side] === undefined || raw[side] === null) continue;
      if (typeof raw[side] === 'number' && Number.isFinite(raw[side])) {
        entry[side] = raw[side];
        continue;
      }
      if (typeof raw[side] === 'boolean') {
        entry[side] = raw[side];
        continue;
      }
      const value = clampText(raw[side], max);
      entry[side] = value.value;
      if (value.truncated) truncated = true;
    }
  }
  return truncated;
}

function sanitizeContent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const content = {};
  const bytes = asFiniteInt(raw.bytes, { min: 0 });
  if (bytes !== undefined) content.bytes = bytes;
  const bytesDelta = asFiniteInt(raw.bytesDelta);
  if (bytesDelta !== undefined) content.bytesDelta = bytesDelta;
  for (const key of ['added', 'removed', 'modified']) {
    const value = asFiniteInt(raw[key], { min: 0 });
    if (value !== undefined) content[key] = value;
  }
  const versionNo = asFiniteInt(raw.versionNo, { min: 1 });
  if (versionNo !== undefined) content.versionNo = versionNo;
  const previousVersionNo = asFiniteInt(raw.previousVersionNo, { min: 1 });
  if (previousVersionNo !== undefined) content.previousVersionNo = previousVersionNo;
  if (typeof raw.hash === 'string' && /^[a-f0-9]{8,128}$/i.test(raw.hash)) {
    content.hash = raw.hash.slice(0, 16);
  }
  if (raw.changedFields !== undefined) {
    const fields = sanitizeList(raw.changedFields, 20, 40);
    if (fields.values.length) content.changedFields = fields.values;
  }
  const sourceHost = clampText(raw.sourceHost, 200).value;
  if (sourceHost) content.sourceHost = sourceHost;
  if (raw.truncated === true) content.truncated = true;
  return Object.keys(content).length ? content : null;
}

function sanitizeExtra(extra) {
  const out = {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
  for (const [key, value] of Object.entries(extra)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') out[key] = clampExtra(value, 500);
    else if (Array.isArray(value)) {
      // 旧版 detail 的 events/fields 允许空数组，保留旧形状。
      out[key] = sanitizeList(value, 20, 80).values;
    }
  }
  return out;
}

function statusText(status) {
  if (status === 'set') return '已设置';
  if (status === 'updated') return '已更新';
  if (status === 'cleared') return '已清除';
  if (status === 'copied') return '随复制保留';
  return '状态已记录';
}

function changeLabel(entry) {
  return entry.label || FIELD_LABELS[entry.field] || entry.field;
}

function deriveSummary(changes, content) {
  if (changes.length === 1 && changes[0].secret) {
    return `${changeLabel(changes[0])}${statusText(changes[0].change)}`;
  }
  const labels = [];
  for (const entry of changes) {
    const label = changeLabel(entry);
    labels.push(entry.secret ? `${label}${statusText(entry.change)}` : label);
  }
  if (content) {
    const contentLabel = content.versionNo ? `内容（v${content.versionNo}）` : '内容';
    labels.push(contentLabel);
  }
  const unique = [...new Set(labels)];
  if (!unique.length) return '无字段变化';
  return unique.slice(0, 6).join('、');
}

function materialize({
  summary,
  snapshot,
  changes,
  content,
  extra,
  omitted,
  summaryCap,
  truncated,
}) {
  const fullText = `${summary}${omitted > 0 ? ` · 等 ${omitted} 项` : ''}`;
  const clipped = sliceCodePoints(fullText, summaryCap);
  const summaryClipped = clipped !== fullText;
  const detail = { v: AUDIT_DETAIL_VERSION, summary: clipped || '无字段变化' };
  if (snapshot) detail.snapshot = true;
  detail.changes = changes;
  if (content) detail.content = content;
  if (omitted > 0) detail.omitted = omitted;
  detail.truncated = Boolean(
    truncated || omitted > 0 || summaryClipped || changes.some((entry) => entry.truncated),
  );
  Object.assign(detail, extra);
  return { detail, json: JSON.stringify(detail), summaryClipped };
}

const VALUE_STEPS = [
  { url: 200, text: 120, list: 10 },
  { url: 120, text: 80, list: 6 },
  { url: 80, text: 60, list: 3 },
  { url: 40, text: 30, list: 1 },
];

function shrinkValuesStep(changes, step) {
  if (step >= VALUE_STEPS.length) return false;
  const caps = VALUE_STEPS[step];
  let changed = false;
  for (const entry of changes) {
    for (const side of ['from', 'to']) {
      if (typeof entry[side] !== 'string') continue;
      const max = entry.type === 'url' ? caps.url : caps.text;
      const value = clampText(entry[side], max);
      if (value.value !== entry[side]) {
        entry[side] = value.value;
        entry.truncated = true;
        changed = true;
      }
    }
    for (const side of ['added', 'removed']) {
      if (!Array.isArray(entry[side]) || entry[side].length <= caps.list) continue;
      entry[side] = entry[side].slice(0, caps.list);
      entry.truncated = true;
      changed = true;
    }
    if (entry.type === 'list' || entry.type === 'headers') {
      for (const side of ['from', 'to']) {
        if (!Array.isArray(entry[side]) || entry[side].length <= caps.list) continue;
        entry[side] = entry[side].slice(0, caps.list);
        entry.truncated = true;
        changed = true;
      }
    }
  }
  return changed;
}

function compressContentStep(content) {
  if (!content) return false;
  if (Array.isArray(content.changedFields) && content.changedFields.length > 6) {
    content.changedFields = content.changedFields.slice(0, 6);
    content.truncated = true;
    return true;
  }
  if (Array.isArray(content.changedFields) && content.changedFields.length > 3) {
    content.changedFields = content.changedFields.slice(0, 3);
    content.truncated = true;
    return true;
  }
  if (Array.isArray(content.changedFields) && content.changedFields.length) {
    delete content.changedFields;
    content.truncated = true;
    return true;
  }
  for (const key of ['added', 'removed', 'modified', 'hash', 'sourceHost', 'previousVersionNo']) {
    if (content[key] !== undefined) {
      delete content[key];
      content.truncated = true;
      return true;
    }
  }
  return false;
}

function findDropIndex(changes) {
  let lowest = -1;
  for (const entry of changes) lowest = Math.max(lowest, entryPriority(entry));
  if (lowest > 0) {
    for (let index = changes.length - 1; index >= 0; index -= 1) {
      if (entryPriority(changes[index]) === lowest) return index;
    }
  }
  // 兜底：所有条目都是 P0 时仍保留前 12 条，防止病态输入突破 8KB。
  return changes.length > 12 ? changes.length - 1 : -1;
}

/**
 * 生成统一 detail。changes 只接受白名单结构；超预算时按 P2 → P1 → 压缩
 * summary/content → 缩短单值的顺序裁剪，始终返回合法 JSON。
 */
export function buildAuditDetail({
  summary = '',
  snapshot = false,
  changes: rawChanges = [],
  content: rawContent = null,
  extra = {},
  budget = AUDIT_DETAIL_BUDGET,
} = {}) {
  const state = createAuditState({ rawChanges, rawContent, extra });
  const { changes, extras } = state;
  let { truncated } = state;
  const { content } = state;
  const totalChanges = changes.length;
  let omitted = 0;
  let summaryCap = 200;
  let valueStep = 0;

  const customSummary = clampText(summary, 200).value;

  const render = (state) =>
    materialize({
      summary: customSummary || deriveSummary(changes, content),
      snapshot,
      changes,
      content,
      extra: extras,
      omitted: state.omitted,
      summaryCap: state.summaryCap,
      truncated: state.truncated,
    });

  let built = render({ omitted, summaryCap, truncated });
  ({ built, omitted } = compressWithinBudget({
    built,
    render,
    changes,
    content,
    budget,
    omitted,
    summaryCap,
    valueStep,
    truncated,
  }));

  if (built.json.length > AUDIT_DETAIL_MAX) {
    // 理论上不可达：上面的裁剪已把结构压到预算内。这里仍保证落库是合法 JSON。
    const emergency = {
      v: AUDIT_DETAIL_VERSION,
      summary: '明细过长，已省略',
      changes: [],
      truncated: true,
      omitted: Math.max(omitted, totalChanges),
    };
    return emergency;
  }
  return built.detail;
}

function createAuditState({ rawChanges, rawContent, extra }) {
  const changes = [];
  let truncated = false;
  for (const raw of Array.isArray(rawChanges) ? rawChanges : []) {
    const sanitized = sanitizeEntry(raw);
    if (!sanitized) continue;
    changes.push(sanitized.entry);
    if (sanitized.truncated) truncated = true;
  }
  const content = sanitizeContent(rawContent);
  if (rawContent && !content) truncated = true;
  return { changes, content, truncated, extras: sanitizeExtra(extra) };
}

function compressWithinBudget(state) {
  let { built, omitted, summaryCap, valueStep, truncated } = state;
  const { render, changes, content, budget } = state;
  while (built.json.length > budget) {
    const dropIndex = findDropIndex(changes);
    if (dropIndex >= 0) {
      changes.splice(dropIndex, 1);
      omitted += 1;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (compressContentStep(content)) {
      truncated = true;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (summaryCap > 40) {
      summaryCap = Math.max(40, summaryCap - 40);
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (valueStep < VALUE_STEPS.length) {
      const changed = shrinkValuesStep(changes, valueStep);
      valueStep += 1;
      if (changed) truncated = true;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    break;
  }
  return { built, omitted, summaryCap, valueStep, truncated };
}

/* ----------------------------- 小工具 ----------------------------- */

function valuesEqual(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    return a.length === b.length && a.every((item, index) => String(item) === String(b[index]));
  }
  return a === b;
}

function pushValue(changes, { field, label, type = 'text', from, to }) {
  if (valuesEqual(from, to)) return;
  changes.push({ field, label: label || FIELD_LABELS[field] || field, type, from, to });
}

function pushLength(changes, { field, label, from, to }) {
  if (Number(from) === Number(to)) return;
  changes.push({
    field,
    label: label || FIELD_LABELS[field] || field,
    type: 'length',
    from: Number(from) || 0,
    to: Number(to) || 0,
  });
}

function pushSecret(changes, { field, label, change }) {
  if (!SECRET_STATUSES.has(change)) return;
  changes.push({
    field,
    label: label || FIELD_LABELS[field] || field,
    type: 'secret',
    secret: true,
    change,
  });
}

function secretStatus(beforeRaw, afterRaw) {
  const before = String(beforeRaw == null ? '' : beforeRaw).trim();
  const after = String(afterRaw == null ? '' : afterRaw).trim();
  if (before === after) return '';
  if (!before && after) return 'set';
  if (before && !after) return 'cleared';
  return 'updated';
}

function pushUrlChange(changes, { field, label, beforeRaw, afterRaw }) {
  const before = String(beforeRaw == null ? '' : beforeRaw).trim();
  const after = String(afterRaw == null ? '' : afterRaw).trim();
  if (before === after) return;
  const beforeMask = maskUrl(before);
  const afterMask = maskUrl(after);
  // 无法安全展示，或掩码相同但原地址变化：只记状态。
  if ((before && !beforeMask) || (after && !afterMask)) {
    pushSecret(changes, { field, label, change: 'updated' });
    return;
  }
  if (before && after && beforeMask === afterMask) {
    pushSecret(changes, { field, label, change: 'updated' });
    return;
  }
  changes.push({
    field,
    label: label || FIELD_LABELS[field] || field,
    type: 'url',
    from: beforeMask,
    to: afterMask,
  });
}

function memberIdentityList(items, resolver = null) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item === 'object' && item !== null) {
      const name = clampText(item.name, 80).value;
      if (name) out.push(name);
      else if (resolver) {
        const value = resolver(item);
        if (value) out.push(value);
      }
      continue;
    }
    if (resolver) {
      const value = resolver(item);
      if (value) out.push(value);
      continue;
    }
    const text = clampText(item, 80).value;
    if (text) out.push(text);
  }
  return out;
}

function memberChange(
  changes,
  { field, label, beforeList, afterList, snapshot = false, side = 'to' },
) {
  const before = Array.isArray(beforeList) ? beforeList : [];
  const after = Array.isArray(afterList) ? afterList : [];
  if (snapshot) {
    const list = side === 'from' ? before : after;
    if (!list.length) return;
    const entry = {
      field,
      label: label || FIELD_LABELS[field] || field,
      type: 'members',
      [side]: list.length,
      [side === 'from' ? 'removed' : 'added']: list.slice(0, 20),
    };
    if (list.length > 20) entry.truncated = true;
    changes.push(entry);
    return;
  }
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = after.filter((name) => !beforeSet.has(name));
  const removed = before.filter((name) => !afterSet.has(name));
  if (!added.length && !removed.length && before.length === after.length) return;
  const entry = {
    field,
    label: label || FIELD_LABELS[field] || field,
    type: 'members',
    from: before.length,
    to: after.length,
  };
  if (added.length) entry.added = added.slice(0, 20);
  if (removed.length) entry.removed = removed.slice(0, 20);
  if (added.length > 20 || removed.length > 20) entry.truncated = true;
  changes.push(entry);
}

function listChange(changes, { field, label, before, after, snapshot = false, side = 'to' }) {
  const beforeList = Array.isArray(before) ? before.map((item) => String(item)) : [];
  const afterList = Array.isArray(after) ? after.map((item) => String(item)) : [];
  if (snapshot) {
    const list = side === 'from' ? beforeList : afterList;
    if (!list.length) return;
    changes.push({
      field,
      label: label || FIELD_LABELS[field] || field,
      type: 'list',
      [side]: list.slice(0, 20),
    });
    return;
  }
  const beforeSet = new Set(beforeList);
  const afterSet = new Set(afterList);
  const same =
    beforeSet.size === afterSet.size && [...beforeSet].every((item) => afterSet.has(item));
  if (same) return;
  changes.push({
    field,
    label: label || FIELD_LABELS[field] || field,
    type: 'list',
    from: beforeList.slice(0, 20),
    to: afterList.slice(0, 20),
  });
}

const { auditPlainObject, pushAiSnapshot, pushAiChanges, aiSceneLabel } = createAiAudit({
  pushSecret,
  pushValue,
  pushUrlChange,
  listChange,
  maskUrl,
});
const resourceAudits = createResourceAudit({
  buildAuditDetail,
  maskUrl,
  maskHost,
  pushValue,
  pushLength,
  pushSecret,
  secretStatus,
  pushUrlChange,
  auditPlainObject,
  pushAiSnapshot,
  pushAiChanges,
  pushBookSourceHeaderChanges: createBookSourceHeaderAudit({ pushSecret })
    .pushBookSourceHeaderChanges,
});
const aggregateAudits = createAggregateAudit({
  buildAuditDetail,
  maskHost,
  pushValue,
  pushSecret,
  secretStatus,
  memberIdentityList,
  memberChange,
  aiSceneLabel,
});
const subscriptionAudits = createSubscriptionAudit({
  buildAuditDetail,
  maskHostList,
  pushValue,
  pushLength,
  pushSecret,
  secretStatus,
  listChange,
});
const notificationAudits = createNotificationAudit({
  buildAuditDetail,
  pushValue,
  pushSecret,
  secretStatus,
  listChange,
});

export const {
  resourceCreateAudit,
  resourceUpdateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
} = resourceAudits;
export const {
  aggregateCreateAudit,
  aggregateUpdateAudit,
  aggregateToggleAudit,
  aggregateDeleteAudit,
} = aggregateAudits;
export const {
  subscriptionCreateAudit,
  subscriptionUpdateAudit,
  subscriptionToggleAudit,
  subscriptionDeleteAudit,
} = subscriptionAudits;
export const {
  notificationCreateAudit,
  notificationUpdateAudit,
  notificationToggleAudit,
  notificationDeleteAudit,
} = notificationAudits;

/* ----------------------------- 系统设置 ----------------------------- */

/*
 * 订阅体检：getSettingsForClient() 为兼容 1.25.0 前端，读取端仍返回
 * autoEnabled/intervalHours/flowThreshold/expireDays（无 check 前缀）；
 * 审计字段矩阵使用 checkAutoEnabled 等规范键名。这里只做审计侧只读归一化，
 * 不改变对外返回键名。规范键优先，缺失时回落到短键。
 */
const SETTINGS_FIELD_ALIASES = {
  checkAutoEnabled: 'autoEnabled',
  checkIntervalHours: 'intervalHours',
  checkFlowThreshold: 'flowThreshold',
  checkExpireDays: 'expireDays',
};

function settingValue(settings, field) {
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
  ['versionRetentionCount', '版本保留数量', 'number'],
  ['versionRetentionDays', '版本保留天数', 'number'],
];

const SETTINGS_REQUEST_FIELDS = new Set([...SETTINGS_FIELDS.map(([field]) => field), 'aiApiKey']);

export function settingsUpdateAudit(
  beforeSettings,
  afterSettings,
  { input = {}, beforeApiKey = '', afterApiKey = '' } = {},
) {
  const before = beforeSettings && typeof beforeSettings === 'object' ? beforeSettings : {};
  const after = afterSettings && typeof afterSettings === 'object' ? afterSettings : {};
  const changes = [];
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

  const fields = Object.keys(input && typeof input === 'object' ? input : {}).filter((key) =>
    SETTINGS_REQUEST_FIELDS.has(key),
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

export function credentialsUpdateAudit({
  oldUsername = '',
  newUsername = '',
  passwordChanged = false,
} = {}) {
  const changes = [];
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

export function setupAudit({ username = '' } = {}) {
  const changes = [{ field: 'username', label: '账号', type: 'text', to: String(username || '') }];
  return buildAuditDetail({ snapshot: true, changes });
}
