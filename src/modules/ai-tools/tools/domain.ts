import { HttpError } from '../../../infra/errors.js';
import { parseBookSourceDocument } from '../../legado/core/index.js';
import { parseTvboxJson, validateTvboxConfig } from '../../tvbox/core/index.js';
import { registerDomainPack } from '../domain-packs.js';
import { toolTestLegadoBookSource } from './check/legado-book-source.js';
import { toolTestTvboxSite } from './check/tvbox-site.js';
import { redactSecrets } from './fetch.js';
import { legadoRuleUnsupported } from './html.js';

/** 不带规则字段的静态校验结果（tvbox/legado 两种 kind 共用字段）。 */
type StaticValidateResult = {
  ok: boolean;
  kind: string;
  errors: string[];
  warnings: string[];
  sites?: number;
  lives?: number;
  count?: number;
};

function validateTvboxResourceContent(content: unknown): StaticValidateResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const parsed = parseTvboxJson(content, 'TVBox 配置');
    validateTvboxConfig(parsed, 'TVBox 配置', { allowMultiRepo: true });
    return {
      ok: true,
      kind: 'tvbox_json',
      errors,
      warnings,
      sites: parsed.sites?.length || 0,
      lives: parsed.lives?.length || 0,
    };
  } catch (err) {
    return {
      ok: false,
      kind: 'tvbox_json',
      // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
      errors: [
        err instanceof HttpError
          ? err.message
          : (err as { message?: string } | null | undefined)?.message || '校验失败',
      ],
      warnings,
    };
  }
}

const LEGADO_STATIC_RULE_FIELDS = ['searchUrl', 'exploreUrl', 'loginUrl', 'header', 'headers'];

type UnsupportedRuleHit = { path: string; rule: string };

function collectUnsupportedLegadoRules(item: unknown): UnsupportedRuleHit[] {
  const hits: UnsupportedRuleHit[] = [];
  const visit = (value: unknown, fieldPath: string) => {
    if (typeof value === 'string') {
      if (legadoRuleUnsupported(value)) hits.push({ path: fieldPath, rule: value });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${fieldPath}[${index}]`));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        visit(entry, fieldPath ? `${fieldPath}.${key}` : key);
      }
    }
  };
  for (const [key, value] of Object.entries(item || {})) {
    const isRuleField = /^rule[A-Z]/.test(key) || LEGADO_STATIC_RULE_FIELDS.includes(key);
    if (isRuleField) visit(value, key);
  }
  return hits;
}

function validateLegadoResourceContent(content: unknown): StaticValidateResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const parsed = parseBookSourceDocument(content, '书源合集') as {
      items?: unknown[];
      warnings?: string[];
      errors?: string[];
    };
    warnings.push(...(parsed.warnings || []));
    errors.push(...(parsed.errors || []));
    if (!parsed.items?.length) errors.push('没有解析到任何书源');
    for (const [index, item] of (parsed.items || []).entries()) {
      for (const hit of collectUnsupportedLegadoRules(item)) {
        const rule = redactSecrets(String(hit.rule)).slice(0, 80);
        errors.push(
          `第 ${index + 1} 个书源 ${hit.path} 使用了不支持的规则（unsupported_rule）：${rule}`,
        );
      }
    }
    return {
      ok: errors.length === 0,
      kind: 'legado_book_source',
      count: parsed.items?.length || 0,
      errors,
      warnings,
    };
  } catch (err) {
    return {
      ok: false,
      kind: 'legado_book_source',
      count: 0,
      errors: [
        err instanceof HttpError
          ? err.message
          : (err as { message?: string } | null | undefined)?.message || '校验失败',
      ],
      warnings,
    };
  }
}

registerDomainPack({
  kind: 'tvbox_json',
  label: 'TVBox 配置',
  description: 'TVBox 单仓/多仓 JSON 静态校验与站点实测',
  validate: ({ content }: { content?: unknown }) => validateTvboxResourceContent(content),
  test: toolTestTvboxSite,
  templates: [
    { id: 'tvbox-multi', label: '多仓索引', description: 'urls 数组形式的 TVBox 多仓索引' },
    { id: 'tvbox-site', label: '单仓配置', description: 'sites/lives 形式的 TVBox 单仓配置' },
  ],
});

registerDomainPack({
  kind: 'legado_book_source',
  label: 'Legado 书源',
  description: 'Legado 书源合集静态校验与 search/detail/toc/content 四段实测',
  validate: ({ content }: { content?: unknown }) => validateLegadoResourceContent(content),
  test: toolTestLegadoBookSource,
  templates: [
    { id: 'legado-css', label: 'CSS 书源', description: '使用 @css: 选择器的 Legado 书源' },
    { id: 'legado-json', label: 'JSON 书源', description: '使用 @json: 规则的 Legado 书源' },
  ],
});
