import {
  db,
  findResourceById,
} from './db.js';
import { HttpError } from './errors.js';
import { isValidSlug, KIND_INFO, normalizeInterval } from './resources.js';
import { fetchCollectionProxies } from './substore.js';

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

export const AGGREGATE_GROUPS = {
  proxy: '🚀 节点选择',
  auto: '♻️ 自动选择',
  direct: '🎯 全球直连',
  match: '🐟 漏网之鱼',
};

export const AGGREGATE_POLICIES = [
  AGGREGATE_GROUPS.proxy,
  AGGREGATE_GROUPS.auto,
  AGGREGATE_GROUPS.direct,
  'DIRECT',
  'REJECT',
];

export const DEFAULT_AGGREGATE_OPTIONS = {
  mixedPort: 7890,
  allowLan: false,
  ipv6: true,
  dns: 'fake-ip',
};

const RESERVED_NODE_NAMES = new Set([
  ...Object.values(AGGREGATE_GROUPS),
  'DIRECT',
  'REJECT',
  'GLOBAL',
  'PASS',
]);

const MEMORY_TTL = 30 * 1000;
const memory = new Map();
const inflight = new Map();

/* ------------------------------------------------------------------ */
/* 数据行                                                              */
/* ------------------------------------------------------------------ */

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function rowToAggregate(row) {
  if (!row) return null;
  const ruleIdsRaw = parseJson(row.rule_ids, []);
  const policiesRaw = parseJson(row.rule_policies, {});
  const optionsRaw = parseJson(row.options, {});
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    collection: row.collection,
    ruleIds: Array.isArray(ruleIdsRaw) ? ruleIdsRaw.map(Number).filter((n) => n > 0) : [],
    rulePolicies:
      policiesRaw && typeof policiesRaw === 'object' && !Array.isArray(policiesRaw)
        ? policiesRaw
        : {},
    options: {
      ...DEFAULT_AGGREGATE_OPTIONS,
      ...(optionsRaw && typeof optionsRaw === 'object' && !Array.isArray(optionsRaw) ? optionsRaw : {}),
    },
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    cachedContent: row.cached_content || '',
    cachedAt: row.cached_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializeAggregate(aggregate) {
  const { cachedContent, ...rest } = aggregate;
  return {
    ...rest,
    publicPath: `/sub/${aggregate.slug}.yaml`,
    ruleCount: aggregate.ruleIds.length,
    cachedBytes: cachedContent ? Buffer.byteLength(cachedContent, 'utf8') : 0,
  };
}

export function listAggregates() {
  return db
    .prepare('SELECT * FROM aggregates ORDER BY updated_at DESC, id DESC')
    .all()
    .map(rowToAggregate);
}

export function findAggregateById(id) {
  return rowToAggregate(db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)));
}

