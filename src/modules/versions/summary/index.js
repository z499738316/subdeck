/*
 * 资源版本集合身份与摘要域（S6-2 自 src/versions.js 原样移出）。
 * 只保存计数/字段名，不保存任何字段值或内容片段；分段保持原求值顺序与返回键序。
 */
import { lcsOps } from '../diff.js';
import { changedFieldKeys, versionContentBytes } from '../payload/index.js';
import { splitLines, stableStringify } from '../shared.js';

function identityOf(value, identityKeys) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of identityKeys) {
      const item = value[key];
      if (item !== undefined && item !== null && String(item) !== '')
        return `k:${key}:${String(item)}`;
    }
    return `j:${stableStringify(value)}`;
  }
  return `v:${stableStringify(value)}`;
}

function multisetDiff(fromItems, toItems, identityKeys = []) {
  const group = (items) => {
    const map = new Map();
    for (const item of items) {
      const identity = identityOf(item, identityKeys);
      if (!map.has(identity)) map.set(identity, []);
      map.get(identity).push(item);
    }
    return map;
  };
  const fromMap = group(fromItems);
  const toMap = group(toItems);
  let added = 0;
  let removed = 0;
  let modified = 0;
  const identities = new Set([...fromMap.keys(), ...toMap.keys()]);
  for (const identity of identities) {
    const fromList = fromMap.get(identity) || [];
    const toList = toMap.get(identity) || [];
    const pairs = Math.min(fromList.length, toList.length);
    for (let i = 0; i < pairs; i += 1) {
      const fromValue = identityKeys.length ? fromList[i] : fromList[i];
      if (stableStringify(fromValue) !== stableStringify(toList[i])) modified += 1;
    }
    if (fromList.length > pairs) removed += fromList.length - pairs;
    if (toList.length > pairs) added += toList.length - pairs;
  }
  return { added, removed, modified };
}

function parseJsonSafe(text) {
  try {
    return { ok: true, value: JSON.parse(String(text ?? '')) };
  } catch {
    return { ok: false, value: null };
  }
}

/* tvbox 分支整体下沉：原分支在 Prettier 折行后超过 60 行上限，按原分支边界切分。 */
function tvboxItemStats(fromPayload, toPayload) {
  const from = parseJsonSafe(fromPayload.content || '');
  const to = parseJsonSafe(toPayload.content || '');
  if (
    !from.ok ||
    !to.ok ||
    !from.value ||
    !to.value ||
    typeof from.value !== 'object' ||
    typeof to.value !== 'object'
  ) {
    return { supported: false, added: 0, removed: 0, modified: 0 };
  }
  let supported = false;
  const totals = { added: 0, removed: 0, modified: 0 };
  const addStats = (stats) => {
    totals.added += stats.added;
    totals.removed += stats.removed;
    totals.modified += stats.modified;
  };
  if (Array.isArray(from.value.urls) || Array.isArray(to.value.urls)) {
    supported = true;
    addStats(multisetDiff(from.value.urls || [], to.value.urls || []));
  }
  for (const field of ['sites', 'lives']) {
    const fromList = Array.isArray(from.value[field]) ? from.value[field] : [];
    const toList = Array.isArray(to.value[field]) ? to.value[field] : [];
    if (!Array.isArray(from.value[field]) && !Array.isArray(to.value[field])) continue;
    supported = true;
    const identity = field === 'sites' ? 'key' : 'name';
    const mapList = (list) =>
      list
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          [identity]: item[identity],
          value: field === 'sites' ? item.name : item.url,
        }));
    addStats(multisetDiff(mapList(fromList), mapList(toList), [identity]));
  }
  return { supported, ...totals };
}

