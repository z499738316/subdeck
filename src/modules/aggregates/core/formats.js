// 聚合公开路径与订阅格式（S6-6b-1 自 src/aggregates.js 搬入）。
import { normalizeRuleType } from '../../../legado-rules.js';
import { AGGREGATE_FORMATS } from './shared-deps.js';

export function aggregatePublicPath(aggregate) {
  if (aggregate?.kind === 'profile') return `/profile/${aggregate?.slug || ''}.yaml`;
  if (aggregate?.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate?.config?.ruleType);
    if (ruleType === 'replace') return `/rules/replacerule/${aggregate.slug}.json`;
    if (ruleType === 'toc') return `/rules/tocrule/${aggregate.slug}.json`;
    return `/rules/proxy/${aggregate.slug}.list`;
  }
  if (aggregate?.kind === 'tvbox') return `/tvbox/${aggregate.slug}.json`;
  if (aggregate?.kind === 'book_source') return `/booksource/${aggregate.slug}.json`;
  if (aggregate?.kind === 'ai') return `/cc/${aggregate.slug}`;
  if (aggregate?.kind === 'file') {
    if (aggregate.config?.format === 'opml') return `/opml/${aggregate.slug}.xml`;
    if (aggregate.config?.format === 'raw') return `/raw/${aggregate.slug}.txt`;
    // 已存格式损坏时不下发可命中的路径（fail-closed：公开路由按路径校验格式 → 404）。
    return '';
  }
  return `/sub/${aggregate?.slug || ''}.yaml`;
}

const AGGREGATE_FORMAT_BY_ID = new Map(AGGREGATE_FORMATS.map((format) => [format.id, format]));

const AGGREGATE_FORMAT_ALIASES = new Map([
  ['', 'mihomo'],
  ['default', 'default'],
  ['base64', 'default'],
  ['general', 'default'],
  ['通用', 'default'],
  ['通用订阅', 'default'],
  ['mihomo', 'mihomo'],
  ['meta', 'mihomo'],
  ['clash', 'mihomo'],
  ['clashmeta', 'mihomo'],
  ['stash', 'stash'],
  ['egern', 'egern'],
  ['surfboard', 'surfboard'],
  ['surge', 'surge'],
  ['surgemac', 'surgemac'],
  ['loon', 'loon'],
  ['shadowrocket', 'shadowrocket'],
  ['quantumultx', 'quantumultx'],
  ['qx', 'quantumultx'],
  ['singbox', 'singbox'],
  ['v2', 'v2ray'],
  ['v2ray', 'v2ray'],
  ['uri', 'uri'],
  ['json', 'json'],
]);

function formatKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '');
}

export function resolveAggregateFormat(value) {
  const key = formatKey(value);
  const id = AGGREGATE_FORMAT_ALIASES.get(key) || key;
  return AGGREGATE_FORMAT_BY_ID.get(id) || null;
}

export function getAggregateFormats() {
  return AGGREGATE_FORMATS.map((format) => ({
    id: format.id,
    label: format.label,
    ext: format.ext,
    contentType: format.contentType,
    aggregate: Boolean(format.aggregate),
    description: format.description || '订阅引擎原样输出',
  }));
}
