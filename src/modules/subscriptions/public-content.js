import { buildProfileContent, ensureProfileSubscriptionLinks } from '../../profile.js';
import {
  fetchAggregateFormat,
  findAggregateBySlugAndKind,
  inspectAggregateContentCache,
  isAllMembersDisabledError,
  markAggregateContentCacheFailure,
  resolveAggregateFormat,
  saveAggregateContentCache,
} from '../../aggregates.js';
import { safeEqual } from '../../infra/crypto.js';
import { HttpError } from '../../errors.js';
import { sendPublicContent } from '../../http/public-content.js';
import { queryFlag } from '../../shared/query-flag.js';
import { isAggregateExpired } from '../../shared/aggregate-expiry.js';
import { getPublicAggregate, publicToken } from './public-access.js';

/*
 * `/profile/<slug>.yaml`、`/sub/<slug>` 公开响应。
 *
 * 领域渲染（profile 整包、聚合格式转换）保持根级 src/profile.js /
 * src/aggregates.js 的单一实现；这里只负责鉴权、响应头与错误映射。
 * 工厂按 profile / sub 格式拆分，避免单个工厂函数超出门禁上限；旧
 * `/sub/<slug>.yaml` 固定 mihomo 路由已删除，由 public-routes 的守卫统一 404。
 */
export function createPublicContentHandlers(deps) {
  const sendAggregateContent = createAggregateContentSender(deps);
  return {
    ...createPublicProfileHandlers(deps),
    ...createPublicSubFormatHandlers({ ...deps, sendAggregateContent }),
  };
}

function cacheAgeSeconds(cachedAt, now) {
  const at = Date.parse(String(cachedAt || ''));
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, Math.floor((Number(now) - at) / 1000));
}

function contentHeaders(format, mode, cache, extra = {}) {
  return {
    'X-SubDeck-Format': String(format.id),
    'X-SubDeck-Mode': mode,
    'X-SubDeck-Cache': cache,
    ...extra,
  };
}

function sendStaleContent(req, res, format, row, now, setAccessContext) {
  if (setAccessContext) setAccessContext(res, { detail: { cache: 'stale' } });
  sendPublicContent(
    req,
    res,
    row.content,
    format.contentType,
    contentHeaders(format, 'passthrough', 'stale', {
      'X-SubDeck-Cache-Age': String(cacheAgeSeconds(row.cached_at, now)),
    }),
  );
}

function sendAllDisabled(res, sendText, logError, aggregate, format) {
  logError(`[aggregate] 「${aggregate.name}」格式 ${format.id} 代理订阅均已停用`);
  sendText(res, 503, 'All Subscriptions Disabled');
}

/** 本地成员预检先于快照/冷却：全停用 503 永不回退；无成员且无 collection 维持 502。 */
function memberPrecheckHandled(cache, aggregate, format, res, sendText, logError) {
  if (cache.membership.allDisabled) {
    sendAllDisabled(res, sendText, logError, aggregate, format);
    return true;
  }
  if (!cache.membership.enabled.length && !cache.membership.hasCollection) {
    logError(`[aggregate] 「${aggregate.name}」格式 ${format.id} 生成失败: 状态 400`);
    sendText(res, 502, 'Format Unavailable');
    return true;
  }
  return false;
}

function sendFreshContent(req, res, format, cache, result) {
  saveAggregateContentCache({
    aggregateId: cache.aggregateId,
    formatId: format.id,
    signature: cache.signature,
    content: result.content,
    cachedAt: new Date().toISOString(),
  });
  sendPublicContent(
    req,
    res,
    result.content,
    format.contentType,
    contentHeaders(format, result.passthrough ? 'passthrough' : 'aggregate', 'fresh'),
  );
}

