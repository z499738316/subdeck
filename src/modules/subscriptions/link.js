import {
  aggregateCollectionName,
  ensureAggregateCollection,
  findHiddenSubscriptionLink,
  listSubscriptionDetails,
  subscriptionAccessTokenForLink,
  syncHiddenLinkAccessToken,
} from '../../substore.js';
import {
  deleteAggregate,
  findAggregateBySlug,
  insertAggregate,
  normalizeAggregateInput,
  resolveAggregateFormat,
} from '../../aggregates.js';
import { HttpError } from '../../errors.js';

/*
 * 订阅独立公开链接（隐藏聚合）。
 *
 * 单条订阅的公开链接复用隐藏聚合存储：首次复制时才懒创建，重复复制复用同一
 * 条隐藏聚合；格式/选项必须在懒创建之前校验，错误请求不得产生副作用。
 * 这里只负责链接与服务端 URL 拼接，列表/密钥解析仍走 src/substore.js。
 */

/** 复制链接支持的格式选项，顺序即 URL 查询参数顺序。 */
export const SUBSCRIPTION_FORMAT_OPTIONS = ['includeUnsupportedProxy', 'prettyYaml', 'noFlow'];

export function subscriptionLinkName(name) {
  const title = String(name || '代理订阅').trim() || '代理订阅';
  const suffix = ' · 订阅链接';
  return `${title.slice(0, 80 - suffix.length)}${suffix}`;
}

export function slugifySubscriptionLink(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
}

/** 懒创建/读取隐藏独立链接；不改动普通聚合。 */
export async function ensureSubscriptionLink(name) {
  let link = findHiddenSubscriptionLink(name);
  if (link) return { link, created: false };
  const token = subscriptionAccessTokenForLink(name);
  const base = slugifySubscriptionLink(name) || `agg-${Math.random().toString(36).slice(2, 8)}`;
  let slug = base;
  let suffix = 2;
  while (findAggregateBySlug(slug)) {
    slug = `${base.slice(0, 56)}-${suffix}`;
    suffix += 1;
    if (suffix > 999) {
      slug = `agg-${Date.now().toString(36)}`;
      break;
    }
  }
  const { errors, value } = normalizeAggregateInput({
    name: subscriptionLinkName(name),
    slug,
    kind: 'substore',
    subscriptions: [name],
    accessToken: token,
    enabled: true,
    hidden: true,
  });
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  const created = insertAggregate(value);
  try {
    await ensureAggregateCollection(aggregateCollectionName(created.id), [name], {
      displayName: created.name,
    });
  } catch (err) {
    deleteAggregate(created.id);
    throw err;
  }
  link = findHiddenSubscriptionLink(name);
  return { link, created: true };
}

export function resolveSubscriptionLinkFormat(input) {
  const target = input?.target;
  if (target === undefined || target === null || target === '') {
    return resolveAggregateFormat('mihomo');
  }
  if (typeof target !== 'string') throw new HttpError(400, '不支持的订阅格式');
  const format = resolveAggregateFormat(target);
  if (!format) throw new HttpError(400, '不支持的订阅格式');
  return format;
}

export function readSubscriptionFormatOptions(input) {
  const options = {};
  for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
    const value = input?.[key];
    if (value === undefined) {
      options[key] = false;
      continue;
    }
    if (typeof value !== 'boolean') throw new HttpError(400, '订阅格式选项不合法');
    options[key] = value;
  }
  return options;
}

export function subscriptionLinkPath(link, format, options = {}) {
  // 非 mihomo 格式必须由 slug 重新拼 /sub/<slug>?target=<规范 id>，
  // 不能对默认 .yaml 的 publicPath 做字符串替换。
  const slug = String(link?.slug || '');
  const query = [];
  if (format.id === 'mihomo') {
    for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
      if (options[key]) query.push(`${key}=true`);
    }
    const path = slug ? `/sub/${slug}.yaml` : link?.publicPath || '/sub/.yaml';
    return query.length ? `${path}?${query.join('&')}` : path;
  }
  query.push(`target=${encodeURIComponent(format.id)}`);
  for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
    if (options[key]) query.push(`${key}=true`);
  }
  return `/sub/${slug}?${query.join('&')}`;
}

/** 供复制链接/更新接口在服务端拼一次完整链接；绝不写日志或响应缓存。 */
export function subscriptionLinkUrl(
  base,
  link,
  token,
  format = resolveAggregateFormat('mihomo'),
  options = {},
) {
  const path = subscriptionLinkPath(link, format, options);
  const separator = path.includes('?') ? '&' : '?';
  return `${base}${path}${token ? `${separator}token=${encodeURIComponent(token)}` : ''}`;
}

export function createSubscriptionLinkHandlers({
  sendJson,
  readJson,
  audit,
  decodeName,
  publicBaseFor,
}) {
  async function handleCopySubStoreSubscriptionLink(req, res, { params }) {
    const name = decodeName(params[0]);
    const body = await readJson(req);
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const details = await listSubscriptionDetails();
    const subscription = details.find((item) => item.name === name);
    if (!subscription) throw new HttpError(404, `订阅「${name}」不存在`);
    if (!subscription.enabled) {
      throw new HttpError(400, '代理订阅已停用，请先启用后再创建公开链接');
    }
    // 格式与选项必须在懒创建/同步隐藏链接之前校验，避免错误请求产生副作用。
    const format = resolveSubscriptionLinkFormat(input);
    const options = readSubscriptionFormatOptions(input);
    const token = subscriptionAccessTokenForLink(name);
    const { link, created } = await ensureSubscriptionLink(name);
    // 已存在的隐藏链接也要把当前密钥同步过去（含清除后的空值）。
    syncHiddenLinkAccessToken(name, token);
    audit(req, 'subscription.link', {
      targetType: 'subscription',
      targetName: name,
      detail: {
        created,
        hasAccessToken: Boolean(token),
        target: format.id,
        includeUnsupportedProxy: options.includeUnsupportedProxy,
        prettyYaml: options.prettyYaml,
        noFlow: options.noFlow,
      },
    });
    sendJson(res, 200, {
      url: subscriptionLinkUrl(publicBaseFor(req), link, token, format, options),
      hasAccessToken: Boolean(token),
      link: link
        ? {
            id: link.id,
            slug: link.slug,
            name: link.name,
            publicPath: link.publicPath,
          }
        : null,
      format: { id: format.id, label: format.label },
    });
  }

  return { handleCopySubStoreSubscriptionLink };
}
