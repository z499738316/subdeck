/*
 * holiday 域既有私有目录桥（S6-6b-3）：src/modules/holidays/{parse,fetch,window}/ 的
 * 唯一 owner。本文件只做 import/re-export，供 core/index.js 引用；不含领域逻辑。
 */
export {
  MAX_ENTRIES_PER_KIND,
  MAX_YEAR,
  MIN_YEAR,
  parseDateText,
  truncateText,
  validateFetchedDocumentWithSource,
} from '../parse/index.js';
export { createHolidayFetchDomain } from '../fetch/index.js';
export { createHolidayWindowDomain } from '../window/index.js';
