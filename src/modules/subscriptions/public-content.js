import { buildProfileContent, ensureProfileSubscriptionLinks } from '../../profile.js';
import {
  fetchAggregateFormat,
  findAggregateBySlugAndKind,
  resolveAggregateFormat,
} from '../../aggregates.js';
import { safeEqual } from '../../infra/crypto.js';
import { HttpError } from '../../errors.js';
import { sendPublicContent } from '../../http/public-content.js';
import { queryFlag } from '../../shared/query-flag.js';
import { getPublicAggregate, publicToken } from './public-access.js';

/*
 * `/profile/<slug>.yaml`、`/sub/<slug>.yaml`、`/sub/<slug>` 公开响应。
 *
 * 领域渲染（profile 整包、聚合格式转换）保持根级 src/profile.js /
 * src/aggregates.js 的单一实现；这里只负责鉴权、响应头与错误映射。
 * 工厂按 profile / sub .yaml / sub 格式拆分，避免单个工厂函数超出门禁上限。
 */
export function createPublicContentHandlers(deps) {
  const sendAggregateContent = createAggregateContentSender(deps);
  return {
    ...createPublicProfileHandlers(deps),
    ...createPublicSubYamlHandlers({ ...deps, sendAggregateContent }),
    ...createPublicSubFormatHandlers({ ...deps, sendAggregateContent }),
  };
}

function createAggregateContentSender({ sendText, logError }) {
  async function sendAggregateContent(req, res, aggregate, format, query) {
    try {
      const result = await fetchAggregateFormat(aggregate, format, {
        includeUnsupportedProxy: queryFlag(query, 'includeUnsupportedProxy'),
        prettyYaml: queryFlag(query, 'prettyYaml'),
        noFlow: queryFlag(query, 'noFlow'),
      });
      const headers = {
        'X-SubDeck-Format': format.id,
        'X-SubDeck-Mode': result.passthrough ? 'passthrough' : 'aggregate',
      };
      sendPublicContent(req, res, result.content, format.contentType, headers);
    } catch (err) {
      logError(`[aggregate] 「${aggregate.name}」格式 ${format.id} 生成失败:`, err.message);
      if (err.status === 503) {
        sendText(res, 503, 'All Subscriptions Disabled');
        return;
      }
      sendText(res, 502, 'Format Unavailable');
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

function createPublicSubYamlHandlers({
  sendText,
  trackAccess,
  setAccessContext,
  sendAggregateContent,
}) {
  async function handlePublicAggregate(req, res, slug, query) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'subscription',
      targetType: 'aggregate',
      slug,
      variant: 'mihomo',
    });
    const aggregate = getPublicAggregate(req, slug, query, 'substore');
    if (!aggregate) {
      sendText(res, 404, 'Not Found');
      return;
    }
    setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: 'mihomo',
    });

    const format = resolveAggregateFormat('mihomo');
    await sendAggregateContent(req, res, aggregate, format, query);
  }

  return { handlePublicAggregate };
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
