import { REASON_META, STATUS_LABELS } from './constants.js';

/* 书源体检状态/原因标签（S6-6b-2 自 src/book-source-checks.js 原样移出）。 */

export function reasonLabel(code) {
  return REASON_META[code]?.label || '';
}

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}
