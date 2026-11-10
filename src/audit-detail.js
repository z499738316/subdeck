import { db } from './db.js';
import {
  AI_CAPABILITY_INFO,
  aiSceneInfo,
  normalizeAiModelType,
  normalizeAiScene,
  aiModelTypeInfo,
} from './shared/ai/protocol/index.js';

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

function codePointLength(text) {
  return Array.from(text).length;
}

function sliceCodePoints(text, max) {
  if (max <= 0) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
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

  if (truncated) entry.truncated = true;
  return { entry, truncated };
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

function materialize({ summary, snapshot, changes, content, extra, omitted, summaryCap, truncated }) {
  const fullText = `${summary}${omitted > 0 ? ` · 等 ${omitted} 项` : ''}`;
  const clipped = sliceCodePoints(fullText, summaryCap);
  const summaryClipped = clipped !== fullText;
  const detail = { v: AUDIT_DETAIL_VERSION, summary: clipped || '无字段变化' };
  if (snapshot) detail.snapshot = true;
  detail.changes = changes;
  if (content) detail.content = content;
  if (omitted > 0) detail.omitted = omitted;
  detail.truncated = Boolean(
    truncated || omitted > 0 || summaryClipped || changes.some((entry) => entry.truncated)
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
  const changes = [];
  let truncated = false;
  for (const raw of Array.isArray(rawChanges) ? rawChanges : []) {
    const sanitized = sanitizeEntry(raw);
    if (!sanitized) continue;
    changes.push(sanitized.entry);
    if (sanitized.truncated) truncated = true;
  }
  let content = sanitizeContent(rawContent);
  if (rawContent && !content) truncated = true;
  const extras = sanitizeExtra(extra);
  const totalChanges = changes.length;
  let omitted = 0;
  let summaryCap = 200;
  let valueStep = 0;

  const customSummary = clampText(summary, 200).value;

  const render = () =>
    materialize({
      summary: customSummary || deriveSummary(changes, content),
      snapshot,
      changes,
      content,
      extra: extras,
      omitted,
      summaryCap,
      truncated,
    });

  let built = render();
  while (built.json.length > budget) {
    const dropIndex = findDropIndex(changes);
    if (dropIndex >= 0) {
      changes.splice(dropIndex, 1);
      omitted += 1;
      built = render();
      continue;
    }
    if (compressContentStep(content)) {
      truncated = true;
      built = render();
      continue;
    }
    if (summaryCap > 40) {
      summaryCap = Math.max(40, summaryCap - 40);
      built = render();
      continue;
    }
    if (valueStep < VALUE_STEPS.length) {
      const changed = shrinkValuesStep(changes, valueStep);
      valueStep += 1;
      if (changed) truncated = true;
      built = render();
      continue;
    }
    break;
  }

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

function memberChange(changes, { field, label, beforeList, afterList, snapshot = false, side = 'to' }) {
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

/* ----------------------------- 资源 ----------------------------- */

/** 审计快照里的 JSON 对象字段：只保留普通对象并深拷贝，避免引用外部可变值。 */
function auditPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(value));
    return cloned && typeof cloned === 'object' && !Array.isArray(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

function resourceState(resource) {
  const source = resource || {};
  const ai = source.ai && typeof source.ai === 'object' ? source.ai : null;
  return {
    id: Number(source.id) || null,
    name: String(source.name || ''),
    slug: String(source.slug || ''),
    kind: String(source.kind || ''),
    ruleType: String(source.ruleType || ''),
    behavior: String(source.behavior || ''),
    format: String(source.format || ''),
    enabled: Boolean(source.enabled),
    descriptionLength: String(source.description || '').length,
    interval: Number(source.interval) || 0,
    sourceUrl: String(source.sourceUrl || ''),
    sourceAutoUpdate: source.sourceAutoUpdate !== false,
    sourceInterval: Number(source.sourceInterval) || 0,
    accessToken: String(source.accessToken || ''),
    content: String(source.content || ''),
    contentBytes: Buffer.byteLength(String(source.content || ''), 'utf8'),
    ai: ai
      ? {
          protocol: String(ai.protocol || ''),
          baseUrl: String(ai.baseUrl || ''),
          model: String(ai.model || ''),
          modelType: normalizeAiModelType(ai.modelType),
          capabilities: Array.isArray(ai.capabilities)
            ? ai.capabilities.map((item) => String(item))
            : [],
          typeConfig: auditPlainObject(ai.typeConfig),
          limits: auditPlainObject(ai.limits),
          auth: String(ai.auth || ''),
          thinkingPolicy: String(ai.thinkingPolicy || ''),
          allowPrivate: Boolean(ai.allowPrivate),
          endpoints: Array.isArray(ai.endpoints) ? ai.endpoints.map((item) => String(item)) : [],
          pricing: {
            mode:
              ai.pricing?.mode === 'per_request' ||
              ai.pricing?.mode === 'per_unit' ||
              ai.pricing?.mode === 'expression'
                ? ai.pricing.mode
                : 'usage',
            expression:
              typeof ai.pricing?.expression === 'string' ? ai.pricing.expression : '',
            input: Number(ai.pricing?.input) || 0,
            output: Number(ai.pricing?.output) || 0,
            cacheWrite: Number(ai.pricing?.cacheWrite) || 0,
            cacheRead: Number(ai.pricing?.cacheRead) || 0,
            request: Number(ai.pricing?.request) || 0,
            multiplier:
              ai.pricing?.multiplier === undefined ? 1 : Number(ai.pricing?.multiplier) || 0,
            unit: typeof ai.pricing?.unit === 'string' ? ai.pricing.unit : '',
            unitSize: Number(ai.pricing?.unitSize) || 0,
            unitPrice: Number(ai.pricing?.unitPrice) || 0,
            configured: Boolean(ai.pricing?.configured),
          },
          hasKey: Boolean(ai.hasKey),
        }
      : null,
  };
}

function versionContent(version, { bytes, sourceHost, previousVersionNo } = {}) {
  if (!version || typeof version !== 'object') {
    const content = { bytes: Number(bytes) || 0, bytesDelta: 0 };
    if (sourceHost) content.sourceHost = sourceHost;
    return content;
  }
  const summary = version.summary && typeof version.summary === 'object' ? version.summary : {};
  const content = {
    bytes: Number(version.contentBytes) || Number(bytes) || 0,
  };
  if (summary.bytesDelta !== undefined && Number.isFinite(Number(summary.bytesDelta))) {
    content.bytesDelta = Number(summary.bytesDelta);
  }
  if (version.contentHash) content.hash = String(version.contentHash);
  if (version.versionNo) content.versionNo = Number(version.versionNo);
  const previous =
    previousVersionNo !== undefined
      ? Number(previousVersionNo)
      : version.versionNo > 1
        ? Number(version.versionNo) - 1
        : undefined;
  if (previous > 0) content.previousVersionNo = previous;
  if (Array.isArray(summary.changedFields)) content.changedFields = summary.changedFields;
  for (const key of ['added', 'removed', 'modified']) {
    if (summary[key] !== undefined) content[key] = Number(summary[key]);
  }
  if (summary.truncated === true) content.truncated = true;
  if (sourceHost) content.sourceHost = sourceHost;
  return content;
}

function pushResourceCommonSnapshot(changes, state, side, { includeDescription = false } = {}) {
  changes.push({ field: 'name', label: '名称', type: 'text', [side]: state.name });
  changes.push({ field: 'slug', label: '公开路径', type: 'text', [side]: state.slug });
  changes.push({ field: 'kind', label: '类型', type: 'enum', [side]: state.kind });
  if (state.kind === 'rules') {
    changes.push({ field: 'ruleType', label: '规则子类型', type: 'enum', [side]: state.ruleType });
    changes.push({ field: 'behavior', label: '规则行为', type: 'enum', [side]: state.behavior });
    changes.push({ field: 'format', label: '输出格式', type: 'enum', [side]: state.format });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', [side]: state.enabled });
  if (includeDescription) {
    changes.push({
      field: 'description',
      label: '描述',
      type: 'length',
      [side]: state.descriptionLength,
    });
    changes.push({ field: 'interval', label: '更新间隔', type: 'number', [side]: state.interval });
  }
}

const BILLING_MODE_LABELS = {
  usage: '按量',
  per_request: '按次',
  per_unit: '按单位',
  expression: '表达式',
};

/** P2 的 6 种计量单位；用于审计值中文化。 */
const AI_PRICING_UNIT_LABELS = {
  tokens: 'tokens',
  characters: '字符',
  audio_seconds: '音频秒',
  images: '张',
  video_seconds: '视频秒',
  requests: '请求（次）',
};

function billingModeLabel(value) {
  return BILLING_MODE_LABELS[value] || BILLING_MODE_LABELS.usage;
}

const AI_TYPE_CONFIG_KEY_LABELS = {
  dimensions: '向量维度',
  maxInputTokens: '最大输入 tokens',
  maxDocuments: '最大文档数',
  voices: '音色',
  formats: '支持格式',
  sampleRates: '采样率',
  strictVoices: '严格音色',
  languages: '支持语言',
  diarization: '说话人分离',
  timestamps: '时间戳',
  sizes: '尺寸',
  maxImages: '最大图片数',
  durations: '时长（秒）',
  categories: '审核分类',
};

const AI_LIMITS_KEY_LABELS = {
  contextWindow: '上下文窗口',
  maxOutputTokens: '最大输出 tokens',
};

/** 类型配置/通用限制在审计里用中文键值文本展示，空对象返回空串。 */
function aiConfigDetailText(value, labels) {
  const object = auditPlainObject(value);
  const parts = [];
  for (const key of Object.keys(object)) {
    const item = object[key];
    if (item === undefined || item === null) continue;
    let text;
    if (Array.isArray(item)) text = item.map((entry) => String(entry)).join(' / ');
    else if (typeof item === 'boolean') text = item ? '是' : '否';
    else if (typeof item === 'object') text = JSON.stringify(item);
    else text = String(item);
    if (!text) continue;
    parts.push(`${labels[key] || key}：${text}`);
  }
  return parts.join('；');
}

function aiModelTypeLabel(value) {
  const info = aiModelTypeInfo(value);
  return info ? info.label : normalizeAiModelType(value);
}

function aiCapabilityLabelList(values) {
  if (!Array.isArray(values)) return [];
  return values.map((item) => AI_CAPABILITY_INFO[item]?.label || String(item));
}

function aiSceneLabel(value) {
  const info = aiSceneInfo(value);
  return info ? info.label : normalizeAiScene(value);
}

function pushAiSnapshot(changes, ai, side, { keyStatus } = {}) {
  if (!ai) return;
  changes.push({ field: 'ai.protocol', label: '协议', type: 'enum', [side]: ai.protocol });
  if (ai.baseUrl) {
    changes.push({ field: 'ai.baseUrl', label: '接口地址', type: 'url', [side]: maskUrl(ai.baseUrl) });
  }
  changes.push({ field: 'ai.model', label: '模型', type: 'text', [side]: ai.model });
  changes.push({
    field: 'ai.modelType',
    label: '模型类型',
    type: 'enum',
    [side]: aiModelTypeLabel(ai.modelType),
  });
  if (ai.capabilities.length) {
    changes.push({
      field: 'ai.capabilities',
      label: '能力',
      type: 'list',
      [side]: aiCapabilityLabelList(ai.capabilities),
    });
  }
  const typeConfigText = aiConfigDetailText(ai.typeConfig, AI_TYPE_CONFIG_KEY_LABELS);
  if (typeConfigText) {
    changes.push({ field: 'ai.typeConfig', label: '类型专属配置', type: 'text', [side]: typeConfigText });
  }
  const limitsText = aiConfigDetailText(ai.limits, AI_LIMITS_KEY_LABELS);
  if (limitsText) {
    changes.push({ field: 'ai.limits', label: '通用限制', type: 'text', [side]: limitsText });
  }
  changes.push({ field: 'ai.auth', label: '鉴权方式', type: 'enum', [side]: ai.auth });
  changes.push({ field: 'ai.thinkingPolicy', label: '思考策略', type: 'enum', [side]: ai.thinkingPolicy });
  changes.push({ field: 'ai.allowPrivate', label: '允许内网', type: 'bool', [side]: ai.allowPrivate });
  if (ai.endpoints.length) {
    changes.push({ field: 'ai.endpoints', label: '端点类型', type: 'list', [side]: ai.endpoints });
  }
  changes.push({
    field: 'ai.pricing.mode',
    label: '计费方式',
    type: 'enum',
    [side]: billingModeLabel(ai.pricing.mode),
  });
  if (ai.pricing.expression) {
    changes.push({
      field: 'ai.pricing.expression',
      label: '计费表达式',
      type: 'code',
      [side]: ai.pricing.expression,
    });
  }
  changes.push({ field: 'ai.pricing.input', label: '输入价格', type: 'number', [side]: ai.pricing.input });
  changes.push({ field: 'ai.pricing.output', label: '输出价格', type: 'number', [side]: ai.pricing.output });
  changes.push({
    field: 'ai.pricing.cacheWrite',
    label: '缓存写入价格',
    type: 'number',
    [side]: ai.pricing.cacheWrite,
  });
  changes.push({
    field: 'ai.pricing.cacheRead',
    label: '缓存读取价格',
    type: 'number',
    [side]: ai.pricing.cacheRead,
  });
  changes.push({
    field: 'ai.pricing.request',
    label: '每次请求价格',
    type: 'number',
    [side]: ai.pricing.request,
  });
  changes.push({
    field: 'ai.pricing.multiplier',
    label: '计费倍率',
    type: 'number',
    [side]: ai.pricing.multiplier,
  });
  // P2 按单位计费字段：本段仅透传展示，未配置时不产生审计行。
  if (ai.pricing.unit) {
    changes.push({
      field: 'ai.pricing.unit',
      label: '计费单位',
      type: 'enum',
      [side]: AI_PRICING_UNIT_LABELS[ai.pricing.unit] || ai.pricing.unit,
    });
  }
  if (ai.pricing.unitSize) {
    changes.push({
      field: 'ai.pricing.unitSize',
      label: '单位数量',
      type: 'number',
      [side]: ai.pricing.unitSize,
    });
  }
  if (ai.pricing.unitPrice) {
    changes.push({
      field: 'ai.pricing.unitPrice',
      label: '单位单价',
      type: 'number',
      [side]: ai.pricing.unitPrice,
    });
  }
  changes.push({
    field: 'ai.pricing.configured',
    label: '启用计费',
    type: 'bool',
    [side]: ai.pricing.configured,
  });
  if (keyStatus) pushSecret(changes, { field: 'ai.apiKey', label: 'AI 密钥', change: keyStatus });
}

function pushAiChanges(changes, before, after, { aiKeyStatus } = {}) {
  if (!before || !after) return;
  pushValue(changes, { field: 'ai.protocol', label: '协议', type: 'enum', from: before.protocol, to: after.protocol });
  pushUrlChange(changes, {
    field: 'ai.baseUrl',
    label: '接口地址',
    beforeRaw: before.baseUrl,
    afterRaw: after.baseUrl,
  });
  pushValue(changes, { field: 'ai.model', label: '模型', from: before.model, to: after.model });
  pushValue(changes, {
    field: 'ai.modelType',
    label: '模型类型',
    type: 'enum',
    from: aiModelTypeLabel(before.modelType),
    to: aiModelTypeLabel(after.modelType),
  });
  listChange(changes, {
    field: 'ai.capabilities',
    label: '能力',
    before: aiCapabilityLabelList(before.capabilities),
    after: aiCapabilityLabelList(after.capabilities),
  });
  pushValue(changes, {
    field: 'ai.typeConfig',
    label: '类型专属配置',
    from: aiConfigDetailText(before.typeConfig, AI_TYPE_CONFIG_KEY_LABELS),
    to: aiConfigDetailText(after.typeConfig, AI_TYPE_CONFIG_KEY_LABELS),
  });
  pushValue(changes, {
    field: 'ai.limits',
    label: '通用限制',
    from: aiConfigDetailText(before.limits, AI_LIMITS_KEY_LABELS),
    to: aiConfigDetailText(after.limits, AI_LIMITS_KEY_LABELS),
  });
  pushValue(changes, { field: 'ai.auth', label: '鉴权方式', type: 'enum', from: before.auth, to: after.auth });
  pushValue(changes, {
    field: 'ai.thinkingPolicy',
    label: '思考策略',
    type: 'enum',
    from: before.thinkingPolicy,
    to: after.thinkingPolicy,
  });
  pushValue(changes, {
    field: 'ai.allowPrivate',
    label: '允许内网',
    type: 'bool',
    from: before.allowPrivate,
    to: after.allowPrivate,
  });
  listChange(changes, {
    field: 'ai.endpoints',
    label: '端点类型',
    before: before.endpoints,
    after: after.endpoints,
  });
  pushValue(changes, {
    field: 'ai.pricing.mode',
    label: '计费方式',
    type: 'enum',
    from: billingModeLabel(before.pricing.mode),
    to: billingModeLabel(after.pricing.mode),
  });
  pushValue(changes, {
    field: 'ai.pricing.expression',
    label: '计费表达式',
    type: 'code',
    from: before.pricing.expression,
    to: after.pricing.expression,
  });
  const pricingFields = [
    ['input', '输入价格'],
    ['output', '输出价格'],
    ['cacheWrite', '缓存写入价格'],
    ['cacheRead', '缓存读取价格'],
    ['request', '每次请求价格'],
    ['multiplier', '计费倍率'],
  ];
  for (const [key, label] of pricingFields) {
    pushValue(changes, {
      field: `ai.pricing.${key}`,
      label,
      type: 'number',
      from: before.pricing[key],
      to: after.pricing[key],
    });
  }
  pushValue(changes, {
    field: 'ai.pricing.unit',
    label: '计费单位',
    type: 'enum',
    from: AI_PRICING_UNIT_LABELS[before.pricing.unit] || before.pricing.unit || '',
    to: AI_PRICING_UNIT_LABELS[after.pricing.unit] || after.pricing.unit || '',
  });
  pushValue(changes, {
    field: 'ai.pricing.unitSize',
    label: '单位数量',
    type: 'number',
    from: before.pricing.unitSize,
    to: after.pricing.unitSize,
  });
  pushValue(changes, {
    field: 'ai.pricing.unitPrice',
    label: '单位单价',
    type: 'number',
    from: before.pricing.unitPrice,
    to: after.pricing.unitPrice,
  });
  pushValue(changes, {
    field: 'ai.pricing.configured',
    label: '启用计费',
    type: 'bool',
    from: before.pricing.configured,
    to: after.pricing.configured,
  });
  pushSecret(changes, { field: 'ai.apiKey', label: 'AI 密钥', change: aiKeyStatus });
}

function bookSourceHeaderInfo(content) {
  const info = { keys: new Set(), signature: '', parsed: false };
  let parsed;
  try {
    parsed = JSON.parse(String(content || ''));
  } catch {
    return info;
  }
  if (!Array.isArray(parsed)) return info;
  info.parsed = true;
  const parts = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const header = item.header;
    if (typeof header === 'string' && header.trim()) {
      let headerValue;
      try {
        headerValue = JSON.parse(header);
      } catch {
        parts.push(`raw:${header}`);
        continue;
      }
      if (headerValue && typeof headerValue === 'object' && !Array.isArray(headerValue)) {
        for (const key of Object.keys(headerValue).sort()) info.keys.add(key);
        parts.push(
          Object.keys(headerValue)
            .sort()
            .map((key) => `${key}=${JSON.stringify(headerValue[key])}`)
            .join('&')
        );
      }
    } else if (header && typeof header === 'object' && !Array.isArray(header)) {
      for (const key of Object.keys(header).sort()) info.keys.add(key);
      parts.push(
        Object.keys(header)
          .sort()
          .map((key) => `${key}=${JSON.stringify(header[key])}`)
          .join('&')
      );
    }
  }
  info.signature = parts.join('|');
  return info;
}

function pushBookSourceHeaderChanges(changes, beforeContent, afterContent) {
  const before = bookSourceHeaderInfo(beforeContent);
  const after = bookSourceHeaderInfo(afterContent);
  const beforeKeys = [...before.keys].sort();
  const afterKeys = [...after.keys].sort();
  if (before.signature === after.signature) return;
  const keysEqual =
    beforeKeys.length === afterKeys.length &&
    beforeKeys.every((key, index) => key === afterKeys[index]);
  if (!keysEqual) {
    changes.push({
      field: 'bookSourceHeaders',
      label: '书源请求头',
      type: 'headers',
      from: beforeKeys.slice(0, 20),
      to: afterKeys.slice(0, 20),
    });
    return;
  }
  // 键名相同、仅值变化：只记状态，绝不落值。
  pushSecret(changes, { field: 'bookSourceHeaders', label: '书源请求头', change: 'updated' });
}

export function resourceCreateAudit(resource, { version = null } = {}) {
  const state = resourceState(resource);
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'to', { includeDescription: true });
  if (state.sourceUrl) {
    changes.push({
      field: 'sourceUrl',
      label: '来源地址',
      type: 'url',
      to: maskUrl(state.sourceUrl),
    });
  }
  changes.push({
    field: 'sourceAutoUpdate',
    label: '自动更新来源',
    type: 'bool',
    to: state.sourceAutoUpdate,
  });
  changes.push({
    field: 'sourceInterval',
    label: '来源更新间隔',
    type: 'number',
    to: state.sourceInterval,
  });
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAiSnapshot(changes, state.ai, 'to', { keyStatus: state.ai?.hasKey ? 'set' : '' });
  const content =
    state.kind === 'ai_model'
      ? null
      : versionContent(version, { bytes: state.contentBytes });
  return buildAuditDetail({
    snapshot: true,
    changes,
    content,
    extra: { kind: state.kind, source: state.sourceUrl ? 'remote' : 'manual' },
  });
}

export function resourceUpdateAudit(
  beforeResource,
  afterResource,
  { version = null, aiKeyStatus = '', aiKeyChanged = false } = {}
) {
  const before = resourceState(beforeResource);
  const after = resourceState(afterResource);
  const changes = [];
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, { field: 'slug', label: '公开路径', from: before.slug, to: after.slug });
  if (after.kind === 'rules') {
    pushValue(changes, {
      field: 'behavior',
      label: '规则行为',
      type: 'enum',
      from: before.behavior,
      to: after.behavior,
    });
    pushValue(changes, {
      field: 'format',
      label: '输出格式',
      type: 'enum',
      from: before.format,
      to: after.format,
    });
  }
  pushLength(changes, {
    field: 'description',
    label: '描述',
    from: before.descriptionLength,
    to: after.descriptionLength,
  });
  pushValue(changes, {
    field: 'interval',
    label: '更新间隔',
    type: 'number',
    from: before.interval,
    to: after.interval,
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  pushUrlChange(changes, {
    field: 'sourceUrl',
    label: '来源地址',
    beforeRaw: before.sourceUrl,
    afterRaw: after.sourceUrl,
  });
  pushValue(changes, {
    field: 'sourceAutoUpdate',
    label: '自动更新来源',
    type: 'bool',
    from: before.sourceAutoUpdate,
    to: after.sourceAutoUpdate,
  });
  pushValue(changes, {
    field: 'sourceInterval',
    label: '来源更新间隔',
    type: 'number',
    from: before.sourceInterval,
    to: after.sourceInterval,
  });
  pushSecret(changes, {
    field: 'accessToken',
    label: '访问密钥',
    change: secretStatus(before.accessToken, after.accessToken),
  });
  if (after.kind === 'ai_model') {
    pushAiChanges(changes, before.ai, after.ai, { aiKeyStatus });
  }
  if (after.kind === 'legado_book_source' && before.content !== after.content) {
    pushBookSourceHeaderChanges(changes, before.content, after.content);
  }
  let content = null;
  if (after.kind !== 'ai_model' && before.content !== after.content) {
    content = versionContent(version, {
      bytes: after.contentBytes,
    });
    if (!version) content.bytesDelta = after.contentBytes - before.contentBytes;
  }
  return buildAuditDetail({
    changes,
    content,
    extra: {
      kind: after.kind,
      sourceChanged: before.sourceUrl !== after.sourceUrl,
      aiKeyChanged: Boolean(aiKeyChanged),
    },
  });
}

export function resourceDeleteAudit(resource, { versionMeta = null } = {}) {
  const state = resourceState(resource);
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'from');
  if (state.sourceUrl) {
    changes.push({
      field: 'sourceUrl',
      label: '来源地址',
      type: 'url',
      from: maskUrl(state.sourceUrl),
    });
  }
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAiSnapshot(changes, state.ai, 'from', { keyStatus: state.ai?.hasKey ? 'set' : '' });
  let content = null;
  if (state.kind !== 'ai_model') {
    content = {
      bytes: versionMeta?.contentBytes ?? state.contentBytes,
    };
    if (versionMeta?.versionNo) content.versionNo = Number(versionMeta.versionNo);
    if (versionMeta?.contentHash) content.hash = String(versionMeta.contentHash);
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    content,
    extra: { kind: state.kind },
  });
}

export function resourceDuplicateAudit(created, source, { version = null } = {}) {
  const state = resourceState(created);
  const sourceState = resourceState(source);
  const changes = [];
  pushResourceCommonSnapshot(changes, state, 'to');
  changes.push({
    field: 'copiedFrom',
    label: '复制来源',
    type: 'text',
    to: `#${sourceState.id || 0} ${sourceState.name}`,
  });
  if (state.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'copied' });
  }
  pushAiSnapshot(changes, state.ai, 'to', {
    keyStatus: sourceState.ai?.hasKey ? 'copied' : '',
  });
  const content =
    state.kind === 'ai_model' ? null : versionContent(version, { bytes: state.contentBytes });
  return buildAuditDetail({
    snapshot: true,
    changes,
    content,
    extra: { kind: state.kind, copiedFrom: sourceState.id || 0 },
  });
}

