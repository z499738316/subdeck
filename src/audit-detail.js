import { createResourceAudit } from './modules/audit-detail/resources/index.js';
import { createBookSourceHeaderAudit } from './modules/audit-detail/resources/headers.js';
import { createAggregateAudit } from './modules/audit-detail/aggregates/index.js';
import { createSubscriptionAudit } from './modules/audit-detail/subscriptions/index.js';
import { createNotificationAudit } from './modules/audit-detail/notifications/index.js';
import { createAiAudit } from './modules/audit-detail/ai/index.js';
import {
  AUDIT_DETAIL_BUDGET,
  AUDIT_DETAIL_MAX,
  AUDIT_DETAIL_VERSION,
  FIELD_LABELS,
  SECRET_STATUSES,
} from './modules/audit-detail/core/constants.js';
import {
  clampText,
  deriveSummary,
  entryPriority,
  maskHost,
  maskHostList,
  maskUrl,
  sanitizeContent,
  sanitizeEntry,
  sanitizeExtra,
  sliceCodePoints,
} from './modules/audit-detail/core/sanitize.js';
import { createSettingsAudit } from './modules/audit-detail/core/settings.js';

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

export { AUDIT_DETAIL_BUDGET, AUDIT_DETAIL_MAX, AUDIT_DETAIL_VERSION };
export { maskHost, maskHostList, maskUrl };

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

const settingsAudits = createSettingsAudit(
  Object.freeze({
    buildAuditDetail,
    pushValue,
    pushUrlChange,
    pushSecret,
    secretStatus,
  }),
);

export const { settingsUpdateAudit, credentialsUpdateAudit, setupAudit } = settingsAudits;
