/**
 * Legado / 阅读 3.x 书源门面（S6-6b-3）。
 *
 * 一个书源是一条 JSON 对象，必填 bookSourceUrl（同时作为唯一标识和相对请求
 * 地址的基址）；订阅地址通常返回书源对象数组。Sub-Deck 只做 JSON 解析、
 * 字段校验和按 bookSourceUrl 去重，不执行书源中的任何 JS 规则。
 * 实现位于 src/modules/legado/core/；根文件只做 re-export，导出面不变。
 */
export {
  LEGADO_BOOK_SOURCE_KIND,
  LEGADO_BOOK_SOURCE_MAX,
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  parseBookSourceDocument,
  stringifyBookSources,
  mergeBookSources,
} from './modules/legado/core/index.js';
