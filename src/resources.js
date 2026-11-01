import { findResourceBySlug } from './db.js';

export const KINDS = ['mihomo_rules', 'tvbox_json', 'raw'];

export const KIND_INFO = {
  mihomo_rules: {
    label: 'Nikki 规则集',
    short: '规则集',
    theme: 'mihomo',
    ext: 'list',
    publicPath: (r) => `/rules/${r.slug}.list`,
  },
  tvbox_json: {
    label: '影视仓源',
    short: '影视仓',
    theme: 'tvbox',
    ext: 'json',
    publicPath: (r) => `/tvbox/${r.slug}.json`,
  },
  raw: {
    label: '通用文件',
    short: '通用',
    theme: 'raw',
    ext: 'txt',
    publicPath: (r) => `/raw/${r.slug}.txt`,
  },
};

export const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
export const FORMATS = ['text', 'yaml'];

export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}

export function normalizeInterval(value, fallback = 86400) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60) return fallback;
  if (n > 30 * 24 * 3600) return 30 * 24 * 3600;
  return Math.round(n);
}

/** 归一化并校验用户提交的资源字段；返回 { errors, warnings, value }。 */
export function normalizeResourceInput(input, existing = null) {
  const errors = [];
  const warnings = [];

  const name = String(input.name ?? existing?.name ?? '').trim();
  let slug = String(input.slug ?? existing?.slug ?? '').trim();
  const kind = String(input.kind ?? existing?.kind ?? 'raw');

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');

  if (!isValidSlug(slug)) {
    errors.push('标识（slug）只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符');
  }

  if (!KINDS.includes(kind)) errors.push('未知的资源类型');

  let behavior = String(input.behavior ?? existing?.behavior ?? 'classical');
  if (!BEHAVIORS.includes(behavior)) behavior = 'classical';
  let format = String(input.format ?? existing?.format ?? 'text');
  if (!FORMATS.includes(format)) format = 'text';

  const interval = normalizeInterval(input.interval ?? existing?.interval ?? 86400);
  const description = String(input.description ?? existing?.description ?? '').slice(0, 500);
  const content = String(input.content ?? existing?.content ?? '');
  const accessToken = String(input.accessToken ?? existing?.accessToken ?? '').trim();
  const enabled = input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);

  if (accessToken && accessToken.length < 6) {
    errors.push('访问密钥至少需要 6 个字符');
  }
  if (content.length > 4 * 1024 * 1024) {
    errors.push('内容不能超过 4 MB');
  }

  if (kind === 'tvbox_json' && content.trim()) {
    try {
      const parsed = JSON.parse(content);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('影视仓配置必须是一个 JSON 对象');
      } else {
        if (parsed.sites !== undefined && !Array.isArray(parsed.sites)) {
          errors.push('sites 字段必须是数组');
        }
        if (parsed.lives !== undefined && !Array.isArray(parsed.lives)) {
          errors.push('lives 字段必须是数组');
        }
        if (!parsed.sites && !parsed.lives) {
          warnings.push('配置中既没有 sites 也没有 lives，影视仓可能无法加载任何内容');
        }
        if (Array.isArray(parsed.sites)) {
          parsed.sites.forEach((site, i) => {
            if (!site || typeof site !== 'object') {
              warnings.push(`sites[${i}] 不是对象`);
              return;
            }
            if (!site.name) warnings.push(`sites[${i}] 缺少 name`);
            if (!site.api) warnings.push(`sites[${i}] 缺少 api`);
            if (!site.key) warnings.push(`sites[${i}] 缺少 key`);
          });
        }
      }
    } catch (err) {
      errors.push(`JSON 解析失败：${err.message}`);
    }
  }

  if (kind === 'mihomo_rules') {
    const lines = splitLines(content);
    const ruleLines = lines.filter((line) => {
      const t = line.trim();
      return t && !t.startsWith('#') && !t.startsWith('//') && !t.startsWith(';');
    });
    if (behavior === 'classical') {
      const suspicious = ruleLines.filter((line) => !line.includes(','));
      if (suspicious.length > 0) {
        warnings.push(`有 ${suspicious.length} 行不是完整的 classical 规则（缺少英文逗号）`);
      }
    }
    if (format === 'yaml' && content.trimStart().startsWith('payload:')) {
      warnings.push('内容看起来已是 YAML payload；规则集内容应逐行填写，由系统转换输出');
    }
  }

  return {
    errors,
    warnings,
    value: {
      slug,
      name,
      kind,
      behavior,
      format,
      interval,
      description,
      content,
      accessToken,
      enabled,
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

  if (resource.kind === 'mihomo_rules') {
    stats.entries = lines.filter(isRuleLine).length;
  } else if (resource.kind === 'tvbox_json') {
    try {
      const parsed = JSON.parse(content || '{}');
      stats.sites = Array.isArray(parsed.sites) ? parsed.sites.length : 0;
      stats.lives = Array.isArray(parsed.lives) ? parsed.lives.length : 0;
      stats.entries = stats.sites + stats.lives;
    } catch {
      stats.entries = 0;
    }
  } else {
    stats.entries = lines.filter((line) => line.trim()).length;
  }

  return stats;
}

/** 生成对外发布的内容，按 kind / format 转换。 */
export function renderPublicContent(resource) {
  if (resource.kind === 'mihomo_rules') {
    if (resource.format === 'yaml') {
      const rules = splitLines(resource.content)
        .filter(isRuleLine)
        .map((line) => line.trim());
      const body = rules.map((line) => `  - ${JSON.stringify(line)}`).join('\n');
      return {
        body: `payload:\n${body}${rules.length ? '\n' : ''}`,
        contentType: 'text/yaml; charset=utf-8',
      };
    }
    let text = String(resource.content).replace(/\r\n?/g, '\n');
    if (text && !text.endsWith('\n')) text += '\n';
    return { body: text, contentType: 'text/plain; charset=utf-8' };
  }

  if (resource.kind === 'tvbox_json') {
    return {
      body: resource.content || '',
      contentType: 'application/json; charset=utf-8',
    };
  }

  return { body: resource.content || '', contentType: 'text/plain; charset=utf-8' };
}

export function uniqueSlug(base) {
  let slug = base || 'config';
  if (!isValidSlug(slug)) slug = 'config';
  let candidate = slug;
  let i = 2;
  while (findResourceBySlug(candidate)) {
    candidate = `${slug}-${i}`;
    i += 1;
    if (i > 999) return `config-${Date.now().toString(36)}`;
  }
  return candidate;
}

export const KIND_TEMPLATES = {
  mihomo_rules: `# Nikki / mihomo 规则集
# 每行一条规则，以 # 开头的是注释
# 示例：
# DOMAIN-SUFFIX,google.com,PROXY
# DOMAIN-KEYWORD,netflix,PROXY
# IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
`,
  tvbox_json: `{
  "sites": [
    {
      "key": "example",
      "name": "示例站点",
      "type": 3,
      "api": "https://example.com/api.php/provide/vod",
      "searchable": 1,
      "quickSearch": 1,
      "filterable": 1
    }
  ],
  "lives": [],
  "spider": "",
  "wallpaper": ""
}
`,
  raw: '',
};

/** 提供给 AI 的当前资源上下文（超长时截断）。 */
export function buildResourceContext(resource, content, maxChars = 60000) {
  if (!resource) {
    return '当前没有打开任何资源。本次对话用于创建新配置。';
  }
  const info = KIND_INFO[resource.kind] || { label: resource.kind };
  const meta = [
    `名称：${resource.name}`,
    `标识（slug）：${resource.slug}`,
    `类型：${resource.kind}（${info.label}）`,
  ];
  if (resource.kind === 'mihomo_rules') {
    meta.push(`behavior：${resource.behavior}`, `输出格式：${resource.format}`);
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
