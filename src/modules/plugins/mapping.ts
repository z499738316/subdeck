/*
 * 公开规则输出 → 插件输入显式映射（冻结契约 §4.1.1）。
 * 不从响应头反推、不展开聚合/请求对象；异常映射返回 null（fail-open）。
 */
import { RULE_TYPE_PROXY } from '../legado/rules/index.js';
import type { PluginContentType, PluginFormat, PluginInput, PluginRuleType } from './types.js';

const INTERNAL_TO_PLUGIN_RULE_TYPE: Record<string, PluginRuleType> = {
  proxy: 'proxy',
  replace: 'replacerule',
  toc: 'tocrule',
};

const INTERNAL_FORMAT_TO_PLUGIN_FORMAT: Record<string, PluginFormat> = {
  'sing-box': 'proxy-sing-box',
  adguard: 'proxy-adguard',
  'replacerule-legado': 'replacerule-legado',
  'tocrule-legado': 'tocrule-legado',
};

const ALLOWED_CONTENT_TYPES: Record<PluginFormat, ReadonlyArray<PluginContentType>> = {
  'proxy-list': ['text/plain', 'text/yaml'],
  'proxy-sing-box': ['application/json'],
  'proxy-adguard': ['text/plain'],
  'replacerule-legado': ['application/json'],
  'tocrule-legado': ['application/json'],
};

export function normalizeContentType(value: unknown): PluginContentType | null {
  if (typeof value !== 'string') return null;
  const base = value.split(';')[0].trim().toLowerCase();
  if (base === 'text/plain' || base === 'text/yaml' || base === 'application/json') {
    return base;
  }
  return null;
}

export function isLegalFormatContentType(
  format: PluginFormat,
  contentType: PluginContentType,
): boolean {
  return ALLOWED_CONTENT_TYPES[format].includes(contentType);
}

function pluginFormatForAggregate(ruleType: PluginRuleType): PluginFormat {
  if (ruleType === 'proxy') return 'proxy-list';
  if (ruleType === 'replacerule') return 'replacerule-legado';
  return 'tocrule-legado';
}

export interface RulesAggregateMapInput {
  internalRuleType: unknown;
  contentType: unknown;
  content: string;
}

export function mapRulesAggregateInput(input: RulesAggregateMapInput): PluginInput | null {
  const internal = typeof input.internalRuleType === 'string' ? input.internalRuleType : '';
  const ruleType = INTERNAL_TO_PLUGIN_RULE_TYPE[internal];
  if (!ruleType) return null;
  const contentType = normalizeContentType(input.contentType);
  if (!contentType) return null;
  const format = pluginFormatForAggregate(ruleType);
  if (!isLegalFormatContentType(format, contentType)) return null;
  return { content: input.content, contentType, ruleType, format };
}

export interface ProxyFormatMapInput {
  internalFormat: unknown;
  contentType: unknown;
  content: string;
}

export function mapProxyFormatInput(input: ProxyFormatMapInput): PluginInput | null {
  const internal = typeof input.internalFormat === 'string' ? input.internalFormat : '';
  const format = INTERNAL_FORMAT_TO_PLUGIN_FORMAT[internal];
  if (!format) return null;
  const contentType = normalizeContentType(input.contentType);
  if (!contentType || !isLegalFormatContentType(format, contentType)) return null;
  return { content: input.content, contentType, ruleType: RULE_TYPE_PROXY, format };
}
