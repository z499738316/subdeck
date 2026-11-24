import { reasonLabel as bookSourceReasonLabel } from '../../../book-source-checks.js';
import { STATUS_LABELS, TARGET_TYPE_LABELS, TVBOX_REASON_META } from './constants.js';

/*
 * TVBox 体检标签（S6-6b-2 自 src/tvbox-checks.js 原样移出）。
 * 本域原因优先，未知原因码回落到书源体检原因表；目标类型未登记时回显原值。
 */

export function tvboxReasonLabel(code) {
  return TVBOX_REASON_META[code]?.label || bookSourceReasonLabel(code) || '';
}

export function tvboxStatusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function tvboxTargetTypeLabel(value) {
  return TARGET_TYPE_LABELS[value] || value || '';
}
