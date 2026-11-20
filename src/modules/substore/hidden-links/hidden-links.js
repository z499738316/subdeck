/*
 * 隐藏订阅链接 / 访问令牌域（S4-13 自 src/substore.js 281–465 原样移出）。
 *
 * 11 个函数逐字搬移：hostOf、hiddenSubscriptionLinks、resolveSubscriptionAccessToken、
 * subscriptionAccessInfo、subscriptionAccessTokenForLink、findHiddenSubscriptionLink、
 * syncHiddenLinkAccessToken、readAccessTokenChange、applyAccessTokenChange、
 * updateHiddenLinkSubscriptionName、deleteHiddenLinkAggregates。
 *
 * 安全边界不变：
 * - 加密表（subscription_access_tokens）优先，缺失/解密为空时回退同名单成员旧
 *   隐藏聚合 access_token；损坏 config / 多成员 / 普通聚合 / 他人名称一律跳过；
 * - 读取接口只暴露 hasAccessToken / accessTokenMask，subscriptionAccessTokenForLink
 *   仅供服务端复制/更新链路使用，经根门面原路径导出，不新增公共读取通道；
 * - 删除保留 names.includes(target) 语义（含目标的多成员隐藏聚合也清理），
 *   内部集合清理失败只写一条脱敏 warn，不阻断订阅删除。
 *
 * 无环接线（01 §3.2 / test-plan §0.2）：
 * - db / maskSecret / errText / moduleLogger / HttpError 为无环叶依赖，直接 import；
 * - token 长度常量 SUBSCRIPTION_ACCESS_TOKEN_MIN/MAX 随本域落位（readAccessTokenChange
 *   引用，反向 import 门面被禁），由根门面具名再导出，导出名/取值不变（与 S4-12
 *   BUILTIN_SERVER_ID 落位裁决同口径：禁止反向 import + 字面量 0 差禁双份定义）；
 * - deleteHiddenLinkAggregates(name, logger) 的参数形态原样保留，logger 缺省回退
 *   模块级 substoreLogger（与门面共享 LOG_MODULE='substore' 默认，不显式传 null
 *   时行为不变）；留守的 deleteAggregateCollection / aggregateCollectionName
 *   由根删除入口以 cleanup 闭包传入（第三参数仅内部使用，不新增公开 API），
 *   保证本目录不反向 import src/substore.js。
 */
import { db, getSubscriptionAccessToken, setSubscriptionAccessToken } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { maskSecret } from '../../../infra/crypto.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

export const SUBSCRIPTION_ACCESS_TOKEN_MIN = 6;
export const SUBSCRIPTION_ACCESS_TOKEN_MAX = 128;

// 删除容错日志默认实例：与门面同一 module=substore 口径，注入 logger 也带该默认值。
const LOG_MODULE = 'substore';
const substoreLogger = moduleLogger(LOG_MODULE);

export function hostOf(url) {
  const first = String(url || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return '';
  try {
    return new URL(first).host;
  } catch {
    return '';
  }
}

/** 单订阅链接复用隐藏聚合存储，这里按订阅名汇总给列表接口使用。 */
export function hiddenSubscriptionLinks() {
  const rows = db
    .prepare(
      `SELECT id, name, slug, config, access_token, enabled
         FROM aggregates
        WHERE kind = 'substore' AND hidden = 1`,
    )
    .all();
  const links = new Map();
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions.map(String) : [];
    if (names.length !== 1) continue;
    const token = row.access_token || '';
    links.set(names[0], {
      id: Number(row.id),
      kind: 'substore',
      name: row.name,
      slug: row.slug,
      // 读取接口只暴露状态与掩码，绝不返回明文 token。
      hasAccessToken: Boolean(token),
      accessTokenMask: maskSecret(token),
      enabled: Boolean(row.enabled),
      hidden: true,
      publicPath: `/sub/${row.slug}.yaml`,
    });
  }
  return links;
}

/**
 * 解析订阅当前生效的访问密钥：优先使用 1.26.0 加密表；
 * 兼容旧隐藏聚合上可能已设置的 access_token。
 * 仅供服务端鉴权/复制接口使用，不得直接透传给前端。
 */
function resolveSubscriptionAccessToken(name) {
  const key = String(name);
  const stored = getSubscriptionAccessToken(key);
  if (stored) return stored;
  const rows = db
    .prepare(
      `SELECT config, access_token FROM aggregates
        WHERE kind = 'substore' AND hidden = 1 AND access_token IS NOT NULL AND access_token != ''`,
    )
    .all();
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length === 1 && String(names[0]) === key) return row.access_token || '';
  }
  return '';
}

export function subscriptionAccessInfo(name) {
  const token = resolveSubscriptionAccessToken(name);
  return {
    hasAccessToken: Boolean(token),
    accessTokenMask: maskSecret(token),
  };
}

/** 供复制链接接口在服务端拼一次完整链接；绝不写日志或响应缓存。 */
export function subscriptionAccessTokenForLink(name) {
  return resolveSubscriptionAccessToken(name);
}

export function findHiddenSubscriptionLink(name) {
  return hiddenSubscriptionLinks().get(String(name)) || null;
}

/** 把订阅密钥镜像到已存在的隐藏聚合，公开 /sub 路由沿用现有 access_token 校验。 */
export function syncHiddenLinkAccessToken(name, token) {
  const target = String(name);
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const update = db.prepare('UPDATE aggregates SET access_token = ?, updated_at = ? WHERE id = ?');
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length !== 1 || String(names[0]) !== target) continue;
    update.run(token || null, new Date().toISOString(), row.id);
  }
}

export function readAccessTokenChange(input = {}) {
  if (input.clearAccessToken) return { clear: true };
  if (input.accessToken === undefined || input.accessToken === null) return null;
  const token = String(input.accessToken).trim();
  if (!token) return null;
  if (
    token.length < SUBSCRIPTION_ACCESS_TOKEN_MIN ||
    token.length > SUBSCRIPTION_ACCESS_TOKEN_MAX
  ) {
    throw new HttpError(
      400,
      `访问密钥需为 ${SUBSCRIPTION_ACCESS_TOKEN_MIN}–${SUBSCRIPTION_ACCESS_TOKEN_MAX} 个字符`,
    );
  }
  return { token };
}

export function applyAccessTokenChange(name, change) {
  if (!change) return;
  const token = change.clear ? '' : change.token || '';
  setSubscriptionAccessToken(name, token);
  syncHiddenLinkAccessToken(name, token);
}

export function updateHiddenLinkSubscriptionName(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const update = db.prepare('UPDATE aggregates SET config = ? WHERE id = ?');
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length !== 1 || names[0] !== from) continue;
    update.run(JSON.stringify({ ...config, subscriptions: [to] }), row.id);
  }
}

// cleanup(id)：根门面闭包，执行 deleteAggregateCollection(aggregateCollectionName(id))。
// logger 缺省回退模块级 substoreLogger；显式传 null 时保持 base 的 moduleLogger 回退。
export async function deleteHiddenLinkAggregates(name, logger = substoreLogger, cleanup) {
  const target = String(name);
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const remove = db.prepare('DELETE FROM aggregates WHERE id = ?');
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (!names.includes(target)) continue;
    remove.run(row.id);
    // 集合只是生成链接时的内部缓存；清理失败不影响订阅删除本身。
    await cleanup(row.id).catch((err) =>
      moduleLogger(LOG_MODULE, logger).warn('清理隐藏订阅链接集合失败', {
        aggregateId: row.id,
        error: errText(err),
      }),
    );
  }
}
