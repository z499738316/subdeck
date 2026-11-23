import { findResourceBySlug } from '../../db.js';
import { renderPublicContent } from '../../resources.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado-rules.js';
import { convertRuleSources } from '../rule-formats/service.js';
import { safeEqual } from '../../infra/crypto.js';
import { sendPublicContent } from '../../http/public-content.js';
import { publicToken } from './public-access.js';

/*
 * 资源兜底公开输出（rules/TVBox/书源/OPML/raw）。
 *
 * 聚合优先/回落由 public-routes.js 判定；本文件只处理“命中资源”后的
 * 类型校验、token 校验、内容渲染与 ETag/HEAD 语义。所有 header 与基线一致，
 * 不新增 X-SubDeck-*：非规则格式的资源响应迁移前没有 Mode 头。
 */
export function createPublicResourceHandlers({ sendText, setAccessContext }) {
  function serveResourceContent(req, res, options) {
    const { slug } = options;
    const resource = findResourceBySlug(slug);
    if (resource) {
      setAccessContext(res, {
        targetId: resource.id,
        targetName: resource.name,
        slug: resource.slug,
        variant: resourceVariant(resource, options.ruleFormatRoute),
      });
    }
    if (!resource || !resource.enabled) return notFound(sendText, res);
    if (!allowedResourceKind(resource, options)) return notFound(sendText, res);
    if (resource.accessToken) {
      const provided = publicToken(req, options.query);
      if (!safeEqual(resource.accessToken, String(provided))) return notFound(sendText, res);
    }

    const rendered = renderResource(resource, options);
    sendResourceContent(req, res, resource, rendered);
    return true;
  }

  return { serveResourceContent };
}

function notFound(sendText, res) {
  sendText(res, 404, 'Not Found');
  return true;
}

function resourceVariant(resource, ruleFormatRoute) {
  return (
    ruleFormatRoute ||
    (resource.kind === 'rules'
      ? normalizeRuleType(resource.ruleType) === RULE_TYPE_PROXY
        ? 'list'
        : 'json'
      : resource.kind === 'opml'
        ? 'xml'
        : resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source'
          ? 'source'
          : resource.format || 'text')
  );
}

function allowedResourceKind(resource, { expectedKind, expectedRuleType, tvboxRoute }) {
  if (tvboxRoute) return resource.kind === 'tvbox_json';
  return (
    resource.kind === expectedKind &&
    (!expectedRuleType ||
      (resource.kind === 'rules' && normalizeRuleType(resource.ruleType) === expectedRuleType))
  );
}

function renderResource(resource, { ruleFormatRoute, ruleFormatStrategy }) {
  if (!ruleFormatRoute) {
    const { body, contentType } = renderPublicContent(resource);
    return { body, contentType, formatHeaders: {} };
  }
  const result = convertRuleSources([{ content: resource.content, behavior: resource.behavior }], {
    format: ruleFormatRoute,
    strategy: ruleFormatStrategy,
  });
  return {
    body: result.body,
    contentType: result.contentType,
    formatHeaders: {
      'X-SubDeck-Mode': 'resource',
      'X-SubDeck-Format': ruleFormatRoute,
      'X-SubDeck-Converted': String(result.stats.converted),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    },
  };
}

function sendResourceContent(req, res, resource, { body, contentType, formatHeaders }) {
  // 与其它公开内容共用 ETag/304/HEAD/CORS 实现；资源直出额外保留 Last-Modified。
  sendPublicContent(req, res, body, contentType, {
    'Last-Modified': new Date(resource.updatedAt).toUTCString(),
    ...formatHeaders,
  });
}
