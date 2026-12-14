/*
 * buildTvboxConfig 的分支加载（S4-7 从 TVBox 域拆出）：本机源、内联 custom、
 * 远程 sources 与多仓子源。外部请求只经 ctx.deps.fetchRemoteText（src/modules/tvbox/core/fetch.js
 * 的唯一拉取实现，含 SSRF 逐跳校验、超时、重定向与大小上限）；认领（claimRemoteUrl）在
 * 发起请求前同步完成，两者之间没有 await。
 */
import { HttpError } from '../../../infra/errors.js';
import { applyTvboxTemplates } from '../../tvbox/service.js';
import { claimRemoteUrl, pushCriticalError, sourceErrorMessage } from './context.js';
import type { BranchResult, BuildContext, LoadedConfig, SourceError } from './context.js';
import type { MultiRepoChild } from '../normalize/multi-repo.js';
import type { TvboxSpecSource } from '../normalize/spec.js';

/** 本机 TVBox 资源视图（resolveResource 注入；base 直接读取这些字段）。 */
export type ResourceInput = {
  id?: unknown;
  name?: unknown;
  kind?: unknown;
  enabled?: unknown;
  slug?: unknown;
  content?: string | null;
  sourceUrl?: string | null;
  tvbox?: { epgTemplate?: unknown; logoTemplate?: unknown } | null;
};

export type ResolveResourceFn = (id: unknown) => ResourceInput | null | undefined;

/** 将一个配置作为 TVBox 单资源加入合并结果。 */
function loadSingleConfig(ctx: BuildContext, loaded: LoadedConfig): BranchResult {
  const { isTvboxMultiRepo, validateTvboxConfig, resolveRelativeTvboxUrls } = ctx.deps;
  const { TVBOX_MAX_EXPANDED_SOURCES } = ctx.deps;
  if (isTvboxMultiRepo(loaded.config)) {
    const label = loaded.multiRepo ? `多仓单资源「${loaded.name}」` : `源「${loaded.name}」`;
    throw new HttpError(
      502,
      `${label}返回了 urls 多仓；多仓 urls 中的 url 必须是 TVBox 单资源地址`,
    );
  }

  validateTvboxConfig(loaded.config, `源「${loaded.name}」`);
  if (loaded.baseUrl) resolveRelativeTvboxUrls(loaded.config, loaded.baseUrl);
  if (loaded.kind === 'remote') {
    if (ctx.budget.remaining <= 0) {
      throw new HttpError(502, `多仓展开后的 TVBox 单资源超过 ${TVBOX_MAX_EXPANDED_SOURCES} 个`);
    }
    ctx.budget.remaining -= 1;
  }
  return {
    configs: [
      {
        name: loaded.name,
        kind: loaded.kind,
        url: loaded.url,
        resourceId: loaded.resourceId,
        slug: loaded.slug,
        decodedKind: loaded.decodedKind || '',
        bytes: loaded.bytes,
        config: loaded.config,
        multiRepo: Boolean(loaded.multiRepo),
        parentName: loaded.parentName || '',
      },
    ],
    errors: [],
  };
}

async function loadMultiRepoChild(
  ctx: BuildContext,
  loaded: LoadedConfig,
  child: MultiRepoChild,
): Promise<BranchResult> {
  const { fetchRemoteText, decodeTvboxPayload, parseTvboxJson } = ctx.deps;
  if (!claimRemoteUrl(ctx, child.url, `TVBox 单资源「${child.name}」`)) {
    return { configs: [], errors: [] };
  }
  try {
    const payload = await fetchRemoteText(child.url, { headers: child.headers });
    const decoded = decodeTvboxPayload(payload.text);
    const childConfig = parseTvboxJson(decoded.text, `TVBox 单资源「${child.name}」`);
    return loadSingleConfig(ctx, {
      name: child.name,
      kind: 'remote',
      url: child.url,
      headers: child.headers,
      config: childConfig,
      baseUrl: payload.finalUrl || child.url,
      bytes: payload.bytes,
      decodedKind: decoded.kind,
      multiRepo: true,
      parentName: loaded.name,
    });
  } catch (err) {
    return {
      configs: [],
      errors: [{ name: child.name, message: sourceErrorMessage(err) }],
    };
  }
}

/**
 * 返回一个分支内的配置和错误。多仓索引本身不进入输出，只展开一层：
 * urls[].url 是 TVBox 单资源地址，urls[].name 是该单资源的名称。
 * 单个子源失败不会中断其他子源，最终由 buildTvboxConfig 决定是否部分成功。
 */