export function resourceImportAudit(result, { sourceUrl = '' } = {}) {
  const changes = [];
  changes.push({ field: 'kind', label: '类型', type: 'enum', to: String(result?.kind || '') });
  if (result?.ruleType) {
    changes.push({
      field: 'ruleType',
      label: '规则子类型',
      type: 'enum',
      to: String(result.ruleType),
    });
  }
  const bytes = Number(result?.bytes) || 0;
  changes.push({ field: 'content.bytes', label: '内容大小', type: 'number', to: bytes });
  const sourceHost = maskHost(sourceUrl);
  if (sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', to: sourceHost });
  }
  return buildAuditDetail({
    changes,
    extra: {
      kind: result?.kind || '',
      ...(result?.ruleType ? { rule_type: result.ruleType } : {}),
      bytes,
    },
  });
}

export function resourceRestoreAudit(beforeResource, afterResource, { version = null } = {}) {
  const before = resourceState(beforeResource);
  const after = resourceState(afterResource);
  const changes = [];
  if (after.kind === 'rules') {
    pushValue(changes, {
      field: 'behavior',
      label: '规则行为',
      type: 'enum',
      from: before.behavior,
      to: after.behavior,
    });
    pushValue(changes, {
      field: 'format',
      label: '输出格式',
      type: 'enum',
      from: before.format,
      to: after.format,
    });
  }
  if (after.kind === 'ai_model') {
    // 恢复不会改动 AI Key；这里只比较安全的连接与计费字段。
    pushAiChanges(changes, before.ai, after.ai, { aiKeyStatus: '' });
  }
  const content =
    after.kind === 'ai_model'
      ? null
      : versionContent(version, { bytes: after.contentBytes });
  return buildAuditDetail({
    changes,
    content,
    extra: {
      targetVersionNo: version?.restoredFromVersionNo ?? null,
      newVersionNo: version?.versionNo ?? null,
    },
  });
}

