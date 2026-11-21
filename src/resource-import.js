/*
 * 第三方资源导入门面（S4-19 实现整迁 src/modules/resources/import/，
 * owner=src/resource-import.js）。
 *
 * importResourceFromUrl 按原顺序分段（tvbox → rules → book_source → raw
 * 分支顺序、result 键构造时机不变）；本文件只做纯 re-export，公共导出
 * 名/typeof/arity 与结果键序零变化。importer 继续经本门面取实现；
 * modules/resources/sync/ 同样经本门面取 importResourceFromUrl，
 * 不直连 import/ 私有目录。
 */
export {
  normalizeImportUrl,
  convertRuleImportContent,
  importResourceFromUrl,
} from './modules/resources/import/index.js';
