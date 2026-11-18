import {
  AI_AUTH_MODES,
  aiEndpointInfo,
  defaultAiEndpoints,
} from './shared/ai/protocol/index.js';
import {
  allocateResourceSlug,
  nextResourceId,
  resolveResourceSlugInput,
  resourceSlugTaken,
} from './slug-input.js';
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
import { analyzeProxyRules, normalizeRuleProviderYaml } from './proxy-rules.js';
import {
  OPML_CONTENT_TYPE,
  OPML_KIND,
  normalizeOpmlContent,
  opmlStats,
  renderOpmlXml,
} from './opml.js';
import {
  collectTvboxWarnings,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
} from './tvbox.js';
import { applyTvboxTemplates } from './tvbox-templates.js';
import { normalizeAiModelConfig } from './modules/resources/ai-config/model-config.js';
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

/** 归一化并校验用户提交的资源字段；返回 { errors, warnings, value }。 */
export function normalizeResourceInput(input, existing = null) {
  const errors = [];
  const errorDetails = [];
  const warnings = [];

  const name = String(input.name ?? existing?.name ?? '').trim();
  // 资源类型创建后不可变更；更新时忽略客户端传来的 kind，避免用另一种
  // 类型的校验规则绕过当前类型的校验（例如把聚合内容按 tvbox_json 校验）。
  // mihomo_rules 是 1.19 之前的旧类型名，读入时统一迁移为 rules + proxy。
  const rawKind = String(existing ? existing.kind : (input.kind ?? 'raw'));
  const kind = rawKind === 'mihomo_rules' ? 'rules' : rawKind;
  let ruleType = '';
  if (kind === 'rules') {
    // 规则子类型创建后同样不可变更，否则公开链接会随子类型改变。
    const rawRuleType = existing
      ? existing.ruleType
      : (input.ruleType ?? input.rule_type ?? RULE_TYPE_PROXY);
    ruleType = normalizeRuleType(String(rawRuleType ?? ''));
    if (!existing && rawRuleType !== undefined && rawRuleType !== null && !RULE_TYPES.includes(String(rawRuleType))) {
      warnings.push('未知的规则子类型，已使用代理规则');
    }
  }

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');

  /*
   * 显式提交的 slug 必须符合统一规则（小写/数字/连字符，1-56）且非保留字；
   * 未提交（undefined/null/空串）时：更新沿用 existing.slug，新建随机生成 `<prefix>-<8 位 base36>`。
   */
  const slug = resolveResourceSlugInput(input, existing, kind, ruleType, errors, KINDS);
  if (!KINDS.includes(kind)) errors.push('未知的资源类型');

  const rawBehavior = String(input.behavior ?? existing?.behavior ?? 'classical');
  let behavior = rawBehavior;
  if (!BEHAVIORS.includes(behavior)) behavior = 'classical';
  const rawFormat = String(input.format ?? existing?.format ?? 'text');
  let format = rawFormat;
  if (!FORMATS.includes(format)) format = 'text';
  // 规则行为/输出格式是枚举值；以前静默回退会让客户端拿到与预期不同的格式。
  // 只对代理规则提示（Legado 规则固定为 classical / text，属有意归一化）。
  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) {
    if (!BEHAVIORS.includes(rawBehavior)) {
      warnings.push(`未知的规则 behavior「${rawBehavior}」，已使用 classical`);
    }
    if (!FORMATS.includes(rawFormat)) {
      warnings.push(`未知的规则输出格式「${rawFormat}」，已使用 text`);
    }
  }

  let interval = normalizeInterval(input.interval ?? existing?.interval ?? 86400);
  const description = String(input.description ?? existing?.description ?? '').slice(0, 500);
  let content = String(input.content ?? existing?.content ?? '');
  let accessToken = String(input.accessToken ?? existing?.accessToken ?? '').trim();
  let sourceUrl = String(input.sourceUrl ?? existing?.sourceUrl ?? '').trim();
  let sourceAutoUpdate =
    input.sourceAutoUpdate === undefined
      ? existing
        ? existing.sourceAutoUpdate !== false
        : true
      : Boolean(input.sourceAutoUpdate);
  let sourceInterval = normalizeSourceInterval(
    input.sourceInterval ?? existing?.sourceInterval ?? SOURCE_SYNC_DEFAULT_INTERVAL
  );
  const enabled = input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);

  let ai = null;
  if (kind === 'ai_model') {
    // AI 模型资源是一份上游连接配置，不保存文本内容、来源链接或访问密钥。
    content = '';
    sourceUrl = '';
    sourceAutoUpdate = false;
    sourceInterval = SOURCE_SYNC_DEFAULT_INTERVAL;
    accessToken = '';
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    const aiResult = normalizeAiModelConfig(input.ai, existing?.ai, {
      requireKey: !existing?.ai?.hasKey,
    });
    errors.push(...aiResult.errors);
    errorDetails.push(...(aiResult.errorDetails || []));
    warnings.push(...aiResult.warnings);
    ai = aiResult.value;
  }

  if (kind !== 'ai_model' && accessToken && accessToken.length < 6) {
    errors.push('访问密钥至少需要 6 个字符');
  }
  if (kind !== 'ai_model' && sourceUrl) {
    if (sourceUrl.length > 2048) {
      errors.push('来源链接不能超过 2048 个字符');
    } else {
      let parsedSource = null;
      try {
        parsedSource = new URL(sourceUrl);
      } catch {
        errors.push('来源链接不是合法的 URL');
      }
      if (parsedSource) {
        if (parsedSource.protocol !== 'http:' && parsedSource.protocol !== 'https:') {
          errors.push('来源链接只支持 http/https 地址');
        }
        if (parsedSource.username || parsedSource.password) {
          errors.push('来源链接不能包含账号密码');
        }
      }
    }
  }
  if (kind === 'tvbox_json' && content.trim()) {
    let parsed = null;
    let needsNormalize = false;
    try {
      try {
        JSON.parse(content);
      } catch {
        // 宽松解析只用于兼容字符串内未转义的控制字符与整行注释；
        // 能解析时保留用户原来的排版，不主动重写内容。
        needsNormalize = true;
      }
      parsed = parseTvboxJson(content, 'TVBox 配置');
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('TVBox 配置必须是一个 JSON 对象');
      } else if (parsed.urls !== undefined && !Array.isArray(parsed.urls)) {
        errors.push('urls 字段必须是数组');
      } else if (Array.isArray(parsed.urls) && parsed.urls.length) {
        /*
         * 多仓索引可以直接保存为 TVBox 源；TVBox 聚合勾选该资源后，
         * 会把 urls 展开成多仓索引输出。相对子地址按来源链接解析。
         */
        const childWarnings = [];
        const urls = normalizeTvboxMultiRepoUrls(parsed.urls, {
          baseUrl: sourceUrl,
          label: `TVBox 多仓「${name}」`,
          warnings: childWarnings,
        });
        warnings.push(...childWarnings);
        if (!urls.length) {
          errors.push('TVBox 多仓中没有可用的单资源地址');
        } else {
          parsed.urls = urls;
          content = `${JSON.stringify(parsed, null, 2)}\n`;
          warnings.push(`TVBox 多仓包含 ${urls.length} 个单资源，聚合输出时会展开为 urls`);
        }
      } else {
        if (parsed.sites !== undefined && !Array.isArray(parsed.sites)) {
          errors.push('sites 字段必须是数组');
        }
        if (parsed.lives !== undefined && !Array.isArray(parsed.lives)) {
          errors.push('lives 字段必须是数组');
        }
        if (!parsed.sites && !parsed.lives) {
          warnings.push('配置中既没有 sites 也没有 lives，TVBox 客户端可能无法加载任何内容');
        }
        collectTvboxWarnings(parsed, `TVBox 配置「${name || '未命名'}」`, warnings);
        if (sourceUrl) {
          /*
           * 配置被重新托管后，客户端会以 Sub-Deck 地址解析相对路径，
           * 原站的 py/js/json/jar/logo 等文件并不在这里。保存时按来源
           * 地址转成绝对路径，公开链接和 TVBox 聚合才能正常加载。
           */
          const resolvedCount = resolveRelativeTvboxUrls(parsed, sourceUrl);
          if (resolvedCount) {
            content = `${JSON.stringify(parsed, null, 2)}\n`;
            warnings.push(
              `已将 ${resolvedCount} 个相对资源路径按来源地址转换为绝对地址`
            );
          }
        }
      }
    } catch (err) {
      errors.push(`JSON 解析失败：${err.message}`);
    }
    if (
      needsNormalize &&
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      // 原始内容无法被标准 JSON.parse 接受，保存前统一转成合法 JSON，
      // 避免公开地址继续输出带未转义控制字符的内容。
      content = `${JSON.stringify(parsed, null, 2)}\n`;
    }
  }

  if (kind === LEGADO_BOOK_SOURCE_KIND) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      try {
        const parsed = parseBookSourceDocument(
          content,
          `书源「${name || '未命名'}」`
        );
        errors.push(...parsed.errors);
        warnings.push(...parsed.warnings);
        // 统一保存为 JSON 数组，公开订阅和聚合输出可直接被 Legado 导入。
        content = stringifyBookSources(parsed.items);
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (kind === OPML_KIND) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      const result = normalizeOpmlContent(content, { fallbackTitle: name });
      errors.push(...result.errors);
      errorDetails.push(...(result.errorDetails || []));
      warnings.push(...result.warnings);
      if (result.value) content = result.value;
    } else if (existing) {
      // 已存在的清单被清空时拒绝保存；新建资源允许空内容以便进入编辑器。
      errors.push('订阅清单至少需要 1 个 feed');
      errorDetails.push({ field: 'feeds', message: '订阅清单至少需要 1 个 feed' });
    }
  }

  if (kind === 'rules' && isLegadoRuleType(ruleType)) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      try {
        const parsed = parseLegadoRuleDocument(content, ruleType);
        errors.push(...parsed.errors);
        warnings.push(...parsed.warnings);
        // 统一保存为带唯一 ID 的 JSON 数组，公开订阅和聚合输出可直接导入。
        content = stringifyLegadoRules(parsed.items);
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) {
    // 第三方 rule-provider 常直接给 YAML payload。编辑器统一保存逐行内容，
    // 输出时再按 format 生成 text / YAML，避免公开内容被二次包裹成非法 YAML。
    const yamlResult = normalizeRuleProviderYaml(content);
    if (yamlResult.converted) {
      content = yamlResult.content;
      warnings.push(`已将 YAML 规则集转换为逐行格式（${yamlResult.rules} 条规则）`);
    } else if (yamlResult.detected) {
      warnings.push('检测到 YAML 规则集，但没有解析出规则，请检查 payload / rules 列表');
    }
    const analysis = analyzeProxyRules(content, { behavior, format });
    errors.push(...analysis.errors);
    warnings.push(...analysis.warnings);
  }

  // 限制的是最终保存 / 发布的内容：YAML 规则集在归一化后可能明显变小，
  // 因此不能按原始输入长度提前拒绝。
  if (kind !== 'ai_model' && Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) {
    errors.push('内容不能超过 4 MB');
  }

  return {
    errors,
    errorDetails,
    warnings,
    value: {
      slug,
      name,
      kind,
      ruleType,
      behavior,
      format,
      interval,
      description,
      content,
      sourceUrl,
      sourceAutoUpdate,
      sourceInterval,
      accessToken,
      enabled,
      ai,
    },
  };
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
