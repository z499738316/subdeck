// 资源类型展示/公开路径（S6-6b-1 自 src/resources.js 搬入）。
import { LEGADO_BOOK_SOURCE_KIND } from '../../legado/core/index.js';
import {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  normalizeRuleType,
} from '../../legado/rules/index.js';
import { OPML_KIND } from '../../../shared/opml.js';

/** 公开路径只读取资源标识字段；其余字段不参与，也不进入视图。 */
export interface ResourcePathSource {
  kind?: string;
  slug?: string;
  ruleType?: string;
}

export interface KindInfo {
  label: string;
  short: string;
  theme: string;
  ext: string;
  /** Legado 导入协议前缀；仅规则子类型使用。 */
  importPrefix?: string;
  publicPath: (resource: ResourcePathSource) => string;
}

/**
 * 「规则」资源下的子类型。子类型同样创建后不可变更，因为公开路径不同。
 * importPrefix 对应 Legado 的导入协议（legado://import/<prefix>?src=...）。
 */
export const RULE_TYPE_INFO: Record<string, KindInfo> = {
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

export function resourcePublicPath(resource: ResourcePathSource) {
  if (resource?.kind === 'rules') {
    const info =
      RULE_TYPE_INFO[normalizeRuleType(resource.ruleType)] || RULE_TYPE_INFO[RULE_TYPE_PROXY];
    return info.publicPath(resource);
  }
  const kind = resource?.kind;
  const info = kind === undefined ? undefined : KIND_INFO[kind];
  return info ? info.publicPath(resource) : `/raw/${resource?.slug || ''}.txt`;
}

export const KIND_INFO: Record<string, KindInfo> = {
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
