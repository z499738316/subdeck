import { isTvboxMultiRepo, parseTvboxJson } from '../../tvbox/core/index.js';
import { resolveToolData } from '../data.js';
import { normalizeResourceInput } from '../resource-normalize.js';
import {
  liveIdentity,
  normalizeApiIdentity,
  normalizeLive,
  normalizeSite,
  resolveTargetResource,
  safeUrlForModel,
  siteIdentity,
  sourceSyncWarnings,
  tvboxStats,
} from './shared.js';

function loadMergeBaseConfig(args, ctx, target) {
  let config;
  try {
    // 当前资源以编辑器内容为准，保留用户尚未保存的改动。
    const baseContent =
      ctx?.currentResource?.id === target.id && typeof ctx.currentContent === 'string'
        ? ctx.currentContent
        : target.content;
    config = parseTvboxJson(baseContent, 'TVBox 配置');
  } catch (err) {
    return { error: `目标配置无法解析：${err.message}` };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { error: '目标配置不是 JSON 对象' };
  }
  if (Array.isArray(config.urls) && config.urls.length) {
    return {
      error: '目标是多仓索引（urls），不能直接合并站点；请先选择单仓 TVBox 源',
    };
  }
  if (config.sites !== undefined && !Array.isArray(config.sites)) {
    return { error: '目标配置的 sites 不是数组' };
  }
  if (config.lives !== undefined && !Array.isArray(config.lives)) {
    return { error: '目标配置的 lives 不是数组' };
  }
  if (!Array.isArray(config.sites)) config.sites = [];
  if (!Array.isArray(config.lives)) config.lives = [];
  return { config };
}