export function resourceSyncAudit(beforeResource, afterResource, { version = null } = {}) {
  const before = resourceState(beforeResource);
  const after = resourceState(afterResource);
  const content =
    after.kind === 'ai_model'
      ? null
      : versionContent(version, {
          bytes: after.contentBytes,
          sourceHost: maskHost(before.sourceUrl),
        });
  return buildAuditDetail({
    changes: [],
    content,
    extra: { kind: after.kind, changed: true },
  });
}

/* ----------------------------- 聚合 ----------------------------- */

function resourceNameResolver(ids) {
  const numeric = [
    ...new Set(
      (Array.isArray(ids) ? ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
  const names = new Map();
  for (let offset = 0; offset < numeric.length; offset += 400) {
    const chunk = numeric.slice(offset, offset + 400);
    try {
      const rows = db
        .prepare(
          `SELECT id, name FROM resources WHERE id IN (${chunk.map(() => '?').join(',')})`
        )
        .all(...chunk);
      for (const row of rows) names.set(Number(row.id), String(row.name || ''));
    } catch {
      /* 名称解析失败时用 #id 兜底 */
    }
  }
  return (id) => {
    const number = Number(id);
    return names.get(number) || `#${number}`;
  };
}

function aggregateSubscriptionNames(aggregate) {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function aggregateMemberLists(aggregate) {
  const kind = String(aggregate?.kind || '');
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  if (kind === 'substore') {
    return {
      subscriptions: aggregateSubscriptionNames(aggregate),
      ruleIds: [],
      sourceNames: [],
      modelNames: [],
      bookNames: [],
      tvSources: [],
      tvCustom: [],
    };
  }
  if (kind === 'rules') {
    const ids = Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds : [];
    const nameOf = resourceNameResolver(ids);
    return {
      subscriptions: [],
      ruleIds: ids.map((id) => nameOf(id)),
      sourceNames: [],
      modelNames: [],
      bookNames: [],
      tvSources: [],
      tvCustom: [],
    };
  }
  if (kind === 'ai') {
    const ids = Array.isArray(config.modelIds) ? config.modelIds : [];
    const nameOf = resourceNameResolver(ids);
    return {
      subscriptions: [],
      ruleIds: [],
      sourceNames: [],
      modelNames: ids.map((id) => nameOf(id)),
      bookNames: [],
      tvSources: [],
      tvCustom: [],
    };
  }
  if (kind === 'book_source') {
    const ids = Array.isArray(config.resourceIds) ? config.resourceIds : [];
    const nameOf = resourceNameResolver(ids);
    return {
      subscriptions: [],
      ruleIds: [],
      sourceNames: [],
      modelNames: [],
      bookNames: ids.map((id) => nameOf(id)),
      tvSources: [],
      tvCustom: [],
    };
  }
  if (kind === 'tvbox') {
    const ids = Array.isArray(config.customResourceIds) ? config.customResourceIds : [];
    const nameOf = resourceNameResolver(ids);
    const sources = Array.isArray(config.sources) ? config.sources : [];
    return {
      subscriptions: [],
      ruleIds: [],
      sourceNames: [],
      modelNames: [],
      bookNames: [],
      tvSources: memberIdentityList(sources, (source) => maskHost(source.url) || ''),
      tvCustom: ids.map((id) => nameOf(id)),
    };
  }
  return {
    subscriptions: [],
    ruleIds: [],
    sourceNames: [],
    modelNames: [],
    bookNames: [],
    tvSources: [],
    tvCustom: [],
  };
}

const DEFAULT_AI_MODEL_WEIGHT = 10;

function auditModelWeight(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_AI_MODEL_WEIGHT;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 100
    ? number
    : DEFAULT_AI_MODEL_WEIGHT;
}

/**
 * AI 聚合的有效权重，按模型资源名称输出。权重不是密钥，可明文记录；
 * 旧数据缺失 / 非法值按默认 10 处理，与读取归一化保持一致。
 */
function aggregateModelWeights(aggregate) {
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  const ids = Array.isArray(config.modelIds) ? config.modelIds : [];
  if (!ids.length) return [];
  const nameOf = resourceNameResolver(ids);
  const weights =
    config.modelWeights &&
    typeof config.modelWeights === 'object' &&
    !Array.isArray(config.modelWeights)
      ? config.modelWeights
      : {};
  const seen = new Set();
  const items = [];
  for (const rawId of ids) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, name: nameOf(id), weight: auditModelWeight(weights[String(id)]) });
  }
  return items;
}

function pushAggregateMembers(changes, aggregate, members, { snapshot = false, side = 'to' } = {}) {
  const kind = String(aggregate?.kind || '');
  if (kind === 'substore') {
    memberChange(changes, {
      field: 'config.subscriptions',
      label: '代理订阅成员',
      beforeList: members.subscriptions,
      afterList: members.subscriptions,
      snapshot,
      side,
    });
    return;
  }
  if (kind === 'rules') {
    memberChange(changes, {
      field: 'ruleIds',
      label: '规则资源成员',
      beforeList: members.ruleIds,
      afterList: members.ruleIds,
      snapshot,
      side,
    });
    return;
  }
  if (kind === 'ai') {
    memberChange(changes, {
      field: 'config.modelIds',
      label: 'AI 模型成员',
      beforeList: members.modelNames,
      afterList: members.modelNames,
      snapshot,
      side,
    });
    return;
  }
  if (kind === 'book_source') {
    memberChange(changes, {
      field: 'config.resourceIds',
      label: '书源成员',
      beforeList: members.bookNames,
      afterList: members.bookNames,
      snapshot,
      side,
    });
    return;
  }
  if (kind === 'tvbox') {
    memberChange(changes, {
      field: 'config.sources',
      label: 'TVBox 源',
      beforeList: members.tvSources,
      afterList: members.tvSources,
      snapshot,
      side,
    });
    memberChange(changes, {
      field: 'config.customResourceIds',
      label: '自定义 TVBox 源',
      beforeList: members.tvCustom,
      afterList: members.tvCustom,
      snapshot,
      side,
    });
  }
}

function pushAggregateConfigSnapshot(changes, aggregate, side) {
  const kind = String(aggregate?.kind || '');
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  if (kind === 'rules') {
    changes.push({
      field: 'config.ruleType',
      label: '规则子类型',
      type: 'enum',
      [side]: String(config.ruleType || 'proxy'),
    });
    changes.push({
      field: 'config.behavior',
      label: '规则行为',
      type: 'enum',
      [side]: String(config.behavior || 'classical'),
    });
    changes.push({
      field: 'config.format',
      label: '输出格式',
      type: 'enum',
      [side]: String(config.format || 'text'),
    });
  } else if (kind === 'ai') {
    changes.push({
      field: 'config.scene',
      label: '网关场景',
      type: 'enum',
      [side]: aiSceneLabel(config.scene),
    });
    changes.push({
      field: 'config.strategy',
      label: '切换策略',
      type: 'enum',
      [side]: String(config.strategy || ''),
    });
    changes.push({
      field: 'config.failover',
      label: '故障转移',
      type: 'bool',
      [side]: Boolean(config.failover),
    });
    for (const model of aggregateModelWeights(aggregate)) {
      changes.push({
        field: 'config.modelWeights',
        label: `模型权重 · ${model.name}`,
        type: 'number',
        [side]: model.weight,
      });
    }
  } else if (kind === 'book_source') {
    changes.push({
      field: 'config.mode',
      label: '成员模式',
      type: 'enum',
      [side]: config.mode === 'selected' ? 'selected' : 'all',
    });
    changes.push({
      field: 'config.healthFilter',
      label: '健康过滤',
      type: 'enum',
      [side]: config.healthFilter === 'reachable' ? 'reachable' : 'all',
    });
  }
}

function pushAggregateOptions(changes, aggregate, side) {
  const options = aggregate?.options && typeof aggregate.options === 'object' ? aggregate.options : null;
  if (!options) return;
  const fields = [
    ['mixedPort', '混合端口', 'number'],
    ['allowLan', '允许局域网', 'bool'],
    ['ipv6', 'IPv6', 'bool'],
    ['dns', 'DNS 模式', 'enum'],
  ];
  for (const [key, label, type] of fields) {
    if (options[key] === undefined) continue;
    changes.push({
      field: `options.${key}`,
      label,
      type,
      [side]: options[key],
    });
  }
}

export function aggregateCreateAudit(aggregate) {
  const members = aggregateMemberLists(aggregate);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: String(aggregate?.name || '') });
  changes.push({ field: 'slug', label: '公开路径', type: 'text', to: String(aggregate?.slug || '') });
  changes.push({ field: 'kind', label: '类型', type: 'enum', to: String(aggregate?.kind || '') });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', to: Boolean(aggregate?.enabled) });
  if (aggregate?.collection) {
    changes.push({ field: 'collection', label: '组合订阅', type: 'text', to: String(aggregate.collection) });
  }
  if (aggregate?.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAggregateMembers(changes, aggregate, members, { snapshot: true, side: 'to' });
  pushAggregateConfigSnapshot(changes, aggregate, 'to');
  pushAggregateOptions(changes, aggregate, 'to');
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: {
      kind: String(aggregate?.kind || ''),
      subscriptions: members.subscriptions.length,
    },
  });
}

