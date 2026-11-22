/* S4-22 C2：直播预览拉取与模板预览组合（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import { HttpError } from '../../../errors.js';
import { normalizeTvboxTemplates, previewTvboxChannelRows } from '../../../tvbox-templates.js';

// FP1：预览 worker（独立 state；warnings 键序 targetName/reasonCode/reasonLabel 冻结）。
function createPreviewWorker(
  deps,
  { state, deadlineAt, controller, queue, channels, warnings, markFetched },
) {
  return async () => {
    while (queue.length) {
      if (Date.now() >= deadlineAt || controller.signal.aborted) return;
      const target = queue.shift();
      if (!target) return;
      try {
        const probe = await deps.probeTvboxTarget(target, {
          state,
          signal: controller.signal,
          deadlineAt,
          isCancelled: () => false,
          isRunTimedOut: () => false,
          isTargetTimedOut: () => false,
        });
        if (probe.channels?.length) {
          markFetched();
          channels.push(...probe.channels);
        } else if (probe.reasonCode) {
          warnings.push({
            targetName: target.targetName,
            reasonCode: probe.reasonCode,
            reasonLabel: deps.tvboxReasonLabel(probe.reasonCode),
          });
        }
      } catch {
        warnings.push({
          targetName: target.targetName,
          reasonCode: 'incomplete',
          reasonLabel: '未完成',
        });
      }
    }
  };
}

export async function fetchLiveChannelsForPreview(resource, now, deps) {
  const extracted = deps.extractTvboxTargets(resource);
  if (extracted.multiRepo) {
    return {
      channels: [],
      source: 'none',
      multiRepo: true,
      warnings: ['多仓索引只输出子 URL，模板不会修改子仓内容'],
    };
  }
  const targets = extracted.targets.filter((target) => target.type === 'live');
  if (!targets.length) {
    return { channels: [], source: 'none', multiRepo: false, warnings: [] };
  }
  const deadlineAt = Math.min(
    now + deps.getTiming().previewBudgetMs,
    Date.now() + deps.getTiming().previewBudgetMs,
  );
  const state = {
    requestCount: 0,
    requestLimit: 100,
    hostNext: new Map(),
    timedOut: false,
  };
  const controller = new AbortController();
  const queue = targets.slice();
  const channels = [];
  const warnings = [];
  let fetched = false;
  const worker = createPreviewWorker(deps, {
    state,
    deadlineAt,
    controller,
    queue,
    channels,
    warnings,
    markFetched: () => {
      fetched = true;
    },
  });
  await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()));
  return {
    channels,
    source: fetched ? 'fetched' : 'none',
    multiRepo: false,
    warnings,
  };
}

/**
 * 预览模板补全结果：优先使用 24h 内的频道缓存，否则抓取该资源的直播列表。
 * 只返回前 20 条，URL 的 query 统一掩码。
 */
export async function previewTvboxTemplatesWithDeps(
  deps,
  resource,
  input = {},
  { now = Date.now() } = {},
) {
  if (!resource) throw new HttpError(404, '资源不存在');
  if (resource.kind !== 'tvbox_json') {
    throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板');
  }
  const normalized = normalizeTvboxTemplates(input);
  if (!normalized.ok) {
    throw new HttpError(400, normalized.error, { field: normalized.field });
  }
  const templates = normalized.value;

  let channels;
  let source;
  let multiRepo;
  let warnings = [];
  const cached = deps.getResourceChannels(resource.id, { now });
  if (cached.length) {
    channels = cached.map(deps.rowToChannel);
    source = 'cache';
    multiRepo = deps.extractTvboxTargets(resource).multiRepo;
  } else {
    const fetched = await fetchLiveChannelsForPreview(resource, now, deps);
    channels = fetched.channels;
    source = fetched.source;
    multiRepo = fetched.multiRepo;
    warnings = fetched.warnings;
  }
  const rows = previewTvboxChannelRows(channels, templates, { limit: 20 });
  return {
    resourceId: resource.id,
    resourceName: resource.name,
    channels: rows,
    channelCount: channels.length,
    truncated: channels.length > rows.length,
    source,
    multiRepo,
    warnings,
  };
}
