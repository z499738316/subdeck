/*
 * AI 工具使用的展示标签。
 *
 * 值来自 2.x KIND_INFO / RULE_TYPE_INFO；resources/core/ 是 src/resources.js 的私有目录，
 * AI 工具不得直接 import（layer-check），这里只保留工具实际用到的 label，结构变化在
 * 资源管理端统一校验。3.0 资源域提供公开纯叶子后可改回引用。
 */
import { LEGADO_BOOK_SOURCE_KIND } from '../legado/core/index.js';
import {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
} from '../legado/rules/index.js';
import { OPML_KIND } from '../../shared/opml.js';

export const RULE_TYPE_LABELS = {
  [RULE_TYPE_PROXY]: '代理规则',
  [LEGADO_RULE_TYPE_REPLACE]: '书源净化规则',
  [LEGADO_RULE_TYPE_TOC]: '书源目录规则',
};

export const KIND_LABELS = {
  rules: '规则',
  tvbox_json: 'TVBox 源',
  [LEGADO_BOOK_SOURCE_KIND]: '书源合集',
  [OPML_KIND]: '订阅清单',
  raw: '通用文件',
  ai_model: 'AI 模型',
};