export function aggregateUpdateAudit(beforeAggregate, afterAggregate) {
  const beforeMembers = aggregateMemberLists(beforeAggregate);
  const afterMembers = aggregateMemberLists(afterAggregate);
  const changes = [];
  pushValue(changes, {
    field: 'name',
    label: '名称',
    from: String(beforeAggregate?.name || ''),
    to: String(afterAggregate?.name || ''),
  });
  pushValue(changes, {
    field: 'slug',
    label: '公开路径',
    from: String(beforeAggregate?.slug || ''),
    to: String(afterAggregate?.slug || ''),
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeAggregate?.enabled),
    to: Boolean(afterAggregate?.enabled),
  });
  pushValue(changes, {
    field: 'collection',
    label: '组合订阅',
    from: String(beforeAggregate?.collection || ''),
    to: String(afterAggregate?.collection || ''),
  });
  pushSecret(changes, {
    field: 'accessToken',
    label: '访问密钥',
    change: secretStatus(beforeAggregate?.accessToken, afterAggregate?.accessToken),
  });
  const kind = String(afterAggregate?.kind || '');
  if (kind === 'substore') {
    memberChange(changes, {
      field: 'config.subscriptions',
      label: '代理订阅成员',
      beforeList: beforeMembers.subscriptions,
      afterList: afterMembers.subscriptions,
    });
  } else if (kind === 'rules') {
    memberChange(changes, {
      field: 'ruleIds',
      label: '规则资源成员',
      beforeList: beforeMembers.ruleIds,
      afterList: afterMembers.ruleIds,
    });
    const beforeConfig = beforeAggregate?.config || {};
    const afterConfig = afterAggregate?.config || {};
    pushValue(changes, {
      field: 'config.behavior',
      label: '规则行为',
      type: 'enum',
      from: String(beforeConfig.behavior || ''),
      to: String(afterConfig.behavior || ''),
    });
    pushValue(changes, {
      field: 'config.format',
      label: '输出格式',
      type: 'enum',
      from: String(beforeConfig.format || ''),
      to: String(afterConfig.format || ''),
    });
  } else if (kind === 'ai') {
    memberChange(changes, {
      field: 'config.modelIds',
      label: 'AI 模型成员',
      beforeList: beforeMembers.modelNames,
      afterList: afterMembers.modelNames,
    });
    const beforeConfig = beforeAggregate?.config || {};
    const afterConfig = afterAggregate?.config || {};
    pushValue(changes, {
      field: 'config.scene',
      label: '网关场景',
      type: 'enum',
      from: aiSceneLabel(beforeConfig.scene),
      to: aiSceneLabel(afterConfig.scene),
    });
    pushValue(changes, {
      field: 'config.strategy',
      label: '切换策略',
      type: 'enum',
      from: String(beforeConfig.strategy || ''),
      to: String(afterConfig.strategy || ''),
    });
    pushValue(changes, {
      field: 'config.failover',
      label: '故障转移',
      type: 'bool',
      from: Boolean(beforeConfig.failover),
      to: Boolean(afterConfig.failover),
    });
    const beforeWeights = new Map(
      aggregateModelWeights(beforeAggregate).map((model) => [model.id, model])
    );
    const afterWeights = new Map(
      aggregateModelWeights(afterAggregate).map((model) => [model.id, model])
    );
    const weightIds = [...beforeWeights.keys()];
    for (const id of afterWeights.keys()) {
      if (!beforeWeights.has(id)) weightIds.push(id);
    }
    for (const id of weightIds) {
      const beforeModel = beforeWeights.get(id);
      const afterModel = afterWeights.get(id);
      if (beforeModel && afterModel && beforeModel.weight === afterModel.weight) continue;
      const entry = {
        field: 'config.modelWeights',
        label: `模型权重 · ${afterModel?.name || beforeModel?.name || `#${id}`}`,
        type: 'number',
      };
      if (beforeModel) entry.from = beforeModel.weight;
      if (afterModel) entry.to = afterModel.weight;
      changes.push(entry);
    }
  } else if (kind === 'book_source') {
    memberChange(changes, {
      field: 'config.resourceIds',
      label: '书源成员',
      beforeList: beforeMembers.bookNames,
      afterList: afterMembers.bookNames,
    });
    const beforeConfig = beforeAggregate?.config || {};
    const afterConfig = afterAggregate?.config || {};
    pushValue(changes, {
      field: 'config.mode',
      label: '成员模式',
      type: 'enum',
      from: beforeConfig.mode === 'selected' ? 'selected' : 'all',
      to: afterConfig.mode === 'selected' ? 'selected' : 'all',
    });
    pushValue(changes, {
      field: 'config.healthFilter',
      label: '健康过滤',
      type: 'enum',
      from: beforeConfig.healthFilter === 'reachable' ? 'reachable' : 'all',
      to: afterConfig.healthFilter === 'reachable' ? 'reachable' : 'all',
    });
  } else if (kind === 'tvbox') {
    memberChange(changes, {
      field: 'config.sources',
      label: 'TVBox 源',
      beforeList: beforeMembers.tvSources,
      afterList: afterMembers.tvSources,
    });
    memberChange(changes, {
      field: 'config.customResourceIds',
      label: '自定义 TVBox 源',
      beforeList: beforeMembers.tvCustom,
      afterList: afterMembers.tvCustom,
    });
  }
  if (kind === 'substore') {
    const beforeOptions = beforeAggregate?.options || {};
    const afterOptions = afterAggregate?.options || {};
    for (const [key, label, type] of [
      ['mixedPort', '混合端口', 'number'],
      ['allowLan', '允许局域网', 'bool'],
      ['ipv6', 'IPv6', 'bool'],
      ['dns', 'DNS 模式', 'enum'],
    ]) {
      pushValue(changes, {
        field: `options.${key}`,
        label,
        type,
        from: beforeOptions[key],
        to: afterOptions[key],
      });
    }
  }
  return buildAuditDetail({
    changes,
    extra: { kind, enabled: Boolean(afterAggregate?.enabled) },
  });
}

