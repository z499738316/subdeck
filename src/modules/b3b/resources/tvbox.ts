/* B3b 资源 TVBox EPG/台标模板：校验、条件更新与预览（缓存优先，抓取可注入）。 */
import { HttpError } from '../../../infra/errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import { fetchRemoteText, isTvboxMultiRepo, parseTvboxJson } from '../../tvbox/core/index.js';
import {
  maskTemplateUrl,
  normalizeTvboxTemplates,
  previewTvboxChannelRows,
} from '../../tvbox/service.js';
import { parseTvboxLiveList } from './live-parse.js';
import { clampText } from '../service.js';
import { listCachedTvboxChannels } from './repository.js';
import { resourceView } from './view.js';
import { enabledKeyCount } from './ai.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { ResourceRow } from './repository.js';
import type { FetchLike } from './service.js';

export interface TvboxTemplatesInput {
  epgTemplate?: unknown;
  logoTemplate?: unknown;
  [key: string]: unknown;
}

export interface TvboxResourceSource {
  id?: unknown;
  name?: unknown;
  content?: string | null;
  sourceUrl?: string;
}

export interface PreviewChannel {
  name?: unknown;
  group?: unknown;
  tvgId?: unknown;
}

export interface PreviewChannelsResult {
  channels: PreviewChannel[];
  source: string;
  multiRepo?: boolean;
  warnings: string[];
}

const PREVIEW_LIMIT = 20;
const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const PREVIEW_FETCH_TIMEOUT_MS = 10_000;
// 防单个管理员请求串行拖住大量直播源：最多 20 个目标 + 整次预览 20s deadline。
const PREVIEW_MAX_TARGETS = 20;
const PREVIEW_TOTAL_DEADLINE_MS = 20_000;

function templateHost(template: unknown) {
  if (!template) return '';
  try {
    const sample = String(template)
      .replace(/\{name\}/g, 'channel')
      .replace(/\{id\}/g, 'channel')
      .replace(/\{group\}/g, 'group')
      .replace(/\{date\}/g, '20260101');
    return new URL(sample).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function templateAudit(templates: TvboxTemplatesInput = {}) {
  return {
    epg: Boolean(templates.epgTemplate),
    logo: Boolean(templates.logoTemplate),
    epgHost: templateHost(templates.epgTemplate),
    logoHost: templateHost(templates.logoTemplate),
    epgLength: String(templates.epgTemplate || '').length,
    logoLength: String(templates.logoTemplate || '').length,
  };
}

export function normalizeTemplates(body: TvboxTemplatesInput = {}) {
  const normalized = normalizeTvboxTemplates({
    epgTemplate: body.epgTemplate,
    logoTemplate: body.logoTemplate,
  });
  if (!normalized.ok) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: `body.${normalized.field}`, message: normalized.error }],
    });
  }
  const value = normalized.value;
  // ok:true 时 value 必有；缺失属校验器契约被破坏，与 base 返回 undefined 后抛错同为 5xx。
  if (!value) throw new TypeError('TVBox 模板校验结果缺少 value');
  return value;
}

