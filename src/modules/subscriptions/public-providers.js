/*
 * 聚合内 provider / 子地址公开响应（AC-03）。
 *
 * - profile：`/profile/<slug>/rule/<key>.list`，使用 profile 自身 token，
 *   只服务 profile config.rules 中已声明的规则资源/规则聚合。
 * - TVBox：`/tvbox/<slug>/source/<key>.json`，使用 TVBox 聚合自身 token，
 *   只服务 config.customResourceIds 中已声明且启用的单配置资源。
 * 未知 key、聚合停用、错 token、成员停用/删除一律 404（no-store），
 * 成功响应与其它公开聚合共用 ETag/304/HEAD/CORS。
 */
import {
  buildRulesAggregateContent,
  findAggregateById,
  findAggregateBySlugAndKind,
} from '../../aggregates.js';
import { findResourceById } from '../../db.js';
import { renderPublicContent } from '../../resources.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado-rules.js';
import { sendPublicContent } from '../../http/public-content.js';
import { aggregateProviderKey } from '../../shared/aggregate-provider-key.js';
import { getPublicAggregate } from './public-access.js';

function isProxyRulesResource(resource) {
  return (
    resource &&
    resource.kind === 'rules' &&
    normalizeRuleType(resource.ruleType) === RULE_TYPE_PROXY &&
    resource.enabled
  );
}

function isProxyRulesAggregate(aggregate) {
  return (
    aggregate &&
    aggregate.kind === 'rules' &&
    normalizeRuleType(aggregate.config?.ruleType) === RULE_TYPE_PROXY &&
    aggregate.enabled
  );
}

function ruleProviderContent(entry) {
  if (entry?.type === 'aggregate') {
    const aggregate = findAggregateById(Number(entry.id));
    if (!isProxyRulesAggregate(aggregate)) return null;
    const built = buildRulesAggregateContent(aggregate);
    return {
      body: built.content,
      contentType: built.contentType,
      updatedAt: aggregate.updatedAt,
      name: aggregate.name,
    };
  }
  const resource = findResourceById(Number(entry?.id));
  if (!isProxyRulesResource(resource)) return null;
  const rendered = renderPublicContent(resource);
  return {
    body: rendered.body,
    contentType: rendered.contentType,
    updatedAt: resource.updatedAt,
    name: resource.name,
  };
}

function findProfileEntry(aggregate, key) {
  const entries = Array.isArray(aggregate.config?.rules) ? aggregate.config.rules : [];
  return entries.find(
    (entry) =>
      entry &&
      (entry.type === 'resource' || entry.type === 'aggregate') &&
      aggregateProviderKey(aggregate.id, entry.type, entry.id) === key,
  );
}

function createProfileProviderHandler({ sendText, logError, setAccessContext }) {
  return async function handleProfileRuleProvider(req, res, slug, key, query) {
    const aggregate = findAggregateBySlugAndKind(slug, 'profile');
    if (!aggregate || !aggregate.enabled || !aggregate.accessToken) {
      sendText(res, 404, 'Not Found');
      return;
    }
    // 先鉴权再解析 key：未知 key 与未声明 key 的响应一致，不提供枚举差异。
    const allowed = getPublicAggregate(req, slug, query, 'profile');
    if (!allowed) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const content = ruleProviderContent(findProfileEntry(aggregate, key));
    if (!content) {
      sendText(res, 404, 'Not Found');
      return;
    }
    setAccessContext(res, {
      kind: 'rules',
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: 'rule-provider',
    });
    try {
      sendPublicContent(req, res, content.body, content.contentType, {
        'X-SubDeck-Mode': 'profile-rule-provider',
        'Last-Modified': new Date(content.updatedAt || aggregate.updatedAt).toUTCString(),
      });
    } catch (err) {
      logError('[profile-rule-provider] 生成失败:', err.message);
      sendText(res, 502, 'Rule Provider Unavailable');
    }
  };
}

function findTvboxResourceId(aggregate, key) {
  const ids = Array.isArray(aggregate.config?.customResourceIds)
    ? aggregate.config.customResourceIds
    : [];
  return ids.find((id) => aggregateProviderKey(aggregate.id, 'resource', id) === key);
}

function createTvboxSourceHandler({ sendText, logError, setAccessContext }) {
  return async function handleTvboxAggregateSource(req, res, slug, key, query) {
    const aggregate = findAggregateBySlugAndKind(slug, 'tvbox');
    if (!aggregate || !aggregate.enabled) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const allowed = getPublicAggregate(req, slug, query, 'tvbox');
    if (!allowed) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const resourceId = findTvboxResourceId(aggregate, key);
    if (!resourceId) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const resource = findResourceById(Number(resourceId));
    if (!resource || resource.kind !== 'tvbox_json' || !resource.enabled) {
      sendText(res, 404, 'Not Found');
      return;
    }
    setAccessContext(res, {
      kind: 'tvbox',
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: 'tvbox-source',
    });
    try {
      const rendered = renderPublicContent(resource);
      sendPublicContent(req, res, rendered.body, rendered.contentType, {
        'X-SubDeck-Mode': 'tvbox-aggregate-source',
        'Last-Modified': new Date(resource.updatedAt).toUTCString(),
      });
    } catch (err) {
      logError('[tvbox-aggregate-source] 生成失败:', err.message);
      sendText(res, 502, 'TVBox Source Unavailable');
    }
  };
}

export function createPublicProviderHandlers(deps) {
  return {
    handleProfileRuleProvider: createProfileProviderHandler(deps),
    handleTvboxAggregateSource: createTvboxSourceHandler(deps),
  };
}
