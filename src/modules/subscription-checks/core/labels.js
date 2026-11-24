import { ERROR_KIND_LABELS, STATUS_LABELS } from './constants.js';

/* 订阅体检状态/错误类别标签（S6-6b-2 自 src/subscription-checks.js 原样移出）。 */

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function errorKindLabel(value) {
  return ERROR_KIND_LABELS[value] || '';
}
