/*
 * B3b aggregates 公开链接生成（A17）：唯一返回含 token 完整 URL 的入口。
 * 公开路径格式与 2.x 保持一致；只读、不写库；token 只允许出现在响应体。
 */
import { HttpError } from '../../../infra/errors.js';
import { normalizeRuleType } from '../../legado/rules/index.js';
import { sha1Text } from '../../b3c/hash.js';
import { subscriptionMemberName } from '../subscription-id.js';
import {
  fullConfigClientLabel,
  fullConfigTemplatesFromConfig,
  isFullConfigClient,
  parseFullConfigTemplateUrl,
} from './full-config.js';
import type { FullConfigClient } from './full-config.js';

export interface AggregateFormat {
  id: string;
  label: string;
  target: string;
  ext: string;
  contentType: string;
  aggregate: boolean;
  description: string;
}

export type LinkOptionKey = 'includeUnsupportedProxy' | 'prettyYaml' | 'noFlow';

export interface LinkOptions {
  [key: string]: boolean | undefined;
  includeUnsupportedProxy?: boolean;
  prettyYaml?: boolean;
  noFlow?: boolean;
}

export interface LinkOptionsInput {
  format?: unknown;
  full?: unknown;
  includeUnsupportedProxy?: unknown;
  prettyYaml?: unknown;
  noFlow?: unknown;
}

export interface AggregateLinkInput {
  id?: unknown;
  slug?: unknown;
  kind?: unknown;
  name?: unknown;
  collection?: string;
  config?: Record<string, unknown> | null;
  accessToken?: unknown;
}

export interface AggregateLinkResult {
  url: string;
  publicPath: string;
  kind: unknown;
  format?: { id: string; label: string };
  hasAccessToken: boolean;
}

export const AGGREGATE_FORMAT_LIST: ReadonlyArray<AggregateFormat> = Object.freeze([
  {
    id: 'json',
    label: 'Plain JSON',
    target: 'JSON',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    aggregate: false,
    description: '节点对象数组，便于自行处理',
  },
  {
    id: 'stash',
    label: 'Stash',
    target: 'Stash',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    aggregate: false,
    description: 'Stash 配置',
  },
  {
    id: 'mihomo',
    label: 'Clash.Meta (mihomo)',
    target: 'ClashMeta',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    aggregate: false,
    description: 'Clash.Meta / mihomo 配置',
  },
  {
    id: 'surfboard',
    label: 'Surfboard',
    target: 'Surfboard',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Surfboard 配置',
  },
  {
    id: 'surge',
    label: 'Surge',
    target: 'Surge',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Surge 配置',
  },
  {
    id: 'surgemac',
    label: 'SurgeMac',
    target: 'SurgeMac',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'SurgeMac 配置，必要时由 mihomo 接管不支持的协议',
  },
  {
    id: 'loon',
    label: 'Loon',
    target: 'Loon',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Loon 配置',
  },
  {
    id: 'egern',
    label: 'Egern',
    target: 'Egern',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    aggregate: false,
    description: 'Egern 配置',
  },
  {
    id: 'shadowrocket',
    label: 'Shadowrocket',
    // Shadowrocket 订阅形态是 Base64 URI 列表；引擎 V2Ray target 与其一致。
    target: 'V2Ray',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Base64 URI 列表',
  },
  {
    id: 'quantumultx',
    label: 'QX (Quantumult X)',
    target: 'QuantumultX',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Quantumult X 配置',
  },
  {
    id: 'singbox',
    label: 'sing-box',
    target: 'singbox',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    aggregate: false,
    description: 'sing-box 配置',
  },
  {
    id: 'v2ray',
    label: 'V2Ray',
    target: 'V2Ray',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Base64 编码的节点 URI 列表',
  },
  {
    id: 'uri',
    label: 'V2Ray URI',
    target: 'URI',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: '逐行节点 URI',
  },
  {
    id: 'default',
    label: '通用订阅',
    target: '',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: true,
    description: 'Sub-Store 默认输出，通常为 Base64 节点列表',
  },
]);

