import { findAggregateBySlugAndKind } from '../../aggregates.js';
import {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  normalizeRuleType,
} from '../../legado-rules.js';
import {
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_SING_BOX,
  normalizeStrategy,
} from '../rule-formats/service.js';
import { getPublicAggregate } from './public-access.js';
import { createPublicBookSourceHandlers } from './public-booksource.js';
import { createPublicContentHandlers } from './public-content.js';
import { createPublicFamilyHandlers } from './public-family.js';
import { createPublicFileHandlers } from './public-file.js';
import { createPublicProviderHandlers } from './public-providers.js';
import { createPublicRulesHandlers } from './public-rules.js';
import { createPublicTvboxHandlers } from './public-tvbox.js';

/*
 * 公开订阅端点装配（13 条路径 / 8 家族）。
 *
 * 资源不再直接发布：rules/tvbox/booksource/opml/raw 只查聚合表，聚合未命中
 * 直接 404（sendText no-store），不回落资源、不返回 301/302/401/403/ETag。
 * 匹配顺序保持 sub .yaml 守卫 → status → profile → sub → rules proxy 格式 →
 * rules proxy .list → replacerule → tocrule → tvbox 子源 → tvbox → booksource →
 * opml → raw；profile 规则 provider 与 TVBox 子源是新增的聚合内路径。
 */
export function createSubscriptionsPublicRoutes(deps) {
  const handlers = {
    ...createPublicContentHandlers(deps),
    ...createPublicRulesHandlers(deps),
    ...createPublicTvboxHandlers(deps),
    ...createPublicBookSourceHandlers(deps),
    ...createPublicFamilyHandlers(deps),
    ...createPublicFileHandlers(deps),
    ...createPublicProviderHandlers(deps),
  };
  const ctx = { ...deps, ...handlers };
  return {
    handlePublic: (req, res, pathname, query) => handlePublic(ctx, req, res, pathname, query),
  };
}

async function handlePublic(ctx, req, res, pathname, query) {
  if (await handleProfileAndSubRoutes(ctx, req, res, pathname, query)) return true;
  if (await handleRulesRoutes(ctx, req, res, pathname, query)) return true;
  if (await handleSourceRoutes(ctx, req, res, pathname, query)) return true;
  return handleFileRoutes(ctx, req, res, pathname, query);
}

async function handleProfileAndSubRoutes(ctx, req, res, pathname, query) {
  let match;
  // 旧订阅地址 /sub/<slug>.yaml（含 .yml、任意大小写）已停用：无条件 404，
  // 不查库、不解析 target、不 setAccessContext，避免存在性泄露与 400/503 差异。
  // 不能依赖通用 /sub/<slug> 正则（字符集含点）在查库时“碰巧”404。
  if (/^\/sub\/[^/]*\.ya?ml$/i.test(pathname)) {
    ctx.sendText(res, 404, 'Not Found');
    return true;
  }
  if ((match = pathname.match(/^\/status\/([A-Za-z0-9._-]+)$/))) {
    await ctx.handlePublicFamilyStatus(req, res, match[1], query);
    return true;
  }
  if ((match = pathname.match(/^\/profile\/([A-Za-z0-9._-]+)\/rule\/([A-Za-z0-9_-]+)\.list$/))) {
    ctx.trackAccess(req, res);
    ctx.setAccessContext(res, {
      kind: 'rules',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'rule-provider',
    });
    await ctx.handleProfileRuleProvider(req, res, match[1], match[2], query);
    return true;
  }
  if ((match = pathname.match(/^\/profile\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await ctx.handlePublicProfile(req, res, match[1], query);
    return true;
  }
  if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)$/))) {
    await ctx.handlePublicAggregateFormat(req, res, match[1], query);
    return true;
  }
  return false;
}

