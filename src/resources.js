import {
  AI_AUTH_MODES,
  aiEndpointInfo,
  defaultAiEndpoints,
} from './shared/ai/protocol/index.js';
import { allocateResourceSlug, nextResourceId, resourceSlugTaken } from './modules/slug/service.js';
import { HttpError } from './errors.js';
import {
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  LEGADO_BOOK_SOURCE_KIND,
  parseBookSourceDocument,
  stringifyBookSources,
} from './legado.js';
import {
  LEGADO_RULE_CONTENT_TYPE,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  RULE_TYPES,
  isLegadoRuleType,
  legadoRuleLabel,
  normalizeRuleType,
  parseLegadoRuleDocument,
  stringifyLegadoRules,
} from './legado-rules.js';
import { normalizeRuleProviderYaml } from './modules/proxy/service.js';
import {
  OPML_CONTENT_TYPE,
  OPML_KIND,
  opmlStats,
  renderOpmlXml,
} from './shared/opml.js';
import { parseTvboxJson, resolveRelativeTvboxUrls } from './tvbox.js';
import { applyTvboxTemplates } from './modules/tvbox/service.js';
import { normalizeAiModelConfig } from './modules/resources/ai-config/model-config.js';
import { normalizeResourceFields } from './modules/resources/normalize/index.js';
export const KINDS = [
  'rules',
  'tvbox_json',
  LEGADO_BOOK_SOURCE_KIND,
  OPML_KIND,
  'raw',
  'ai_model',
];

export {
  RULE_TYPES,
  RULE_TYPE_PROXY,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  normalizeRuleType,
};

/**
 * 「规则」资源下的子类型。子类型同样创建后不可变更，因为公开路径不同。
 * importPrefix 对应 Legado 的导入协议（legado://import/<prefix>?src=...）。
 */
export const RULE_TYPE_INFO = {
  [RULE_TYPE_PROXY]: {
    label: '代理规则',
    short: '代理规则',
    theme: 'mihomo',
    ext: 'list',
    importPrefix: '',
    publicPath: (r) => `/rules/proxy/${r.slug}.list`,
  },
  [LEGADO_RULE_TYPE_REPLACE]: {
    label: '书源净化规则',
    short: '净化规则',
    theme: 'legado',
    ext: 'json',
    importPrefix: 'replaceRule',
    publicPath: (r) => `/rules/replacerule/${r.slug}.json`,
  },
  [LEGADO_RULE_TYPE_TOC]: {
    label: '书源目录规则',
    short: '目录规则',
    theme: 'legado',
    ext: 'json',
    importPrefix: 'txtTocRule',
    publicPath: (r) => `/rules/tocrule/${r.slug}.json`,
  },
};

export function resourcePublicPath(resource) {
  if (resource?.kind === 'rules') {
    const info = RULE_TYPE_INFO[normalizeRuleType(resource.ruleType)] || RULE_TYPE_INFO[RULE_TYPE_PROXY];
    return info.publicPath(resource);
  }
  const info = KIND_INFO[resource?.kind];
  return info ? info.publicPath(resource) : `/raw/${resource?.slug || ''}.txt`;
}

export const KIND_INFO = {
  rules: {
    label: '规则',
    short: '规则',
    theme: 'mihomo',
    ext: 'list',
    publicPath: resourcePublicPath,
  },
  tvbox_json: {
    label: 'TVBox 源',
    short: 'TVBox',
    theme: 'tvbox',
    ext: 'json',
    publicPath: (r) => `/tvbox/${r.slug}.json`,
  },
  [LEGADO_BOOK_SOURCE_KIND]: {
    label: '书源合集',
    short: '书源',
    theme: 'book',
    ext: 'json',
    publicPath: (r) => `/booksource/${r.slug}.json`,
  },
  [OPML_KIND]: {
    label: '订阅清单',
    short: '订阅清单',
    theme: 'opml',
    ext: 'xml',
    publicPath: (r) => `/opml/${r.slug}.xml`,
  },
  raw: {
    label: '通用文件',
    short: '通用',
    theme: 'raw',
    ext: 'txt',
    publicPath: (r) => `/raw/${r.slug}.txt`,
  },
  ai_model: {
    label: 'AI 模型',
    short: 'AI 模型',
    theme: 'ai',
    ext: 'json',
    // AI 模型资源本身不对外提供内容，只作为 AI 聚合的上游。
    publicPath: () => '',
  },
};

/*
 * 可写入的鉴权方式只有 auto / none：auto 按端点协议自动选择鉴权头
 * （Anthropic → x-api-key，OpenAI 系 → Bearer），none 不发送鉴权头。
 * 常量定义在 ai-protocol，供读取、保存与版本层复用。
 */
export { AI_AUTH_MODES };
export {
  AI_MAX_KEY_LENGTH,
  AI_PROTOCOLS,
  AI_THINKING_POLICIES,
} from './modules/resources/ai-config/common.js';

export const AI_PROTOCOL_INFO = {
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    baseHint: 'https://api.anthropic.com',
  },
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'OpenAI',
    baseHint: 'https://api.openai.com/v1',
  },
};

export const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
export const FORMATS = ['text', 'yaml'];

export { allocateResourceSlug, nextResourceId, resourceSlugTaken };
export { normalizeAiModelConfig };
export { normalizeAiBaseUrl } from './modules/resources/ai-config/endpoints.js';
export { TTS_LEGACY_TYPE_CONFIG_KEYS } from './modules/resources/ai-config/type-config-specs.js';

export function normalizeInterval(value, fallback = 86400) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60) return fallback;
  if (n > 30 * 24 * 3600) return 30 * 24 * 3600;
  return Math.round(n);
}