export function aggregateToggleAudit(beforeAggregate, afterAggregate) {
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeAggregate?.enabled),
    to: Boolean(afterAggregate?.enabled),
  });
  return buildAuditDetail({
    changes,
    extra: { kind: String(afterAggregate?.kind || '') },
  });
}

export function aggregateDeleteAudit(aggregate) {
  const members = aggregateMemberLists(aggregate);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: String(aggregate?.name || '') });
  changes.push({ field: 'slug', label: '公开路径', type: 'text', from: String(aggregate?.slug || '') });
  changes.push({ field: 'kind', label: '类型', type: 'enum', from: String(aggregate?.kind || '') });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', from: Boolean(aggregate?.enabled) });
  if (aggregate?.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  if (aggregate?.collection) {
    changes.push({
      field: 'collection',
      label: '组合订阅',
      type: 'text',
      from: String(aggregate.collection),
    });
  }
  pushAggregateMembers(changes, aggregate, members, { snapshot: true, side: 'from' });
  pushAggregateConfigSnapshot(changes, aggregate, 'from');
  pushAggregateOptions(changes, aggregate, 'from');
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: { kind: String(aggregate?.kind || '') },
  });
}

/* ----------------------------- 代理订阅 ----------------------------- */

function subscriptionState(item) {
  const source = item && typeof item === 'object' ? item : {};
  const url = String(source.url || '');
  const sourceType =
    source.source === 'local' ? 'local' : source.source === 'remote' ? 'remote' : url ? 'remote' : 'local';
  return {
    name: String(source.name || ''),
    displayName: String(source.displayName ?? source['display-name'] ?? ''),
    remark: String(source.remark || ''),
    source: sourceType,
    url,
    sourceHost: maskHostList(url),
    ua: String(source.ua || ''),
    subUserinfo: String(source.subUserinfo || ''),
    noCache: Boolean(source.noCache),
    noFlow: Boolean(source.noFlow),
    mergeSources: ['localFirst', 'remoteFirst'].includes(source.mergeSources)
      ? source.mergeSources
      : '',
    tag: Array.isArray(source.tag) ? source.tag.map((tag) => String(tag)) : [],
    processCount: Array.isArray(source.process) ? source.process.length : 0,
    contentBytes: Buffer.byteLength(String(source.content || ''), 'utf8'),
  };
}