async function handleRulesRoutes(ctx, req, res, pathname, query) {
  let match;
  if (
    (match = pathname.match(/^\/rules\/proxy\/([A-Za-z0-9._-]+)\.(sing-box\.json|adguard\.txt)$/))
  ) {
    const format = match[2] === 'sing-box.json' ? RULE_FORMAT_SING_BOX : RULE_FORMAT_ADGUARD;
    return handleRulesProxyFormatRoute(ctx, req, res, match[1], format, query);
  }
  if ((match = pathname.match(/^\/rules\/proxy\/([A-Za-z0-9._-]+)\.list$/))) {
    return handleRulesListRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/rules\/replacerule\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleLegadoRuleRoute(ctx, req, res, match[1], query, {
      kind: 'replacerule',
      ruleType: LEGADO_RULE_TYPE_REPLACE,
    });
  }
  if ((match = pathname.match(/^\/rules\/tocrule\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleLegadoRuleRoute(ctx, req, res, match[1], query, {
      kind: 'tocrule',
      ruleType: LEGADO_RULE_TYPE_TOC,
    });
  }
  return false;
}

async function handleSourceRoutes(ctx, req, res, pathname, query) {
  let match;
  if ((match = pathname.match(/^\/tvbox\/([A-Za-z0-9._-]+)\/source\/([A-Za-z0-9_-]+)\.json$/))) {
    ctx.trackAccess(req, res);
    ctx.setAccessContext(res, {
      kind: 'tvbox',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'tvbox-source',
    });
    await ctx.handleTvboxAggregateSource(req, res, match[1], match[2], query);
    return true;
  }
  if ((match = pathname.match(/^\/tvbox\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleTvboxRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/booksource\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleBookSourceRoute(ctx, req, res, match[1], query);
  }
  return false;
}

async function handleFileRoutes(ctx, req, res, pathname, query) {
  const opmlMatch = pathname.match(/^\/opml\/([A-Za-z0-9._-]+)\.xml$/);
  const rawMatch = opmlMatch ? null : pathname.match(/^\/raw\/([A-Za-z0-9._-]+)\.txt$/);
  const match = opmlMatch || rawMatch;
  if (!match) return false;
  const format = opmlMatch ? 'opml' : 'raw';
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'file',
    targetType: 'aggregate',
    slug: match[1],
    variant: format,
  });
  const served = await ctx.serveFileAggregate(req, res, match[1], format, query);
  if (!served) ctx.sendText(res, 404, 'Not Found');
  return true;
}

function notFound(ctx, res) {
  ctx.sendText(res, 404, 'Not Found');
  return true;
}

async function handleRulesProxyFormatRoute(ctx, req, res, slug, format, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'rules',
    targetType: 'aggregate',
    slug,
    variant: format,
  });
  const strategy = normalizeStrategy(query.get('strategy'));
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  if (!aggregate || normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY) {
    return notFound(ctx, res);
  }
  ctx.setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(req, slug, query, 'rules');
  if (!allowed) return notFound(ctx, res);
  ctx.sendRuleFormatContent(req, res, { aggregate: allowed, format, strategy });
  return true;
}

async function handleRulesListRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'rules',
    targetType: 'aggregate',
    slug,
    variant: 'list',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  if (!aggregate || normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY) {
    return notFound(ctx, res);
  }
  ctx.setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(req, slug, query, 'rules');
  if (!allowed) return notFound(ctx, res);
  await ctx.sendRulesAggregateContent(req, res, allowed);
  return true;
}

async function handleLegadoRuleRoute(ctx, req, res, slug, query, { kind, ruleType }) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind,
    targetType: 'aggregate',
    slug,
    variant: 'json',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  if (!aggregate || normalizeRuleType(aggregate.config?.ruleType) !== ruleType) {
    return notFound(ctx, res);
  }
  ctx.setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(req, slug, query, 'rules');
  if (!allowed) return notFound(ctx, res);
  await ctx.sendRulesAggregateContent(req, res, allowed);
  return true;
}

async function handleTvboxRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'tvbox',
    targetType: 'aggregate',
    slug,
    variant:
      String(query.get('format') || '').toLowerCase() === 'single' ? 'tvbox-single' : 'tvbox-multi',
  });
  if (await ctx.serveTvboxAggregate(req, res, slug, query)) return true;
  return notFound(ctx, res);
}

async function handleBookSourceRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'booksource',
    targetType: 'aggregate',
    slug,
    variant: 'json',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'book_source');
  if (!aggregate) return notFound(ctx, res);
  ctx.setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(req, slug, query, 'book_source');
  if (!allowed) return notFound(ctx, res);
  await ctx.sendBookSourceAggregateContent(req, res, allowed);
  return true;
}