export const SOURCE_SYNC_DEFAULT_INTERVAL = 6 * 3600;
export const SOURCE_SYNC_MIN_INTERVAL = 5 * 60;
export const SOURCE_SYNC_MAX_INTERVAL = 30 * 24 * 3600;

export function normalizeSourceInterval(value, fallback = SOURCE_SYNC_DEFAULT_INTERVAL) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(SOURCE_SYNC_MAX_INTERVAL, Math.max(SOURCE_SYNC_MIN_INTERVAL, n)));
}

const NORMALIZE_DEPS = {
  KINDS,
  BEHAVIORS,
  FORMATS,
  normalizeInterval,
  normalizeSourceInterval,
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeAiModelConfig,
};

/**
 * 归一化并校验用户提交的资源字段；返回 { errors, errorDetails, warnings, value }。
 * 实现在 modules/resources/normalize/（S4-5），常量与 AI 配置归一化由本文件注入。
 */
export function normalizeResourceInput(input, existing = null) {
  return normalizeResourceFields(input, existing, NORMALIZE_DEPS);
}

export function splitLines(content) {
  if (!content) return [];
  return String(content).replace(/\r\n?/g, '\n').split('\n');
}

export function isRuleLine(line) {
  const t = line.trim();
  return Boolean(t) && !t.startsWith('#') && !t.startsWith('//') && !t.startsWith(';');
}

export function computeStats(resource) {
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
    const ai = resource.ai || {};
    const endpointTypes = Array.isArray(ai.endpoints) && ai.endpoints.length
      ? ai.endpoints.map((item) => item.type)
      : defaultAiEndpoints(ai.protocol).map((item) => item.type);
    return {
      ...stats,
      entries: 1,
      protocol: ai.protocol || 'anthropic',
      endpointTypes,
      model: ai.model || '',
      hasKey: Boolean(ai.hasKey),
    };
  }

  if (resource.kind === 'rules') {
    stats.ruleType = normalizeRuleType(resource.ruleType);
    if (isLegadoRuleType(stats.ruleType)) {
      try {
        const parsed = parseLegadoRuleDocument(content, stats.ruleType);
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
  } else if (resource.kind === 'tvbox_json') {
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
  } else if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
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
  } else if (resource.kind === OPML_KIND) {
    const result = opmlStats(content);
    stats.feeds = result.feeds;
    stats.categories = result.categories;
    stats.entries = result.entries;
  } else {
    stats.entries = lines.filter((line) => line.trim()).length;
  }

  return stats;
}

/** 生成对外发布的内容，按 kind / format 转换。 */
export function renderPublicContent(resource) {
  if (resource.kind === 'ai_model') {
    throw new HttpError(404, 'AI 模型资源不提供公开内容');
  }

  if (resource.kind === 'rules' && isLegadoRuleType(normalizeRuleType(resource.ruleType))) {
    let body = resource.content || '';
    try {
      // 兼容升级前保存、没有唯一 ID 的规则：公开地址始终输出可导入数组。
      const parsed = parseLegadoRuleDocument(
        body,
        normalizeRuleType(resource.ruleType)
      );
      if (!parsed.errors.length) body = stringifyLegadoRules(parsed.items);
    } catch {
      /* 内容损坏时保留原文，避免公开链接直接返回 500 */
    }
    return { body, contentType: LEGADO_RULE_CONTENT_TYPE };
  }

  if (resource.kind === 'rules') {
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

  if (resource.kind === 'tvbox_json') {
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

  if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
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

  if (resource.kind === OPML_KIND) {
    return {
      body: renderOpmlXml(resource.content, { fallbackTitle: resource.name }),
      contentType: OPML_CONTENT_TYPE,
    };
  }

  return { body: resource.content || '', contentType: 'text/plain; charset=utf-8' };
}

/** 提供给 AI 的当前资源上下文（超长时截断）。 */
export function buildResourceContext(resource, content, maxChars = 60000) {
  if (!resource) {
    return '当前没有打开任何资源。本次对话用于创建新配置。';
  }
  const info = KIND_INFO[resource.kind] || { label: resource.kind };
  const meta = [
    `名称：${resource.name}`,
    `类型：${resource.kind}（${info.label}）`,
  ];
  if (resource.kind === 'rules') {
    const ruleType = normalizeRuleType(resource.ruleType);
    meta.push(`规则子类型：${legadoRuleLabel(ruleType)}（${ruleType}）`);
    if (ruleType === RULE_TYPE_PROXY) {
      meta.push(`behavior：${resource.behavior}`, `输出格式：${resource.format}`);
    }
  }
  if (resource.kind === 'ai_model' && resource.ai) {
    const endpoints = Array.isArray(resource.ai.endpoints) && resource.ai.endpoints.length
      ? resource.ai.endpoints
      : defaultAiEndpoints(resource.ai.protocol);
    meta.push(
      `端点类型：${endpoints
        .map((item) => `${aiEndpointInfo(item.type)?.label || item.type}（${item.method} ${item.path}）`)
        .join('、')}`,
      `模型：${resource.ai.model || '未填写'}`,
      `接口地址：${resource.ai.baseUrl || '未填写'}`
    );
  }
  let body = content ?? resource.content ?? '';
  let truncated = false;
  if (body.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.7);
    const tailLen = maxChars - headLen - 80;
    body = `${body.slice(0, headLen)}\n\n...[中间内容已截断]...\n\n${body.slice(-tailLen)}`;
    truncated = true;
  }
  return [
    '## 当前资源',
    meta.join('\n'),
    '',
    '## 当前内容',
    '```',
    body,
    '```',
    truncated ? '注意：内容过长，已截断展示。修改时请尽量只改动用户要求的部分。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
