/**
 * 审计 detail 清洗与结构构建（S6-4 自 src/audit-detail.js 原样移出，owner=src/audit-detail.js）。
 *
 * 只依赖 ./constants.js；URL/host 掩码、密钥只落状态、extra 白名单与预算裁剪的
 * 中间结构在这里生成，函数体逐字保持，安全语义不变。
 */
import { ALLOWED_TYPES, FIELD_LABELS, P0_FIELDS, P2_FIELDS, SECRET_STATUSES } from './constants.js';

/* ----------------------------- 基础清洗 ----------------------------- */

export function sliceCodePoints(text, max) {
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

export function clampText(value, max) {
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

export function entryPriority(entry) {
  if (P0_FIELDS.has(entry.field)) return 0;
  // 模式变化比普通计费字段更重要，避免大额价格/表达式明细把它裁掉。
  if (entry.field === 'ai.pricing.mode') return 0;
  if (P2_FIELDS.has(entry.field)) return 2;
  if (entry.field.startsWith('ai.pricing.') || entry.field.startsWith('options.')) return 2;
  return 1;
}

export function sanitizeEntry(raw) {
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

export function sanitizeContent(raw) {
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

export function sanitizeExtra(extra) {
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

export function deriveSummary(changes, content) {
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