const FORMAT_BY_ID = new Map<string, AggregateFormat>(
  AGGREGATE_FORMAT_LIST.map((format): [string, AggregateFormat] => [format.id, format]),
);
const FORMAT_ALIASES = new Map<string, string>([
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

function formatKey(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '');
}

export function resolveAggregateFormat(value: unknown): AggregateFormat | null {
  const key = formatKey(value);
  const id = FORMAT_ALIASES.get(key) || key;
  return FORMAT_BY_ID.get(id) || null;
}

export function getFormats() {
  return AGGREGATE_FORMAT_LIST.map((format) => ({
    id: format.id,
    label: format.label,
    ext: format.ext,
    contentType: format.contentType,
    aggregate: Boolean(format.aggregate),
    description: format.description || '订阅引擎原样输出',
  }));
}

/** 聚合的公开路径（不改既有公开路由格式）。 */
export function legacyAggregatePath(aggregate: AggregateLinkInput): string {
  if (aggregate?.kind === 'profile') return `/profile/${aggregate?.slug || ''}`;
  if (aggregate?.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate?.config?.ruleType);
    if (ruleType === 'replace') return `/rules/replacerule/${aggregate.slug}`;
    if (ruleType === 'toc') return `/rules/tocrule/${aggregate.slug}`;
    return `/rules/proxy/${aggregate.slug}`;
  }
  if (aggregate?.kind === 'tvbox') return `/tvbox/${aggregate.slug}`;
  if (aggregate?.kind === 'book_source') return `/booksource/${aggregate.slug}`;
  if (aggregate?.kind === 'ai') return `/ai/${aggregate.slug}`;
  if (aggregate?.kind === 'file') {
    if (aggregate.config?.format === 'opml') return `/opml/${aggregate.slug}`;
    if (aggregate.config?.format === 'raw') return `/raw/${aggregate.slug}`;
    return '';
  }
  return `/sub/${aggregate?.slug || ''}`;
}

