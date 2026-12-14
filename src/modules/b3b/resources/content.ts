// 资源统计与公开内容渲染（S6-6b-1 自 src/resources.js 搬入；按原求值顺序分段）。
import { defaultAiEndpoints } from '../../../shared/ai/protocol/index.js';
import { aiEndpointTypeUnion, aiModelCount, aiModelRows } from '../../../shared/ai/models.js';
import {
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  LEGADO_BOOK_SOURCE_KIND,
  parseBookSourceDocument,
  stringifyBookSources,
} from '../../legado/core/index.js';
import {
  isLegadoRuleType,
  normalizeRuleType,
  parseLegadoRuleDocument,
} from '../../legado/rules/index.js';

import { LEGADO_RULE_CONTENT_TYPE, stringifyLegadoRules } from '../../legado/rules/merge.js';
import { normalizeRuleProviderYaml } from '../../proxy/service.js';
import { OPML_CONTENT_TYPE, OPML_KIND, opmlStats, renderOpmlXml } from '../../../shared/opml.js';
import { parseTvboxJson, resolveRelativeTvboxUrls } from '../../tvbox/core/index.js';
import { applyTvboxTemplates } from '../../tvbox/service.js';
import { HttpError } from '../../../infra/errors.js';
import type { AiModelEndpoint, AiModelResource } from '../../../types/ai.js';
import type { TvboxTemplatesInput } from './tvbox.js';

export interface ResourceStats {
  bytes: number;
  lines: number;
  entries: number;
  sites: number;
  lives: number;
  ruleType?: string;
  rules?: number;
  duplicates?: number;
  missingName?: number;
  multiRepo?: boolean;
  urls?: number;
  bookSources?: number;
  feeds?: number;
  categories?: number;
  protocol?: string;
  endpointTypes?: string[];
  model?: string;
  hasKey?: boolean;
}

export interface ResourceContentSource {
  kind?: string;
  ruleType?: unknown;
  format?: unknown;
  content?: string | null;
  name?: string;
  ai?: AiModelResource | null;
  tvbox?: TvboxTemplatesInput | null;
  sourceUrl?: string | null;
}

export function splitLines(content: unknown) {
  if (!content) return [];
  return String(content).replace(/\r\n?/g, '\n').split('\n');
}

export function isRuleLine(line: string) {
  const t = line.trim();
  return Boolean(t) && !t.startsWith('#') && !t.startsWith('//') && !t.startsWith(';');
}

function endpointTypeOf(item: AiModelEndpoint | string) {
  return typeof item === 'string' ? item : String(item?.type || '');
}

/*
 * 端点类型摘要：所有行端点的类型并集（多类型资源不因镜像只含首行而丢类型）；
 * 无模型时保持旧镜像/协议回退，单模型与改造前一致。
 */
function aiEndpointTypes(ai: AiModelResource) {
  const types = aiEndpointTypeUnion(ai);
  if (types.length || aiModelRows(ai).length) return types;
  const endpoints =
    Array.isArray(ai.endpoints) && ai.endpoints.length
      ? ai.endpoints
      : defaultAiEndpoints(ai.protocol);
  return [...new Set(endpoints.map(endpointTypeOf).filter(Boolean))];
}

function aiModelStats(stats: ResourceStats, ai: AiModelResource) {
  const endpointTypes = aiEndpointTypes(ai);
  return {
    ...stats,
    // entries = 模型条目数（含停用）；无模型为 0，单模型资源与改造前一致。
    entries: aiModelCount(ai),
    protocol: ai.protocol || 'anthropic',
    endpointTypes,
    model: ai.model || '',
    hasKey: Boolean(ai.hasKey),
  };
}

function rulesStats(stats: ResourceStats, resource: ResourceContentSource, lines: string[]) {
  stats.ruleType = normalizeRuleType(resource.ruleType);
  if (isLegadoRuleType(stats.ruleType)) {
    try {
      const parsed = parseLegadoRuleDocument(resource.content || '', stats.ruleType);
      stats.rules = parsed.stats.rules;
      stats.duplicates = parsed.stats.duplicates;
      stats.missingName = parsed.stats.missingName;
      stats.entries = parsed.stats.rules;
    } catch {
      stats.rules = 0;
      stats.entries = 0;
    }
  } else {
    stats.entries = lines.filter(isRuleLine).length;
  }
}

function tvboxStats(stats: ResourceStats, content: string) {
  try {
    const parsed = JSON.parse(content || '{}');
    if (Array.isArray(parsed.urls) && parsed.urls.length) {
      stats.multiRepo = true;
      stats.urls = parsed.urls.length;
      stats.entries = parsed.urls.length;
    } else {
      stats.sites = Array.isArray(parsed.sites) ? parsed.sites.length : 0;
      stats.lives = Array.isArray(parsed.lives) ? parsed.lives.length : 0;
      stats.entries = stats.sites + stats.lives;
    }
  } catch {
    stats.entries = 0;
  }
}

function bookSourceStats(stats: ResourceStats, content: string) {
  try {
    const parsed = parseBookSourceDocument(content, '书源配置');
    stats.bookSources = parsed.stats.bookSources;
    stats.duplicates = parsed.stats.duplicates;
    stats.missingName = parsed.stats.missingName;
    stats.entries = parsed.stats.bookSources;
  } catch {
    stats.bookSources = 0;
    stats.entries = 0;
  }
}

