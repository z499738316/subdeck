// Sub-Store 订阅 CRUD（S6-6b-1 自 src/substore.js 搬入）。
import {
  db,
  deleteSubscriptionAccessToken,
  deleteSubscriptionContentCacheRows,
  deleteSubscriptionState,
  listSubscriptionStates,
  renameSubscriptionAccessToken,
  renameSubscriptionState,
  setSubscriptionEnabled as persistSubscriptionEnabled,
} from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { aggregateCollectionName, deleteAggregateCollection } from './collections.js';
import { DOWNLOAD_TIMEOUT, parseList, request, requestJson, subscriptionNames } from './client.js';
import { normalizeSubscriptionInput, readName } from './input.js';
import {
  applyAccessTokenChange,
  deleteHiddenLinkAggregates,
  hiddenSubscriptionLinks,
  hostOf,
  readAccessTokenChange,
  subscriptionAccessInfo,
  updateHiddenLinkSubscriptionName,
} from './shared-deps.js';

export async function listSubscriptions() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  const links = hiddenSubscriptionLinks();
  return data
    .map((item) => {
      const name = String(item?.name || '').trim();
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source: item?.source === 'local' ? 'local' : 'remote',
        tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
        enabled: states.get(name) !== false,
        link: links.get(name) || null,
        ...subscriptionAccessInfo(name),
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 列表页只需要摘要，不把订阅地址和本地内容送到前端，减少敏感信息暴露面。
 */
export async function listSubscriptionSummaries() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  const links = hiddenSubscriptionLinks();
  return data
    .map((item) => {
      const source = item?.source === 'local' ? 'local' : 'remote';
      const name = String(item?.name || '').trim();
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source,
        host: source === 'remote' ? hostOf(item?.url) : '',
        tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
        noCache: Boolean(item?.noCache),
        noFlow: Boolean(item?.noFlow),
        mergeSources: ['localFirst', 'remoteFirst'].includes(item?.mergeSources)
          ? item.mergeSources
          : '',
        processCount: Array.isArray(item?.process) ? item.process.length : 0,
        enabled: states.get(name) !== false,
        link: links.get(name) || null,
        ...subscriptionAccessInfo(name),
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 内部使用：一次性返回订阅的探测元信息（含上游地址与 UA）。
 * 仅供服务端体检调度使用，绝不能直接透传给前端或公开响应。
 */
export async function listSubscriptionDetails() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  return data
    .map((item) => {
      const name = String(item?.name || '').trim();
      const url = String(item?.url || '').trim();
      // 体检按「有无远程地址」判断本地/远程，避免把含远程地址的合并订阅
      // 误当成纯本地内容；纯本地订阅不发起探测。
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source: url ? 'remote' : 'local',
        url,
        ua: String(item?.ua || '').trim(),
        noFlow: Boolean(item?.noFlow),
        mergeSources: ['localFirst', 'remoteFirst'].includes(item?.mergeSources)
          ? item.mergeSources
          : '',
        enabled: states.get(name) !== false,
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function getSubscription(name) {
  const key = readName(name, '订阅名称');
  // 上游 GET /api/sub/:name 在订阅不存在时返回 HTML 500，这里改用列表查找，
  // 既能稳定区分 404，也避免把引擎错误页透传给前端。
  const data = parseList(await request('/api/subs'), '订阅');
  const found = data.find((item) => String(item?.name || '').trim() === key);
  if (!found) throw new HttpError(404, `订阅「${key}」不存在`);
  return {
    ...found,
    link: hiddenSubscriptionLinks().get(key) || null,
    ...subscriptionAccessInfo(key),
  };
}

/** 审计专用：订阅完整状态 + 本地启停状态；只在服务端内存中使用。 */
export async function getSubscriptionAuditSnapshot(name) {
  const key = readName(name, '订阅名称');
  const subscription = await getSubscription(key);
  const states = listSubscriptionStates();
  return { ...subscription, enabled: states.get(key) !== false };
}

export async function createSubscription(input) {
  const body = normalizeSubscriptionInput(input, { create: true });
  const accessChange = readAccessTokenChange(input);
  // 上游对同名写入是覆盖语义，这里显式拒绝，避免误改已有订阅。
  if ((await subscriptionNames()).has(body.name)) {
    throw new HttpError(409, `订阅「${body.name}」已存在`);
  }
  const data = await requestJson('/api/subs', { method: 'POST', body }, '订阅');
  // 链接尚未创建时只保存密钥，不主动创建隐藏聚合。
  applyAccessTokenChange(body.name, accessChange);
  return {
    ...(data && typeof data === 'object' ? data : body),
    ...subscriptionAccessInfo(body.name),
  };
}

export async function updateSubscription(name, input) {
  const key = readName(name, '订阅名称');
  const body = normalizeSubscriptionInput(input);
  const accessChange = readAccessTokenChange(input);
  // 上游允许改名为已有名称并产生重复记录，这里显式拦截。
  if (body.name && body.name !== key && (await subscriptionNames()).has(body.name)) {
    throw new HttpError(409, `订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    `/api/sub/${encodeURIComponent(key)}`,
    { method: 'PATCH', body },
    '订阅',
  );
  const nextName =
    (data && typeof data === 'object' && String(data.name || '').trim()) || body.name || key;
  if (nextName !== key) {
    renameSubscriptionState(key, nextName);
    renameSubscriptionAccessToken(key, nextName);
    updateHiddenLinkSubscriptionName(key, nextName);
  }
  applyAccessTokenChange(nextName, accessChange);
  return {
    ...(data && typeof data === 'object' ? data : body),
    link: hiddenSubscriptionLinks().get(nextName) || null,
    ...subscriptionAccessInfo(nextName),
  };
}

// 删除联动容错日志口径：与 hidden-links 的 deleteHiddenLinkAggregates 同 module 名。
const LOG_MODULE = 'substore';

/**
 * 聚合是否引用被删订阅：与 aggregates 域 aggregateSubscriptionNames 同口径解析
 * `config.subscriptions` 成员（字符串或 `{name}` 对象、trim；去重对同名判断无影响），
 * 精确同名匹配，不做子串/前缀。跨模块直引 rows.js 违反 p5 边界，故本地对齐语义；
 * config 损坏一律按不引用处理。
 */
function referencesSubscription(configJson, target) {
  let config;
  try {
    config = JSON.parse(configJson || '{}');
  } catch {
    return false;
  }
  const raw = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  return raw.some((item) => {
    const member = item && typeof item === 'object' ? String(item.name ?? '') : String(item ?? '');
    return member.trim() === target;
  });
}

/**
 * 删除联动（S-33 收口）：隐藏链接聚合删除后，清空仍引用被删订阅名的
 * `kind='substore'` 聚合内容快照，避免已删订阅的节点从旧快照持续回流。
 * 扫描沿 hidden-links 直查先例；清空能力默认走 db 门面行级删除（即 aggregates
 * 域 `clearAggregateContentCache` 的实现体——substore core 反向 import aggregates
 * 门面会新增 import 环），可经参数注入替换（测试故障注入）。逐聚合吞错告警，
 * 扫描/清空任何失败都不阻断订阅删除；返回成功清空的聚合数（命中且清空调用
 * 成功即计入，快照行本为 0 也计入）。
 */
async function clearReferencedContentSnapshots(name, logger, clearContentCache) {
  const target = String(name);
  let rows;
  try {
    rows = db.prepare('SELECT id, config FROM aggregates WHERE kind = ?').all('substore');
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).warn('扫描引用聚合失败，跳过内容快照联动清空', {
      error: errText(err),
    });
    return 0;
  }
  let cleared = 0;
  for (const row of rows) {
    if (!referencesSubscription(row.config, target)) continue;
    try {
      await clearContentCache(row.id);
      cleared += 1;
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).warn('清空引用聚合内容快照失败', {
        aggregateId: Number(row.id),
        error: errText(err),
      });
    }
  }
  return cleared;
}

export async function deleteSubscription(
  name,
  { logger, clearContentCache = deleteSubscriptionContentCacheRows } = {},
) {
  const key = readName(name, '订阅名称');
  await requestJson(`/api/sub/${encodeURIComponent(key)}`, { method: 'DELETE' }, '订阅');
  deleteSubscriptionState(key);
  deleteSubscriptionAccessToken(key);
  // 留守的集合命名/删除能力以闭包注入，避免私有目录反向 import 门面。
  const cleanup = (aggregateId) => deleteAggregateCollection(aggregateCollectionName(aggregateId));
  await deleteHiddenLinkAggregates(key, logger, cleanup);
  // 联动收尾：清空仍引用该订阅名的聚合内容快照；失败只告警，不阻断删除。
  const clearedAggregates = await clearReferencedContentSnapshots(key, logger, clearContentCache);
  return { clearedAggregates };
}

/** 停用/启用订阅；停用后该订阅不参与任何聚合输出。 */
export async function setSubscriptionEnabled(name, enabled) {
  const key = readName(name, '订阅名称');
  if (!(await subscriptionNames()).has(key)) {
    throw new HttpError(404, `订阅「${key}」不存在`);
  }
  const next = Boolean(enabled);
  persistSubscriptionEnabled(key, next);
  return { name: key, enabled: next };
}

export async function previewSubscription(input) {
  const body = {
    name: 'preview',
    source: 'remote',
    process: [],
    ...normalizeSubscriptionInput(input),
  };
  const data = await requestJson(
    '/api/preview/sub?target=JSON',
    { method: 'POST', body, timeout: DOWNLOAD_TIMEOUT },
    '订阅预览',
  );
  const original = Array.isArray(data?.original) ? data.original : [];
  const processed = Array.isArray(data?.processed) ? data.processed : [];
  return { originalCount: original.length, processedCount: processed.length };
}