export function updateTvboxTemplates(
  db: PlatformDatabase,
  resource: TvboxResourceSource,
  templates: TvboxTemplatesInput,
  expectedRevision: unknown,
  clock = Date.now,
): boolean {
  const now = new Date(clock()).toISOString();
  const result = db
    .prepare(
      `UPDATE resources SET tvbox_epg_template = ?, tvbox_logo_template = ?,
         revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(
      String(templates.epgTemplate || ''),
      String(templates.logoTemplate || ''),
      now,
      Number(resource.id),
      Number(expectedRevision),
    );
  return Number(result.changes) > 0;
}

function liveTargets(config: Record<string, unknown>, sourceUrl: string) {
  const targets = [];
  for (const live of Array.isArray(config.lives) ? config.lives : []) {
    if (!live || typeof live !== 'object') continue;
    const raw = String(live.url || '').trim();
    if (!raw) continue;
    let url;
    try {
      url = new URL(raw, sourceUrl || undefined);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    targets.push({ name: clampText(live.name || live.group || '', 120), url: url.href });
  }
  return targets;
}

async function fetchChannels(
  resource: TvboxResourceSource,
  fetchImpl: FetchLike,
  clock: () => number,
): Promise<PreviewChannelsResult> {
  const config = parseTvboxJson(resource.content || '', 'TVBox 配置');
  const multiRepo = isTvboxMultiRepo(config);
  if (multiRepo) {
    return {
      channels: [],
      source: 'none',
      multiRepo: true,
      warnings: ['多仓索引只输出子 URL，模板不会修改子仓内容'],
    };
  }
  const targets = liveTargets(config, resource.sourceUrl || '');
  if (!targets.length) {
    return { channels: [], source: 'none', multiRepo: false, warnings: [] };
  }
  const channels = [];
  const warnings = [];
  const previewTargets = targets.slice(0, PREVIEW_MAX_TARGETS);
  if (targets.length > previewTargets.length) {
    warnings.push(`直播源过多，仅预览前 ${PREVIEW_MAX_TARGETS} 个（共 ${targets.length} 个）`);
  }
  const deadline = clock() + PREVIEW_TOTAL_DEADLINE_MS;
  let fetchedAny = false;
  for (const target of previewTargets) {
    const remaining = deadline - clock();
    if (remaining <= 0) {
      warnings.push('预览超时，部分直播源未抓取');
      break;
    }
    try {
      const fetched = await fetchRemoteText(target.url, {
        maxBytes: PREVIEW_MAX_BYTES,
        timeoutMs: Math.min(PREVIEW_FETCH_TIMEOUT_MS, Math.max(1, remaining)),
        fetchImpl,
      });
      const parsed = parseTvboxLiveList(fetched.text, { clampText });
      if (parsed.channels.length) {
        fetchedAny = true;
        channels.push(...parsed.channels);
      } else {
        warnings.push(`${target.name || '直播源'}：没有可识别频道`);
      }
    } catch {
      warnings.push(`${target.name || '直播源'}：抓取失败`);
    }
  }
  return { channels, source: fetchedAny ? 'fetched' : 'none', multiRepo: false, warnings };
}

export async function previewTemplates(
  db: PlatformDatabase,
  resource: TvboxResourceSource,
  templates: TvboxTemplatesInput,
  {
    fetchImpl = outboundFetch,
    clock = Date.now,
  }: {
    fetchImpl?: FetchLike;
    clock?: () => number;
  } = {},
) {
  const cached = listCachedTvboxChannels(db, resource.id, clock());
  let result: PreviewChannelsResult;
  if (cached.length) {
    const parsed = parseTvboxJson(resource.content || '{}', 'TVBox 配置');
    result = {
      channels: cached.map((row) => ({
        name: row.channel_name,
        group: row.group_name,
        tvgId: row.tvg_id,
      })),
      source: 'cache',
      multiRepo: isTvboxMultiRepo(parsed),
      warnings: [],
    };
  } else {
    result = await fetchChannels(resource, fetchImpl, clock);
  }
  const rows = previewTvboxChannelRows(result.channels, templates, { limit: PREVIEW_LIMIT });
  return {
    resourceId: Number(resource.id),
    resourceName: resource.name,
    channels: rows,
    channelCount: result.channels.length,
    truncated: result.channels.length > rows.length,
    source: result.source,
    multiRepo: Boolean(result.multiRepo),
    warnings: result.warnings,
  };
}

export function updatedResourceView(db: PlatformDatabase, id: unknown) {
  const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)) as
    ResourceRow | undefined;
  return row
    ? resourceView(row, { includeContent: true, hasKey: enabledKeyCount(db, row.id) > 0 })
    : null;
}

export { maskTemplateUrl };