export function findAggregateBySlug(slug) {
  return rowToAggregate(db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(String(slug)));
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

export function normalizeAggregateInput(input = {}, existing = null) {
  const errors = [];
  const warnings = [];

  const name = String(input.name ?? existing?.name ?? '').trim();
  const slug = String(input.slug ?? existing?.slug ?? '').trim();
  const collection = String(input.collection ?? existing?.collection ?? '').trim();
  const enabled =
    input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);
  const accessToken = String(input.accessToken ?? existing?.accessToken ?? '').trim();

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');
  if (!isValidSlug(slug)) {
    errors.push('标识（slug）只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符');
  }
  if (!collection) errors.push('请选择 Sub-Store 组合订阅');
  if (collection.length > 200) errors.push('组合订阅名称过长');
  if (accessToken && accessToken.length < 6) errors.push('访问密钥至少需要 6 个字符');

  const rawRuleIds = input.ruleIds ?? existing?.ruleIds ?? [];
  if (!Array.isArray(rawRuleIds)) errors.push('规则集列表格式不正确');
  const ruleIds = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawRuleIds) ? rawRuleIds : []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = findResourceById(id);
    if (!resource) {
      warnings.push(`规则集 #${id} 不存在，已忽略`);
      continue;
    }
    if (resource.kind !== 'mihomo_rules') {
      warnings.push(`「${resource.name}」不是 Nikki 规则集，已忽略`);
      continue;
    }
    ruleIds.push(id);
  }

  const rawPolicies = input.rulePolicies ?? existing?.rulePolicies ?? {};
  if (rawPolicies && (typeof rawPolicies !== 'object' || Array.isArray(rawPolicies))) {
    errors.push('规则策略格式不正确');
  }
  const rulePolicies = {};
  for (const id of ruleIds) {
    const candidate = String(
      (rawPolicies && !Array.isArray(rawPolicies) ? rawPolicies[String(id)] : '') ||
        AGGREGATE_GROUPS.proxy
    ).trim();
    rulePolicies[String(id)] = AGGREGATE_POLICIES.includes(candidate)
      ? candidate
      : AGGREGATE_GROUPS.proxy;
  }
  if (!ruleIds.length) {
    warnings.push('未选择规则集，生成的配置只包含节点与 MATCH 兜底规则');
  }

  const rawOptions = input.options ?? existing?.options ?? {};
  const sourceOptions =
    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {};
  const mixedPortRaw = Number(sourceOptions.mixedPort ?? DEFAULT_AGGREGATE_OPTIONS.mixedPort);
  const mixedPort =
    Number.isInteger(mixedPortRaw) && mixedPortRaw >= 1 && mixedPortRaw <= 65535
      ? mixedPortRaw
      : DEFAULT_AGGREGATE_OPTIONS.mixedPort;
  if (
    sourceOptions.mixedPort !== undefined &&
    (!Number.isInteger(mixedPortRaw) || mixedPortRaw < 1 || mixedPortRaw > 65535)
  ) {
    warnings.push('混合端口不合法，已使用 7890');
  }
  const options = {
    mixedPort,
    allowLan:
      sourceOptions.allowLan === undefined
        ? DEFAULT_AGGREGATE_OPTIONS.allowLan
        : Boolean(sourceOptions.allowLan),
    ipv6:
      sourceOptions.ipv6 === undefined
        ? DEFAULT_AGGREGATE_OPTIONS.ipv6
        : Boolean(sourceOptions.ipv6),
    dns: sourceOptions.dns === 'system' ? 'system' : 'fake-ip',
  };

  return {
    errors,
    warnings,
    value: {
      slug,
      name,
      collection,
      ruleIds,
      rulePolicies,
      options,
      accessToken,
      enabled,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 配置生成                                                            */
/* ------------------------------------------------------------------ */

function quote(value) {
  return JSON.stringify(String(value ?? ''));
}

function comment(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ');
}

function sanitizeProviderName(value) {
  const name = String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+/, '');
  return name || 'rules';
}

function uniqueNodeName(original, used) {
  let base = String(original || '').trim();
  if (!base) return '';
  if (RESERVED_NODE_NAMES.has(base)) base = `${base} (节点)`;
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${base} ${index}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function pushGroup(lines, name, type, proxies, extra = []) {
  lines.push(`  - name: ${quote(name)}`);
  lines.push(`    type: ${type}`);
  for (const line of extra) lines.push(`    ${line}`);
  lines.push('    proxies:');
  for (const proxyName of proxies) lines.push(`      - ${quote(proxyName)}`);
}

export async function generateAggregateConfig(aggregate) {
  const proxies = await fetchCollectionProxies(aggregate.collection);
  if (!proxies.length) {
    throw new HttpError(502, `组合订阅「${aggregate.collection}」中没有可用节点`);
  }

  const usedNames = new Set();
  const nodes = [];
  for (const rawProxy of proxies) {
    const proxy = { ...rawProxy };
    for (const key of Object.keys(proxy)) {
      if (key.startsWith('_')) delete proxy[key];
    }
    const finalName = uniqueNodeName(proxy.name, usedNames);
    if (!finalName) continue;
    proxy.name = finalName;
    nodes.push(proxy);
  }
  if (!nodes.length) {
    throw new HttpError(502, `组合订阅「${aggregate.collection}」中没有可用节点`);
  }

  const nodeNames = nodes.map((node) => node.name);
  const options = { ...DEFAULT_AGGREGATE_OPTIONS, ...(aggregate.options || {}) };
  const lines = [];
  lines.push('# ConfigDeck 聚合配置');
  lines.push(`# 节点来源：Sub-Store 组合订阅「${comment(aggregate.collection)}」`);
  lines.push(`# 节点数量：${nodes.length}`);
  lines.push('# 由 ConfigDeck 自动生成，请勿手动修改');
  lines.push('');
  lines.push(`mixed-port: ${options.mixedPort}`);
  lines.push(`allow-lan: ${Boolean(options.allowLan)}`);
  lines.push('mode: rule');
  lines.push('log-level: info');
  lines.push(`ipv6: ${Boolean(options.ipv6)}`);
  if (options.dns === 'fake-ip') {
    lines.push('');
    lines.push('dns:');
    lines.push('  enable: true');
    lines.push('  ipv6: false');
    lines.push('  enhanced-mode: fake-ip');
    lines.push('  fake-ip-range: 198.18.0.1/16');
    lines.push('  fake-ip-filter:');
    lines.push('    - "*.lan"');
    lines.push('    - "*.local"');
    lines.push('  nameserver:');
    lines.push('    - "223.5.5.5"');
    lines.push('    - "119.29.29.29"');
    lines.push('  fallback:');
    lines.push('    - "https://1.1.1.1/dns-query"');
    lines.push('    - "https://8.8.8.8/dns-query"');
  }
  lines.push('');
  lines.push('proxies:');
  for (const node of nodes) lines.push(`  - ${JSON.stringify(node)}`);
  lines.push('');
  lines.push('proxy-groups:');
  pushGroup(
    lines,
    AGGREGATE_GROUPS.proxy,
    'select',
    [AGGREGATE_GROUPS.auto, 'DIRECT', ...nodeNames]
  );
  pushGroup(lines, AGGREGATE_GROUPS.auto, 'url-test', nodeNames, [
    `url: "http://www.gstatic.com/generate_204"`,
    'interval: 300',
    'tolerance: 50',
    'lazy: true',
  ]);
  pushGroup(lines, AGGREGATE_GROUPS.direct, 'select', ['DIRECT', AGGREGATE_GROUPS.proxy]);
  pushGroup(lines, AGGREGATE_GROUPS.match, 'select', [AGGREGATE_GROUPS.proxy, 'DIRECT']);

  const providerLines = [];
  const ruleLines = [];
  const usedProviders = new Set();
  const skipped = [];
  let providerCount = 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (!resource || resource.kind !== 'mihomo_rules') continue;
    if (!resource.enabled) {
      skipped.push(resource.name);
      continue;
    }

    let providerName = sanitizeProviderName(`rules_${resource.slug}`);
    let suffix = 2;
    while (usedProviders.has(providerName)) {
      providerName = sanitizeProviderName(`rules_${resource.slug}_${suffix}`);
      suffix += 1;
    }
    usedProviders.add(providerName);

    const tokenQuery = resource.accessToken
      ? `?token=${encodeURIComponent(resource.accessToken)}`
      : '';
    const publicPath =
      KIND_INFO.mihomo_rules?.publicPath(resource) || `/rules/${resource.slug}.list`;
    const url = `{{BASE}}${publicPath}${tokenQuery}`;
    const behavior = ['classical', 'domain', 'ipcidr'].includes(resource.behavior)
      ? resource.behavior
      : 'classical';
    const format = resource.format === 'yaml' ? 'yaml' : 'text';
    const policy = AGGREGATE_POLICIES.includes(aggregate.rulePolicies?.[String(id)])
      ? aggregate.rulePolicies[String(id)]
      : AGGREGATE_GROUPS.proxy;

    providerLines.push(`  ${quote(providerName)}:`);
    providerLines.push('    type: http');
    providerLines.push(`    behavior: ${behavior}`);
    providerLines.push(`    format: ${format}`);
    providerLines.push(`    url: ${quote(url)}`);
    providerLines.push(`    interval: ${normalizeInterval(resource.interval)}`);
    providerLines.push(`    path: ${quote(`./rules/${providerName}.yaml`)}`);
    ruleLines.push(`RULE-SET,${providerName},${policy}`);
    providerCount += 1;
  }

  if (skipped.length) {
    lines.push('');
    for (const name of skipped) {
      lines.push(`# 规则集「${comment(name)}」未发布，已跳过`);
    }
  }

  if (providerLines.length) {
    lines.push('');
    lines.push('rule-providers:');
    lines.push(...providerLines);
  }

  lines.push('');
  lines.push('rules:');
  for (const rule of ruleLines) lines.push(`  - ${quote(rule)}`);
  lines.push(`  - ${quote(`MATCH,${AGGREGATE_GROUPS.match}`)}`);
  lines.push('');

  return {
    content: lines.join('\n'),
    stats: {
      proxies: nodes.length,
      providers: providerCount,
      rules: ruleLines.length + 1,
      skipped: skipped.length,
    },
  };
}

export function renderAggregateContent(content, baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return String(content || '').replaceAll('{{BASE}}', () => base);
}

export async function previewAggregateConfig(input, baseUrl) {
  const { errors, warnings, value } = normalizeAggregateInput(input);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  const generated = await generateAggregateConfig(value);
  return {
    content: renderAggregateContent(generated.content, baseUrl),
    stats: generated.stats,
    warnings,
  };
}

/**
 * 生成对外配置。优先实时向 Sub-Store 取节点，失败时回退到最近一次成功缓存。
 */
export async function buildAggregateBody(aggregate, baseUrl) {
  const id = aggregate.id;
  const now = Date.now();
  const hit = memory.get(id);
  if (hit && hit.revision === aggregate.revision && now - hit.at < MEMORY_TTL) {
    return {
      content: renderAggregateContent(hit.content, baseUrl),
      cachedAt: hit.cachedAt,
      stale: false,
    };
  }

  let task = inflight.get(id);
  if (!task) {
    task = (async () => {
      try {
        const generated = await generateAggregateConfig(aggregate);
        const cachedAt =
          generated.content === aggregate.cachedContent && aggregate.cachedAt
            ? aggregate.cachedAt
            : new Date().toISOString();
        if (generated.content !== aggregate.cachedContent) {
          db.prepare('UPDATE aggregates SET cached_content = ?, cached_at = ? WHERE id = ?').run(
            generated.content,
            cachedAt,
            id
          );
        }
        const entry = {
          revision: aggregate.revision,
          at: Date.now(),
          content: generated.content,
          cachedAt,
        };
        memory.set(id, entry);
        return entry;
      } finally {
        inflight.delete(id);
      }
    })();
    inflight.set(id, task);
  }

  try {
    const entry = await task;
    return {
      content: renderAggregateContent(entry.content, baseUrl),
      cachedAt: entry.cachedAt,
      stale: false,
    };
  } catch (err) {
    if (aggregate.cachedContent) {
      return {
        content: renderAggregateContent(aggregate.cachedContent, baseUrl),
        cachedAt: aggregate.cachedAt || aggregate.updatedAt,
        stale: true,
        error: err,
      };
    }
    throw err;
  }
}

export function invalidateAggregateCache(id) {
  const numeric = Number(id);
  memory.delete(numeric);
  inflight.delete(numeric);
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

export function insertAggregate(value) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, collection, rule_ids, rule_policies, options, access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      value.slug,
      value.name,
      value.collection,
      JSON.stringify(value.ruleIds),
      JSON.stringify(value.rulePolicies),
      JSON.stringify(value.options),
      value.accessToken || null,
      value.enabled ? 1 : 0,
      now,
      now
    );
  return findAggregateById(result.lastInsertRowid);
}

export function updateAggregate(id, value) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE aggregates SET
      slug = ?, name = ?, collection = ?, rule_ids = ?, rule_policies = ?, options = ?,
      access_token = ?, enabled = ?, revision = revision + 1,
      cached_content = NULL, cached_at = NULL, updated_at = ?
     WHERE id = ?`
  ).run(
    value.slug,
    value.name,
    value.collection,
    JSON.stringify(value.ruleIds),
    JSON.stringify(value.rulePolicies),
    JSON.stringify(value.options),
    value.accessToken || null,
    value.enabled ? 1 : 0,
    now,
    Number(id)
  );
  invalidateAggregateCache(id);
  return findAggregateById(id);
}

export function deleteAggregate(id) {
  invalidateAggregateCache(id);
  return db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id)).changes > 0;
}

export function uniqueAggregateSlug(base) {
  let slug = String(base || 'sub');
  if (!isValidSlug(slug)) slug = 'sub';
  let candidate = slug;
  let index = 2;
  while (findAggregateBySlug(candidate)) {
    candidate = `${slug}-${index}`;
    index += 1;
    if (index > 999) return `sub-${Date.now().toString(36)}`;
  }
  return candidate;
}