function opmlContentStats(stats: ResourceStats, content: string) {
  const result = opmlStats(content);
  stats.feeds = result.feeds;
  stats.categories = result.categories;
  stats.entries = result.entries;
}

export function computeStats(resource: ResourceContentSource) {
  const content = resource.content || '';
  const lines = splitLines(content);
  const stats = {
    bytes: Buffer.byteLength(content, 'utf8'),
    lines: content ? lines.length : 0,
    entries: 0,
    sites: 0,
    lives: 0,
  };

  if (resource.kind === 'ai_model') {
    return aiModelStats(stats, resource.ai || {});
  }

  if (resource.kind === 'rules') {
    rulesStats(stats, resource, lines);
  } else if (resource.kind === 'tvbox_json') {
    tvboxStats(stats, content);
  } else if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
    bookSourceStats(stats, content);
  } else if (resource.kind === OPML_KIND) {
    opmlContentStats(stats, content);
  } else {
    stats.entries = lines.filter((line) => line.trim()).length;
  }

  return stats;
}

function legadoRulesPublicContent(resource: ResourceContentSource) {
  let body = resource.content || '';
  try {
    // 兼容升级前保存、没有唯一 ID 的规则：公开地址始终输出可导入数组。
    const parsed = parseLegadoRuleDocument(body, normalizeRuleType(resource.ruleType));
    if (!parsed.errors.length) body = stringifyLegadoRules(parsed.items);
  } catch {
    /* 内容损坏时保留原文，避免公开链接直接返回 500 */
  }
  return { body, contentType: LEGADO_RULE_CONTENT_TYPE };
}

function rulesPublicContent(resource: ResourceContentSource) {
  // 兼容升级前保存的 YAML rule-provider：发布时也做一次转换，
  // 避免旧资源在 format=yaml 时被二次包裹成非法内容。
  const yaml = normalizeRuleProviderYaml(resource.content);
  const source = yaml.converted ? yaml.content : resource.content;
  if (resource.format === 'yaml') {
    const rules = splitLines(source)
      .filter(isRuleLine)
      .map((line) => line.trim());
    const body = rules.map((line) => `  - ${JSON.stringify(line)}`).join('\n');
    return {
      body: `payload:\n${body}${rules.length ? '\n' : ''}`,
      contentType: 'text/yaml; charset=utf-8',
    };
  }
  let text = String(source).replace(/\r\n?/g, '\n');
  if (text && !text.endsWith('\n')) text += '\n';
  return { body: text, contentType: 'text/plain; charset=utf-8' };
}

function tvboxPublicContent(resource: ResourceContentSource) {
  let body = resource.content || '';
  const templates = resource.tvbox || {};
  const hasTemplates = Boolean(templates.epgTemplate || templates.logoTemplate);
  if (resource.sourceUrl || hasTemplates) {
    try {
      let strictValid = true;
      try {
        JSON.parse(body);
      } catch {
        strictValid = false;
      }
      const parsed = parseTvboxJson(body, 'TVBox 配置');
      // 兼容升级前保存、尚未经过规范化处理的旧内容。
      const resolvedCount = resource.sourceUrl
        ? resolveRelativeTvboxUrls(parsed, resource.sourceUrl)
        : 0;
      // W2-D4：模板只补 lives[] 中为空的 epg/logo，已有值不覆盖。
      const applied = applyTvboxTemplates(parsed, templates);
      if (resolvedCount || !strictValid || applied.updated > 0) {
        body = `${JSON.stringify(parsed, null, 2)}\n`;
      }
    } catch {
      /* 解析失败时保留原文，由客户端或用户处理 */
    }
  }
  return {
    body,
    contentType: 'application/json; charset=utf-8',
  };
}

function bookSourcePublicContent(resource: ResourceContentSource) {
  let body = resource.content || '';
  try {
    // 兼容升级前保存的单个书源或包装对象，公开地址始终输出书源数组。
    const parsed = parseBookSourceDocument(body, '书源配置');
    body = stringifyBookSources(parsed.items);
  } catch {
    /* 内容损坏时保留原文，避免公开链接直接返回 500 */
  }
  return { body, contentType: LEGADO_BOOK_SOURCE_CONTENT_TYPE };
}

function opmlPublicContent(resource: ResourceContentSource) {
  return {
    body: renderOpmlXml(resource.content, { fallbackTitle: resource.name }),
    contentType: OPML_CONTENT_TYPE,
  };
}

/** 生成对外发布的内容，按 kind / format 转换。 */
export function renderPublicContent(resource: ResourceContentSource) {
  if (resource.kind === 'ai_model') {
    throw new HttpError(404, 'AI 模型资源不提供公开内容');
  }

  if (resource.kind === 'rules' && isLegadoRuleType(normalizeRuleType(resource.ruleType))) {
    return legadoRulesPublicContent(resource);
  }

  if (resource.kind === 'rules') {
    return rulesPublicContent(resource);
  }

  if (resource.kind === 'tvbox_json') {
    return tvboxPublicContent(resource);
  }

  if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
    return bookSourcePublicContent(resource);
  }

  if (resource.kind === OPML_KIND) {
    return opmlPublicContent(resource);
  }

  return { body: resource.content || '', contentType: 'text/plain; charset=utf-8' };
}
