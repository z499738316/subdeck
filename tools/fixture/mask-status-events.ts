// 维护窗口与状态页事件表（A5）脱敏：用户文本映射，范围 id 数组保留。
import { mapNameColumn, newOutput } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

export function maskMonitorMaintenanceWindow(row: Row, ctx: MaskHelperContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `maint-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'scope_group', `maint-group:${row.id}`, ctx);
  mapNameColumn(row, out, 'note', `maint-note:${row.id}`, ctx);
  return out;
}

export function maskStatusPageEvent(row: Row, ctx: MaskHelperContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'title', `status-event-title:${row.id}`, ctx);
  mapNameColumn(row, out, 'scope_group', `status-event-group:${row.id}`, ctx);
  return out;
}

export function maskStatusPageEventUpdate(row: Row, ctx: MaskHelperContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'note', `status-update-note:${row.id}`, ctx);
  return out;
}