function withToken(path: string, token: string | null | undefined): string {
  if (!token) return path;
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}token=${encodeURIComponent(token)}`;
}

function readOptions(
  input: LinkOptionsInput,
  kind: unknown,
): { format: AggregateFormat; options: LinkOptions } {
  const keys: LinkOptionKey[] = ['includeUnsupportedProxy', 'prettyYaml', 'noFlow'];
  const providedFormat = input?.format;
  const hasOptions = keys.some((key) => input?.[key] !== undefined);
  if (kind !== 'substore' && (providedFormat !== undefined || hasOptions)) {
    throw new HttpError(422, '只有订阅聚合支持格式选项', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.format', message: '只有订阅聚合支持格式选项' }],
    });
  }
  const options: LinkOptions = {};
  for (const key of keys) {
    const value = input?.[key];
    if (value === undefined) {
      options[key] = false;
      continue;
    }
    if (typeof value !== 'boolean') {
      throw new HttpError(422, '订阅格式选项必须是布尔值', {
        code: 'validation_failed',
        fieldErrors: [{ path: `body.${key}`, message: '只接受 true 或 false' }],
      });
    }
    options[key] = value;
  }
  let format = resolveAggregateFormat(providedFormat === undefined ? 'mihomo' : providedFormat);
  if (!format) {
    throw new HttpError(422, '不支持的订阅格式', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.format', message: '不支持的订阅格式' }],
    });
  }
  if (kind === 'substore' && providedFormat === undefined) {
    const defaultFormat = resolveAggregateFormat('mihomo');
    if (defaultFormat) format = defaultFormat;
  }
  return { format, options };
}

function subscriptionPath(
  aggregate: AggregateLinkInput,
  format: AggregateFormat,
  options: LinkOptions,
): string {
  const slug = String(aggregate.slug || '');
  const query: string[] = [];
  if (format.id === 'mihomo') {
    for (const key of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
      if (options[key]) query.push(`${key}=true`);
    }
    const path = `/sub/${slug}`;
    return query.length ? `${path}?${query.join('&')}` : path;
  }
  query.push(`target=${encodeURIComponent(format.id)}`);
  for (const key of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
    if (options[key]) query.push(`${key}=true`);
  }
  return `/sub/${slug}?${query.join('&')}`;
}

function fullConfigLinkError(path: string, message: string): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

function assertFullConfigLinkInput(input: LinkOptionsInput, kind: unknown): FullConfigClient {
  if (kind !== 'substore') throw fullConfigLinkError('body.full', '只有订阅聚合支持完整配置链接');
  if (
    ['format', 'includeUnsupportedProxy', 'prettyYaml', 'noFlow'].some(
      (key) => (input as Record<string, unknown>)[key] !== undefined,
    )
  ) {
    throw fullConfigLinkError('body.full', '完整配置链接不能同时指定格式选项');
  }
  if (!isFullConfigClient(input.full)) {
    throw fullConfigLinkError('body.full', '不支持的完整配置客户端');
  }
  return input.full;
}

function buildFullConfigLink(
  aggregate: AggregateLinkInput,
  input: LinkOptionsInput,
  baseUrl: unknown,
  token: string,
): AggregateLinkResult {
  const client = assertFullConfigLinkInput(input, aggregate.kind);
  const template = fullConfigTemplatesFromConfig(aggregate.config)[client];
  if (!template || !parseFullConfigTemplateUrl(template).ok) {
    throw fullConfigLinkError('body.full', '该客户端未配置完整配置模板');
  }
  const publicPath = `/sub/${String(aggregate.slug || '')}?full=1&target=${client}`;
  return {
    url: withToken(`${baseUrl}${publicPath}`, token),
    publicPath,
    kind: aggregate.kind,
    format: { id: client, label: fullConfigClientLabel(client) },
    hasAccessToken: Boolean(token),
  };
}

/**
 * 生成完整公开链接。profile/ai 缺 token → 409 access_token_required；
 * file 配置损坏 → 409 aggregate_not_publishable；links 的 full 仅支持 substore 且客户端已配置模板。
 * 只读，不修改 revision。
 */
export function buildAggregateLink({
  baseUrl = '',
  aggregate,
  input = {},
}: {
  baseUrl?: unknown;
  aggregate?: AggregateLinkInput | null;
  input?: LinkOptionsInput;
} = {}): AggregateLinkResult {
  if (!aggregate) throw new HttpError(404, '聚合配置不存在', { code: 'not_found' });
  const kind = aggregate.kind;
  const token = String(aggregate.accessToken || '');
  if (input?.full !== undefined) return buildFullConfigLink(aggregate, input, baseUrl, token);
  if ((kind === 'profile' || kind === 'ai') && !token) {
    throw new HttpError(409, '该聚合缺少访问密钥，请先设置 accessToken', {
      code: 'access_token_required',
    });
  }

  if (kind === 'substore') {
    const { format, options } = readOptions(input, kind);
    const publicPath = subscriptionPath(aggregate, format, options);
    return {
      url: withToken(`${baseUrl}${publicPath}`, token),
      publicPath,
      kind,
      format: { id: format.id, label: format.label },
      hasAccessToken: Boolean(token),
    };
  }

  readOptions(input, kind);
  const publicPath = legacyAggregatePath(aggregate);
  if (!publicPath) {
    throw new HttpError(409, '该聚合配置不完整，无法发布', {
      code: 'aggregate_not_publishable',
    });
  }
  return {
    url: withToken(`${baseUrl}${publicPath}`, token),
    publicPath,
    kind,
    hasAccessToken: Boolean(token),
  };
}

/** 下载文件名：只保留安全字符，回退 `profile`。 */
export function safeDownloadName(slug: unknown): string {
  const safe = String(slug || '')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .slice(0, 56);
  return safe || 'profile';
}

export interface ProfileConfigLike {
  subscriptions?: { length?: number } | null;
  rules?: { length?: number } | null;
  groups?: { length?: number } | null;
  settings?: object | null;
  final?: unknown;
  [key: string]: unknown;
}

function versionOwnText(value: unknown, key: string): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, key)) return '';
  const field = record[key];
  return typeof field === 'string' ? field.trim() : '';
}

function versionOwnNumber(value: unknown, key: string, fallback: number): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, key)) return fallback;
  return Number(record[key]) || fallback;
}

export function profileVersionText(config: ProfileConfigLike | null | undefined): string {
  const raw: ProfileConfigLike =
    config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const safe = {
    subscriptions: Array.isArray(raw.subscriptions)
      ? raw.subscriptions.map((item) => ({
          name: subscriptionMemberName(item),
          interval: versionOwnNumber(item, 'interval', 3600),
        }))
      : [],
    rules: Array.isArray(raw.rules)
      ? raw.rules.map((item) => ({
          type: versionOwnText(item, 'type') === 'aggregate' ? 'aggregate' : 'resource',
          id: versionOwnNumber(item, 'id', 0),
          name: subscriptionMemberName(item),
          interval: versionOwnNumber(item, 'interval', 86400),
        }))
      : [],
    groups: Array.isArray(raw.groups)
      ? raw.groups.map((group) => ({
          name: subscriptionMemberName(group),
          type: versionOwnText(group, 'type') || 'select',
          builtin:
            Boolean(group && typeof group === 'object' && !Array.isArray(group)) &&
            Boolean((group as { builtin?: unknown }).builtin),
          members: Array.isArray(group?.members)
            ? group.members.map((member: { type?: unknown; name?: unknown } | null) => ({
                type: versionOwnText(member, 'type'),
                name: subscriptionMemberName(member),
              }))
            : [],
          testUrl: versionOwnText(group, 'testUrl'),
          interval: versionOwnNumber(group, 'interval', 300),
        }))
      : [],
    settings: { ...(raw.settings || {}) },
    final: versionOwnText(raw, 'final') || 'DIRECT',
  };
  return `${JSON.stringify(safe, null, 2)}\n`;
}

export function profileVersionHash(config: ProfileConfigLike | null | undefined): string {
  return sha1Text(profileVersionText(config));
}

export function summarizeProfileVersion(
  previousConfig: ProfileConfigLike | null | undefined,
  nextConfig: ProfileConfigLike | null | undefined,
) {
  const changed: string[] = [];
  for (const key of ['subscriptions', 'rules', 'groups', 'settings', 'final']) {
    if (JSON.stringify(previousConfig?.[key]) !== JSON.stringify(nextConfig?.[key]))
      changed.push(key);
  }
  return {
    subscriptions: nextConfig?.subscriptions?.length || 0,
    rules: nextConfig?.rules?.length || 0,
    groups: nextConfig?.groups?.length || 0,
    changed,
  };
}