function itemStatsBetween(fromPayload, toPayload) {
  if (!fromPayload || !toPayload) {
    return { supported: false, added: 0, removed: 0, modified: 0 };
  }
  const kind = toPayload.kind;
  if (kind === 'legado_book_source') {
    const from = parseJsonSafe(fromPayload.content || '');
    const to = parseJsonSafe(toPayload.content || '');
    if (!from.ok || !Array.isArray(from.value) || !to.ok || !Array.isArray(to.value)) {
      return { supported: false, added: 0, removed: 0, modified: 0 };
    }
    return { supported: true, ...multisetDiff(from.value, to.value, ['bookSourceUrl']) };
  }
  if (kind === 'rules' && toPayload.ruleType !== 'proxy') {
    const from = parseJsonSafe(fromPayload.content || '');
    const to = parseJsonSafe(toPayload.content || '');
    if (!from.ok || !Array.isArray(from.value) || !to.ok || !Array.isArray(to.value)) {
      return { supported: false, added: 0, removed: 0, modified: 0 };
    }
    return { supported: true, ...multisetDiff(from.value, to.value, ['id']) };
  }
  if (kind === 'tvbox_json') {
    return tvboxItemStats(fromPayload, toPayload);
  }
  return { supported: false, added: 0, removed: 0, modified: 0 };
}

function lineStatsBetween(fromPayload, toPayload) {
  const fromLines = splitLines(fromPayload?.content || '');
  const toLines = splitLines(toPayload?.content || '');
  const diff = lcsOps(fromLines, toLines);
  return { addedLines: diff.adds, removedLines: diff.dels, truncated: diff.truncated };
}

/* 集合类分支的返回构造（D3 分段：键序与 truncated 语义与 base 一致）。 */
function collectionSummary(fields, items, charsDelta, bytesDelta) {
  return {
    mode: fields.length ? 'mixed' : 'items',
    ...(fields.length ? { changedFields: fields } : {}),
    added: items.added,
    removed: items.removed,
    modified: items.modified,
    charsDelta,
    bytesDelta,
    truncated: false,
  };
}

/* 其余分支的 mode 判定与返回构造（D3 分段）。 */
function linesSummary(options) {
  const { kind, fields, lineStats, items, collectionKind, charsDelta, bytesDelta } = options;
  const mode =
    kind === 'rules' && fields.length
      ? lineStats.addedLines + lineStats.removedLines > 0
        ? 'mixed'
        : 'fields'
      : 'lines';
  return {
    mode,
    ...(mode === 'lines' || mode === 'mixed'
      ? { addedLines: lineStats.addedLines, removedLines: lineStats.removedLines }
      : {}),
    ...(fields.length ? { changedFields: fields } : {}),
    charsDelta,
    bytesDelta,
    truncated: lineStats.truncated || (collectionKind && !items.supported),
  };
}

/** 计算版本摘要；只保存计数/字段名，不保存任何字段值或内容片段。 */
export function computeVersionSummary(fromPayload, toPayload) {
  if (!toPayload) {
    return {
      mode: 'initial',
      charsDelta: 0,
      bytesDelta: 0,
      truncated: false,
    };
  }
  const toBytes = versionContentBytes(toPayload);
  const fromBytes = fromPayload ? versionContentBytes(fromPayload) : 0;
  const bytesDelta = toBytes - fromBytes;
  const isAi = toPayload.kind === 'ai_model';
  const charsDelta = isAi
    ? 0
    : String(toPayload.content ?? '').length - String(fromPayload?.content ?? '').length;

  if (!fromPayload) {
    return {
      mode: 'initial',
      charsDelta,
      bytesDelta,
      truncated: false,
    };
  }

  if (isAi) {
    return {
      mode: 'fields',
      changedFields: changedFieldKeys(fromPayload, toPayload),
      charsDelta: 0,
      bytesDelta,
      truncated: false,
    };
  }

  const fields = changedFieldKeys(fromPayload, toPayload);
  const lineStats = lineStatsBetween(fromPayload, toPayload);
  const items = itemStatsBetween(fromPayload, toPayload);
  const collectionKind =
    toPayload.kind === 'legado_book_source' ||
    toPayload.kind === 'tvbox_json' ||
    (toPayload.kind === 'rules' && toPayload.ruleType !== 'proxy');

  if (collectionKind && items.supported) {
    return collectionSummary(fields, items, charsDelta, bytesDelta);
  }

  return linesSummary({
    kind: toPayload.kind,
    fields,
    lineStats,
    items,
    collectionKind,
    charsDelta,
    bytesDelta,
  });
}
