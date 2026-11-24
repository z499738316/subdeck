/**
 * Legado / 阅读 3.x 的文本规则门面（S6-6b-3）。
 *
 * - replace：替换净化规则（Legado ReplaceRule），用于书源正文净化；
 * - toc：TXT 目录规则（Legado TxtTocRule），用于识别本地 TXT 的章节。
 *
 * 解析/归一化/ID 唯一化位于 src/modules/legado/rules/；stringify/merge 与
 * 内容类型迁入同目录 merge.js。根文件只做 re-export，导出面与 base 一致。
 */
export {
  LEGADO_RULE_FALLBACK_ID_BASE,
  LEGADO_RULE_MAX,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  LEGADO_RULE_TYPES,
  RULE_TYPE_PROXY,
  RULE_TYPES,
  ensureUniqueRuleIds,
  isLegadoRuleType,
  legadoRuleKey,
  legadoRuleLabel,
  normalizeRuleType,
  parseLegadoRuleDocument,
} from './modules/legado/rules/index.js';

export {
  LEGADO_RULE_CONTENT_TYPE,
  stringifyLegadoRules,
  mergeLegadoRules,
} from './modules/legado/rules/merge.js';
