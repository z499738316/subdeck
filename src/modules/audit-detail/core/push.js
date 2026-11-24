import { FIELD_LABELS, SECRET_STATUSES } from './constants.js';
import { clampText, maskUrl } from './sanitize.js';

/*
 * 审计明细字段推送器（S6-6b-2 自 src/audit-detail.js 移出）。
 * 只接受白名单结构；secret 只落状态，URL 只落掩码，数组/成员列表限 20 条。
 * 判定顺序与返回结构不变。
 */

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

export {
  listChange,
  memberChange,
  memberIdentityList,
  pushLength,
  pushSecret,
  pushUrlChange,
  pushValue,
  secretStatus,
};