function mergeSites(config, rawSites) {
  const errors = [];
  const usedKeys = new Set(
    config.sites
      .map((site) =>
        String(site?.key ?? '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  const existingSiteIds = new Set(config.sites.map(siteIdentity));
  const addedSites = [];
  const skippedSites = [];
  for (const raw of rawSites) {
    const result = normalizeSite(raw, usedKeys);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    const identity = siteIdentity(result.site);
    if (existingSiteIds.has(identity)) {
      skippedSites.push({
        name: result.site.name,
        api: result.site.api,
        reason: '已存在相同 api/key/name',
      });
      continue;
    }
    existingSiteIds.add(identity);
    config.sites.push(result.site);
    addedSites.push({ key: result.site.key, name: result.site.name, api: result.site.api });
  }
  return { errors, addedSites, skippedSites };
}

function mergeLives(config, rawLives) {
  const errors = [];
  const existingLiveIds = new Set(config.lives.map(liveIdentity));
  const addedLives = [];
  const skippedLives = [];
  for (const raw of rawLives) {
    const result = normalizeLive(raw);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    const identity = liveIdentity(result.live);
    if (existingLiveIds.has(identity)) {
      skippedLives.push({ name: result.live.name, reason: '已存在相同 url/name' });
      continue;
    }
    existingLiveIds.add(identity);
    config.lives.push(result.live);
    addedLives.push({ name: result.live.name, url: result.live.url });
  }
  return { errors, addedLives, skippedLives };
}

function buildMergeAction(args, ctx, target, merged) {
  const { value, warnings, addedSites, addedLives, skippedSites, skippedLives } = merged;
  return {
    id: `action-${ctx.actions.length + 1}`,
    type: 'update',
    summary: String(args.summary ?? `向「${target.name}」合并 ${addedSites.length} 个站点`).slice(
      0,
      300,
    ),
    resourceId: target.id,
    name: value.name,
    slug: value.slug,
    kind: target.kind,
    revision: target.revision,
    content: value.content,
    stats: tvboxStats(value.content),
    merge: {
      addedSites,
      addedLives,
      skippedSites: skippedSites.slice(0, 30),
      skippedLives: skippedLives.slice(0, 30),
    },
    warnings: warnings.slice(0, 30),
  };
}

function parseMergeRequest(args) {
  const rawSites = Array.isArray(args.sites) ? args.sites : [];
  const rawLives = Array.isArray(args.lives) ? args.lives : [];
  if (!rawSites.length && !rawLives.length) {
    return { error: 'sites 和 lives 至少提供一个' };
  }
  if (rawSites.length > 100) {
    return { error: '一次最多合并 100 个站点，请分批处理' };
  }
  if (rawLives.length > 50) {
    return { error: '一次最多合并 50 个直播源，请分批处理' };
  }
  return { rawSites, rawLives };
}

function buildMergeResponse(action, target, merged, errors) {
  const { addedSites, addedLives, skippedSites, skippedLives } = merged;
  return {
    ok: true,
    actionId: action.id,
    message: '已生成合并提案，等待用户确认；不要声称已经保存。',
    target: {
      id: target.id,
      name: target.name,
      revision: target.revision,
      stats: action.stats,
    },
    added: { sites: addedSites.length, lives: addedLives.length },
    skipped: { sites: skippedSites.length, lives: skippedLives.length },
    addedSites,
    addedLives,
    skippedSites,
    skippedLives,
    errors,
    warnings: action.warnings,
  };
}

export function toolProposeMergeTvboxSites(args, ctx) {
  const data = resolveToolData(ctx);
  const target = resolveTargetResource(args, ctx, data);
  if (!target)
    return { ok: false, error: '找不到目标 TVBox 源，请先调用 list_tvbox_resources 确认 id' };
  if (target.kind !== 'tvbox_json') {
    return { ok: false, error: `资源「${target.name}」不是 TVBox 源（${target.kind}）` };
  }

  const request = parseMergeRequest(args);
  if (request.error) return { ok: false, error: request.error };
  const { rawSites, rawLives } = request;

  const loaded = loadMergeBaseConfig(args, ctx, target);
  if (loaded.error) return { ok: false, error: loaded.error };
  const { config } = loaded;

  const sites = mergeSites(config, rawSites);
  const lives = mergeLives(config, rawLives);
  const errors = [...sites.errors, ...lives.errors];
  const merged = {
    addedSites: sites.addedSites,
    addedLives: lives.addedLives,
    skippedSites: sites.skippedSites,
    skippedLives: lives.skippedLives,
  };
  if (!merged.addedSites.length && !merged.addedLives.length) {
    return {
      ok: false,
      error: errors[0] || '所有站点和直播源都已存在，没有可新增的内容',
      errors,
      ...merged,
    };
  }

  const content = `${JSON.stringify(config, null, 2)}\n`;
  const {
    errors: normalizeErrors,
    warnings,
    value,
  } = normalizeResourceInput({ content }, target, data);
  if (normalizeErrors.length) {
    return { ok: false, errors: normalizeErrors, warnings, error: normalizeErrors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));

  const action = buildMergeAction(args, ctx, target, { ...merged, value, warnings });
  ctx.actions.push(action);
  return buildMergeResponse(action, target, merged, errors);
}

function collectRemoveInputs(args) {
  const siteKeys = new Set(
    (Array.isArray(args.site_keys) ? args.site_keys : []).map((key) => String(key)),
  );
  const siteApis = new Set(
    (Array.isArray(args.site_apis) ? args.site_apis : []).map((api) => normalizeApiIdentity(api)),
  );
  const siteNames = new Set(
    (Array.isArray(args.site_names) ? args.site_names : []).map((name) => String(name).trim()),
  );
  return { siteKeys, siteApis, siteNames };
}

function matchSitesForRemoval(sites, { siteKeys, siteApis, siteNames }) {
  const removed = [];
  const remaining = [];
  for (const site of sites) {
    const key = String(site?.key || '');
    const api = normalizeApiIdentity(site?.api);
    const name = String(site?.name || '').trim();
    const matched =
      (key && siteKeys.has(key)) || (api && siteApis.has(api)) || (name && siteNames.has(name));
    if (matched) {
      removed.push({ key, name, api: safeUrlForModel(site?.api) });
    } else {
      remaining.push(site);
    }
  }
  return { removed, remaining };
}

function buildRemoveAction(args, ctx, target, { value, warnings, removed, sites, remaining }) {
  return {
    id: `action-${ctx.actions.length + 1}`,
    type: 'update',
    summary: String(
      args.summary ??
        `删除 ${removed.length} 个站点（原 ${sites.length} 个，剩余 ${remaining.length} 个）`,
    ).slice(0, 300),
    resourceId: target.id,
    name: value.name,
    slug: value.slug,
    kind: target.kind,
    revision: target.revision,
    content: value.content,
    stats: tvboxStats(value.content),
    warnings: warnings.slice(0, 30),
  };
}

function loadRemoveConfig(args, ctx, data) {
  const target = resolveTargetResource(args, ctx, data);
  if (!target) {
    return { error: '找不到目标 TVBox 源，请先调用 list_resources 确认 id' };
  }
  if (target.kind !== 'tvbox_json') {
    return { error: `资源「${target.name}」不是 TVBox 源（${target.kind}）` };
  }
  const fromEditor =
    ctx?.currentResource?.id === target.id && typeof ctx.currentContent === 'string';
  const content = fromEditor ? ctx.currentContent : String(target.content || '');
  let config;
  try {
    config = parseTvboxJson(content, 'TVBox 配置');
  } catch (err) {
    return { error: err.message };
  }
  if (isTvboxMultiRepo(config)) {
    return { error: '这是多仓索引，不能按站点删除；请对具体的子源 TVBox 资源配置操作' };
  }
  return { target, config };
}

function buildRemoveResponse(action, target, removed, remaining) {
  return {
    ok: true,
    actionId: action.id,
    message: '已生成删除提案，等待用户确认；不要声称已经保存。',
    target: {
      id: target.id,
      name: target.name,
      revision: target.revision,
    },
    removed: removed.slice(0, 50),
    removedCount: removed.length,
    remainingSites: remaining.length,
    warnings: action.warnings,
  };
}

export function toolProposeRemoveTvboxSites(args, ctx) {
  const data = resolveToolData(ctx);
  const loaded = loadRemoveConfig(args, ctx, data);
  if (loaded.error) return { ok: false, error: loaded.error };
  const { target, config } = loaded;
  const inputs = collectRemoveInputs(args);
  const { siteKeys, siteApis, siteNames } = inputs;
  if (!siteKeys.size && !siteApis.size && !siteNames.size) {
    return { ok: false, error: '请提供 site_keys、site_apis 或 site_names' };
  }

  const sites = Array.isArray(config.sites) ? config.sites : [];
  const { removed, remaining } = matchSitesForRemoval(sites, inputs);
  if (!removed.length) {
    return {
      ok: false,
      error: '没有匹配到任何站点；请先用 inspect_tvbox_resource 确认站点 key 或 api',
    };
  }
  if (!remaining.length) {
    return {
      ok: false,
      error: '不能删除全部站点；如果用户想放弃整个源，应改为删除资源',
    };
  }

  config.sites = remaining;
  const nextContent = `${JSON.stringify(config, null, 2)}\n`;
  const { errors, warnings, value } = normalizeResourceInput(
    { content: nextContent },
    target,
    data,
  );
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));
  if (!siteKeys.size && !siteApis.size) {
    warnings.push('本次只按站点名称匹配；若存在重名站点，可能同时删除多个，请核对提案内容');
  }

  const action = buildRemoveAction(args, ctx, target, {
    value,
    warnings,
    removed,
    sites,
    remaining,
  });
  ctx.actions.push(action);
  return buildRemoveResponse(action, target, removed, remaining);
}