export function subscriptionCreateAudit(subscription, { enabled = true, hasAccessToken = false } = {}) {
  const state = subscriptionState(subscription);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: state.name });
  changes.push({ field: 'displayName', label: '显示名称', type: 'text', to: state.displayName });
  changes.push({ field: 'source', label: '来源类型', type: 'enum', to: state.source });
  if (state.sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', to: state.sourceHost });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', to: Boolean(enabled) });
  if (state.tag.length) {
    changes.push({ field: 'tag', label: '标签', type: 'list', to: state.tag.slice(0, 10) });
  }
  if (state.processCount) {
    changes.push({ field: 'process', label: '处理链', type: 'number', to: state.processCount });
  }
  if (hasAccessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    content: { bytes: state.contentBytes },
  });
}

export function subscriptionUpdateAudit(
  beforeSubscription,
  afterSubscription,
  { accessTokenChange = '', accessTokenRequested = false } = {}
) {
  const before = subscriptionState(beforeSubscription);
  const after = subscriptionState(afterSubscription);
  const changes = [];
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, {
    field: 'displayName',
    label: '显示名称',
    from: before.displayName,
    to: after.displayName,
  });
  pushLength(changes, {
    field: 'remark',
    label: '备注',
    from: before.remark.length,
    to: after.remark.length,
  });
  pushValue(changes, {
    field: 'source',
    label: '来源类型',
    type: 'enum',
    from: before.source,
    to: after.source,
  });
  if (before.url !== after.url) {
    if (before.sourceHost && after.sourceHost && before.sourceHost === after.sourceHost) {
      pushSecret(changes, { field: 'sourceHost', label: '来源主机', change: 'updated' });
    } else {
      changes.push({
        field: 'sourceHost',
        label: '来源主机',
        type: 'url',
        from: before.sourceHost,
        to: after.sourceHost,
      });
    }
  }
  pushSecret(changes, {
    field: 'ua',
    label: 'User-Agent',
    change: secretStatus(before.ua, after.ua),
  });
  pushSecret(changes, {
    field: 'subUserinfo',
    label: '订阅用户信息',
    change: secretStatus(before.subUserinfo, after.subUserinfo),
  });
  pushValue(changes, {
    field: 'noCache',
    label: '禁用缓存',
    type: 'bool',
    from: before.noCache,
    to: after.noCache,
  });
  pushValue(changes, {
    field: 'noFlow',
    label: '流量信息',
    type: 'bool',
    from: before.noFlow,
    to: after.noFlow,
  });
  pushValue(changes, {
    field: 'mergeSources',
    label: '合并来源',
    type: 'enum',
    from: before.mergeSources,
    to: after.mergeSources,
  });
  listChange(changes, {
    field: 'tag',
    label: '标签',
    before: before.tag,
    after: after.tag,
  });
  pushValue(changes, {
    field: 'process',
    label: '处理链',
    type: 'number',
    from: before.processCount,
    to: after.processCount,
  });
  pushSecret(changes, {
    field: 'accessToken',
    label: '访问密钥',
    change: accessTokenChange,
  });
  const bytesDelta = after.contentBytes - before.contentBytes;
  const content = bytesDelta !== 0 ? { bytes: after.contentBytes, bytesDelta } : null;
  return buildAuditDetail({
    changes,
    content,
    extra: {
      renamed: Boolean(before.name && after.name && before.name !== after.name),
      accessTokenChanged: Boolean(accessTokenRequested),
    },
  });
}

