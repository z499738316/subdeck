import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import type { EventStatus } from './status-events-model';

export type View =
  | { kind: 'list' }
  | { kind: 'event'; event?: B4StatusEventView }
  | { kind: 'progress'; event: B4StatusEventView; preset?: EventStatus }
  | { kind: 'window'; window?: B4MaintenanceWindowView };

export type ConfirmState =
  | { kind: 'delete-event'; event: B4StatusEventView }
  | { kind: 'end-event'; event: B4StatusEventView }
  | { kind: 'end-window'; window: B4MaintenanceWindowView }
  | { kind: 'delete-window'; window: B4MaintenanceWindowView };

export const CONFIRM_COPY: Record<
  ConfirmState['kind'],
  { title: string; description: string; label: string; tone: 'default' | 'danger' }
> = {
  'delete-event': {
    title: '删除事件？',
    description: '删除后时间线与公开页记录无法恢复；公开页最多 30 秒后不再显示。',
    label: '删除事件',
    tone: 'danger',
  },
  'end-event': {
    title: '结束事件？',
    description: '标记为已恢复并记录结束时间；之后不可编辑或追加说明。',
    label: '结束事件',
    tone: 'default',
  },
  'end-window': {
    title: '提前结束维护？',
    description:
      '结束时间改为现在；范围恢复通知判定，仍离线只补发一次离线通知，投递失败稍后重试；公开页最多 30 秒后更新。',
    label: '提前结束',
    tone: 'danger',
  },
  'delete-window': {
    title: '删除维护窗口？',
    description:
      '删除后该范围立即不再抑制通知，若服务离线可能马上发送离线通知；公开页最多 30 秒后更新。',
    label: '删除窗口',
    tone: 'danger',
  },
};