/** 生成阶段失败：仅签名匹配时回退；全停用来源标记 503 不当作引擎故障。 */
function handleGenerationFailure({ err, req, res, aggregate, format, cache, deps }) {
  const { sendText, logError, setAccessContext } = deps;
  if (isAllMembersDisabledError(err)) {
    sendAllDisabled(res, sendText, logError, aggregate, format);
    return;
  }
  // 非 HttpError 属实现异常，交给统一错误中间件；不返回快照、不吞错。
  if (!(err instanceof HttpError)) throw err;
  const status = Number(err.status) || 0;
  logError(`[aggregate] 「${aggregate.name}」格式 ${format.id} 生成失败: 状态 ${status}`);
  if (cache.matched) {
    markAggregateContentCacheFailure({
      aggregateId: cache.aggregateId,
      formatId: format.id,
      signature: cache.signature,
      failedAt: new Date().toISOString(),
      error: err,
    });
    sendStaleContent(req, res, format, cache.row, Date.now(), setAccessContext);
    return;
  }
  // 无快照/签名失配：维持现有公开语义（引擎未启动 503，其余生成失败 502）。
  if (status === 503) {
    sendText(res, 503, 'All Subscriptions Disabled');
    return;
  }
  sendText(res, 502, 'Format Unavailable');
}

/*
 * 快照兜底顺序（01 §4.4）：鉴权/格式校验已在路由完成；这里先做本地成员预检
 * （全停用 503 永不被冷却/快照覆盖，无成员且无 collection 维持 502），再读快照、
 * 冷却短路，最后实时生成。生成阶段失败仅在签名匹配时回退。
 */
function createAggregateContentSender(deps) {
  const { sendText, logError, setAccessContext } = deps;
  async function sendAggregateContent(req, res, aggregate, format, query) {
    const options = {
      includeUnsupportedProxy: queryFlag(query, 'includeUnsupportedProxy'),
      prettyYaml: queryFlag(query, 'prettyYaml'),
      noFlow: queryFlag(query, 'noFlow'),
    };
    const cache = inspectAggregateContentCache(aggregate, format, options, Date.now());
    if (memberPrecheckHandled(cache, aggregate, format, res, sendText, logError)) return;
    if (cache.cooldownActive) {
      sendStaleContent(req, res, format, cache.row, Date.now(), setAccessContext);
      return;
    }
    try {
      const result = await fetchAggregateFormat(aggregate, format, options);
      sendFreshContent(req, res, format, cache, result);
    } catch (err) {
      handleGenerationFailure({
        err,
        req,
        res,
        aggregate,
        format,
        cache,
        deps: { sendText, logError, setAccessContext },
      });
    }
  }

  return sendAggregateContent;
}

function createPublicProfileHandlers({ sendText, trackAccess, setAccessContext, publicBaseFor }) {
  async function handlePublicProfile(req, res, slug, query) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'subscription',
      targetType: 'aggregate',
      slug,
      variant: 'profile',
    });
    const aggregate = findAggregateBySlugAndKind(slug, 'profile');
    // 整包天然含订阅 token：没有访问密钥、停用或密钥错误一律 404，不提供匿名模式。
    if (
      !aggregate ||
      !aggregate.enabled ||
      isAggregateExpired(aggregate.expiresAt) ||
      !aggregate.accessToken ||
      !safeEqual(aggregate.accessToken, String(publicToken(req, query)))
    ) {
      sendText(res, 404, 'Not Found');
      return;
    }
    setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: 'profile',
    });
    try {
      ensureProfileSubscriptionLinks(aggregate.config);
      const result = buildProfileContent(aggregate, {
        baseUrl: publicBaseFor(req),
        maskTokens: false,
        createLinks: true,
      });
      sendPublicContent(req, res, result.content, 'text/yaml; charset=utf-8');
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        sendText(res, 409, 'No Usable Members');
        return;
      }
      throw err;
    }
  }

  return { handlePublicProfile };
}

function createPublicSubFormatHandlers({
  sendText,
  trackAccess,
  setAccessContext,
  sendAggregateContent,
}) {
  async function handlePublicAggregateFormat(req, res, slug, query) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'subscription',
      targetType: 'aggregate',
      slug,
      variant: String(query.get('target') || 'mihomo').slice(0, 80),
    });
    const aggregate = getPublicAggregate(req, slug, query, 'substore');
    if (!aggregate) {
      sendText(res, 404, 'Not Found');
      return;
    }

    const format = resolveAggregateFormat(query.get('target'));
    if (!format) {
      setAccessContext(res, {
        targetType: 'aggregate',
        targetId: aggregate.id,
        targetName: aggregate.name,
        slug: aggregate.slug,
      });
      sendText(res, 400, 'Unsupported Format');
      return;
    }

    setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: format.id,
    });
    await sendAggregateContent(req, res, aggregate, format, query);
  }

  return { handlePublicAggregateFormat };
}