export function subscriptionToggleAudit(name, beforeEnabled, afterEnabled) {
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeEnabled),
    to: Boolean(afterEnabled),
  });
  return buildAuditDetail({ changes });
}

export function subscriptionDeleteAudit(subscription, { enabled = true, hasAccessToken = false } = {}) {
  const state = subscriptionState(subscription);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: state.name });
  changes.push({ field: 'source', label: '来源类型', type: 'enum', from: state.source });
  if (state.sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', from: state.sourceHost });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', from: Boolean(enabled) });
  if (state.tag.length) {
    changes.push({ field: 'tag', label: '标签', type: 'list', from: state.tag.slice(0, 10) });
  }
  if (hasAccessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    content: { bytes: state.contentBytes },
  });
}

/* ----------------------------- 通知渠道 ----------------------------- */

function channelState(input) {
  const state = input && typeof input === 'object' ? input : {};
  return {
    name: String(state.name || ''),
    type: String(state.type || ''),
    enabled: Boolean(state.enabled),
    events: Array.isArray(state.events) ? state.events.map((event) => String(event)) : [],
    allowPrivate: Boolean(state.allowPrivate),
    configAvailable: Boolean(state.configAvailable),
    targetMask: String(state.targetMask || ''),
    targetRaw: String(state.targetRaw || ''),
    headerName: String(state.headerName || ''),
    tokenRaw: String(state.tokenRaw || ''),
    headerValueRaw: String(state.headerValueRaw || ''),
    signingSecretRaw: String(state.signingSecretRaw || ''),
    ntfyTokenRaw: String(state.ntfyTokenRaw || ''),
    barkKeyRaw: String(state.barkKeyRaw || ''),
    gotifyTokenRaw: String(state.gotifyTokenRaw || ''),
  };
}