export async function loadConfigTree(
  ctx: BuildContext,
  loaded: LoadedConfig,
): Promise<BranchResult> {
  const { isTvboxMultiRepo, normalizeMultiRepoChildren, mapWithConcurrency } = ctx.deps;
  const { MULTI_REPO_CONCURRENCY } = ctx.deps;
  if (!isTvboxMultiRepo(loaded.config)) return loadSingleConfig(ctx, loaded);

  const children = normalizeMultiRepoChildren(
    loaded.config.urls,
    loaded.baseUrl,
    loaded.name,
    loaded.headers || {},
    ctx.warnings,
  );
  if (!children.length) {
    throw new HttpError(502, `多仓「${loaded.name}」中没有可用的 TVBox 单资源`);
  }

  const branches = await mapWithConcurrency(children, MULTI_REPO_CONCURRENCY, (child) =>
    loadMultiRepoChild(ctx, loaded, child),
  );

  const childConfigs: LoadedConfig[] = [];
  const childErrors: SourceError[] = [];
  for (const branch of branches) {
    if (!branch) continue;
    childConfigs.push(...branch.configs);
    childErrors.push(...branch.errors);
  }
  return { configs: childConfigs, errors: childErrors };
}

/** 读取 customResourceIds 中的一个本机资源；不可用时计入关键错误并返回 undefined。 */
export function resolveCustomResource(
  ctx: BuildContext,
  resolveResource: ResolveResourceFn | null | undefined,
  id: number,
): ResourceInput | undefined {
  if (typeof resolveResource !== 'function') {
    pushCriticalError(ctx, { name: `自定义资源 #${id}`, message: '当前环境无法读取本地资源' });
    return undefined;
  }
  let resource: ResourceInput | null | undefined;
  try {
    resource = resolveResource(id);
  } catch (err) {
    pushCriticalError(ctx, {
      name: `自定义资源 #${id}`,
      message: sourceErrorMessage(err),
    });
    return undefined;
  }
  if (!resource) {
    pushCriticalError(ctx, { name: `自定义资源 #${id}`, message: '资源不存在' });
    return undefined;
  }
  if (resource.kind !== 'tvbox_json') {
    pushCriticalError(ctx, { name: resource.name, message: '引用的资源不是 TVBox 源' });
    return undefined;
  }
  if (!resource.enabled) {
    pushCriticalError(ctx, { name: resource.name, message: '引用的资源已停用' });
    return undefined;
  }
  return resource;
}

/** 解析本机资源内容并组装 loadConfigTree 的入参；解析失败时抛错，由调用方计入关键错误。 */
export function resourceBranchInput(ctx: BuildContext, resource: ResourceInput): LoadedConfig {
  const { parseTvboxJson, isTvboxMultiRepo } = ctx.deps;
  const config = parseTvboxJson(resource.content, `自定义资源「${resource.name}」`);
  // W2-D4：单配置聚合同样应用资源级 EPG / 台标模板；多仓不修改子内容。
  if (!isTvboxMultiRepo(config)) {
    applyTvboxTemplates(config, resource.tvbox || {});
  }
  return {
    name: resource.name,
    kind: 'resource',
    resourceId: resource.id,
    slug: resource.slug,
    bytes: Buffer.byteLength(resource.content || '', 'utf8'),
    config,
    // 本机资源可能由第三方链接导入，保留来源地址用于解析多仓中的相对子地址。
    baseUrl: resource.sourceUrl || '',
    multiRepo: false,
    parentName: '',
  };
}

export function loadInlineCustom(ctx: BuildContext): void {
  const { validateTvboxConfig } = ctx.deps;
  const { value } = ctx;
  if (!value.custom) return;
  try {
    validateTvboxConfig(value.custom, '自定义配置 custom');
    ctx.configs.push({
      name: '自定义配置',
      kind: 'inline',
      bytes: Buffer.byteLength(JSON.stringify(value.custom), 'utf8'),
      config: structuredClone(value.custom),
      multiRepo: false,
      parentName: '',
    });
  } catch (err) {
    pushCriticalError(ctx, {
      name: '自定义配置',
      message: sourceErrorMessage(err),
    });
  }
}

export async function loadRemoteSource(
  ctx: BuildContext,
  source: TvboxSpecSource,
): Promise<BranchResult> {
  const { fetchRemoteText, decodeTvboxPayload, parseTvboxJson } = ctx.deps;
  if (!claimRemoteUrl(ctx, source.url, `源「${source.name}」`)) {
    return { configs: [], errors: [] };
  }
  try {
    const payload = await fetchRemoteText(source.url, { headers: source.headers });
    const decoded = decodeTvboxPayload(payload.text);
    const config = parseTvboxJson(decoded.text, `源「${source.name}」`);
    return await loadConfigTree(ctx, {
      name: source.name,
      kind: 'remote',
      url: source.url,
      headers: source.headers,
      config,
      baseUrl: payload.finalUrl || source.url,
      bytes: payload.bytes,
      decodedKind: decoded.kind,
      multiRepo: false,
      parentName: '',
    });
  } catch (err) {
    throw new HttpError(502, `源「${source.name}」加载失败：${sourceErrorMessage(err)}`);
  }
}
