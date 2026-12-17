/*
 * Legado 书源域私有入口（S6-6b-3）：公共导出 6 项与 base src/legado.js 名称/typeof/arity
 * 一致；根门面只做本文件 re-export。解析/校验/唯一标识由 ../parse/ 经 shared-deps.js 提供，
 * stringify/merge 与两个字面常量位于 merge.js。
 */
export { LEGADO_BOOK_SOURCE_MAX, parseBookSourceDocument } from './shared-deps.js';
export {
  LEGADO_BOOK_SOURCE_KIND,
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  stringifyBookSources,
  mergeBookSources,
  orderBookSourceResources,
} from './merge.js';