function pushChannelSecrets(changes, state, { snapshot = false } = {}) {
  const entries = [
    ['token', 'PushPlus Token', state.tokenRaw],
    ['headerValue', '鉴权头值', state.headerValueRaw],
    ['signingSecret', '签名密钥', state.signingSecretRaw],
    ['ntfyToken', 'ntfy Token', state.ntfyTokenRaw],
    ['barkKey', 'Bark device key', state.barkKeyRaw],
    ['gotifyToken', 'Gotify app token', state.gotifyTokenRaw],
  ];
  for (const [field, label, raw] of entries) {
    if (snapshot) {
      if (raw) pushSecret(changes, { field, label, change: 'set' });
    }
  }
}

export function notificationCreateAudit(input) {
  const state = channelState(input);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: state.name });
  changes.push({ field: 'type', label: '类型', type: 'enum', to: state.type });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', to: state.enabled });
  if (state.events.length) {
    changes.push({ field: 'events', label: '事件订阅', type: 'list', to: state.events });
  }
  changes.push({ field: 'allowPrivate', label: '允许内网', type: 'bool', to: state.allowPrivate });
  if (state.targetMask) {
    changes.push({ field: 'target', label: '目标地址', type: 'url', to: state.targetMask });
  }
  if (state.headerName) {
    changes.push({ field: 'headerName', label: '鉴权头名称', type: 'text', to: state.headerName });
  }
  pushChannelSecrets(changes, state, { snapshot: true });
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: {
      type: state.type,
      enabled: state.enabled,
      events: state.events,
      allowPrivate: state.allowPrivate,
      configAvailable: state.configAvailable,
    },
  });
}

function pushTargetChange(changes, before, after) {
  if (before.targetRaw === after.targetRaw && before.targetMask === after.targetMask) return;
  if (
    before.targetRaw &&
    after.targetRaw &&
    before.targetMask === after.targetMask
  ) {
    pushSecret(changes, { field: 'target', label: '目标地址', change: 'updated' });
    return;
  }
  // 任一地址无法安全展示（有原值但没有掩码）时只记状态。
  if (
    (before.targetRaw && !before.targetMask) ||
    (after.targetRaw && !after.targetMask)
  ) {
    pushSecret(changes, { field: 'target', label: '目标地址', change: 'updated' });
    return;
  }
  changes.push({
    field: 'target',
    label: '目标地址',
    type: 'url',
    from: before.targetMask,
    to: after.targetMask,
  });
}

export function notificationUpdateAudit(beforeInput, afterInput) {
  const before = channelState(beforeInput);
  const after = channelState(afterInput);
  const changes = [];
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, {
    field: 'type',
    label: '类型',
    type: 'enum',
    from: before.type,
    to: after.type,
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  listChange(changes, {
    field: 'events',
    label: '事件订阅',
    before: before.events,
    after: after.events,
  });
  pushValue(changes, {
    field: 'allowPrivate',
    label: '允许内网',
    type: 'bool',
    from: before.allowPrivate,
    to: after.allowPrivate,
  });
  pushValue(changes, {
    field: 'configAvailable',
    label: '配置可用',
    type: 'bool',
    from: before.configAvailable,
    to: after.configAvailable,
  });
  pushTargetChange(changes, before, after);
  pushValue(changes, {
    field: 'headerName',
    label: '鉴权头名称',
    from: before.headerName,
    to: after.headerName,
  });
  pushSecret(changes, {
    field: 'headerValue',
    label: '鉴权头值',
    change: secretStatus(before.headerValueRaw, after.headerValueRaw),
  });
  pushSecret(changes, {
    field: 'token',
    label: 'PushPlus Token',
    change: secretStatus(before.tokenRaw, after.tokenRaw),
  });
  pushSecret(changes, {
    field: 'signingSecret',
    label: '签名密钥',
    change: secretStatus(before.signingSecretRaw, after.signingSecretRaw),
  });
  pushSecret(changes, {
    field: 'ntfyToken',
    label: 'ntfy Token',
    change: secretStatus(before.ntfyTokenRaw, after.ntfyTokenRaw),
  });
  pushSecret(changes, {
    field: 'barkKey',
    label: 'Bark device key',
    change: secretStatus(before.barkKeyRaw, after.barkKeyRaw),
  });
  pushSecret(changes, {
    field: 'gotifyToken',
    label: 'Gotify app token',
    change: secretStatus(before.gotifyTokenRaw, after.gotifyTokenRaw),
  });
  return buildAuditDetail({
    changes,
    extra: {
      type: after.type,
      enabled: after.enabled,
      events: after.events,
      allowPrivate: after.allowPrivate,
      configAvailable: after.configAvailable,
    },
  });
}

export function notificationToggleAudit(beforeInput, afterInput) {
  const before = channelState(beforeInput);
  const after = channelState(afterInput);
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: before.enabled,
    to: after.enabled,
  });
  return buildAuditDetail({
    changes,
    extra: { type: after.type },
  });
}

export function notificationDeleteAudit(input) {
  const state = channelState(input);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: state.name });
  changes.push({ field: 'type', label: '类型', type: 'enum', from: state.type });
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', from: state.enabled });
  if (state.events.length) {
    changes.push({ field: 'events', label: '事件订阅', type: 'list', from: state.events });
  }
  changes.push({ field: 'allowPrivate', label: '允许内网', type: 'bool', from: state.allowPrivate });
  if (state.targetMask) {
    changes.push({ field: 'target', label: '目标地址', type: 'url', from: state.targetMask });
  }
  if (state.headerName) {
    changes.push({ field: 'headerName', label: '鉴权头名称', type: 'text', from: state.headerName });
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: { type: state.type },
  });
}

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

const SETTINGS_REQUEST_FIELDS = new Set([
  ...SETTINGS_FIELDS.map(([field]) => field),
  'aiApiKey',
]);

export function settingsUpdateAudit(beforeSettings, afterSettings, {
  input = {},
  beforeApiKey = '',
  afterApiKey = '',
} = {}) {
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

  let aiKeyChange = '';
  if (typeof input.aiApiKey === 'string') {
    aiKeyChange = secretStatus(beforeApiKey, afterApiKey);
    pushSecret(changes, { field: 'aiApiKey', label: 'AI 密钥', change: aiKeyChange });
  }

  const fields = Object.keys(input && typeof input === 'object' ? input : {}).filter((key) =>
    SETTINGS_REQUEST_FIELDS.has(key)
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

export function credentialsUpdateAudit({ oldUsername = '', newUsername = '', passwordChanged = false } = {}) {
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
  const changes = [
    { field: 'username', label: '账号', type: 'text', to: String(username || '') },
  ];
  return buildAuditDetail({ snapshot: true, changes });
}
