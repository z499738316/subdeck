/*
 * 备份通知（R16）：新增 backup_succeeded / backup_failed，但默认不订阅；
 * 正文只含固定类别/阶段/basename/大小/耗时/加密与远程结果，绝不含 URL、用户名、
 * 口令、完整路径、响应体或栈。失败冷却由 service 统一控制（手动+定时共用）。
 */
import {
  CATEGORY_LABELS,
  NOTIFY_EVENTS,
  OUTCOME_LABELS,
  REMOTE_RESULT_LABELS,
  STAGE_LABELS,
} from './constants.js';
import { formatLocalDateTime } from './format.js';

export type NotifyRun = {
  filename?: string | null;
  sizeBytes?: number | null;
  durationMs?: number | null;
  encrypted?: boolean;
  remoteResult?: string | null;
  cleanupWarning?: boolean;
  keyWarning?: boolean;
  outcome?: string;
  category?: string | null;
  stage?: string | null;
  localFileExists?: boolean;
};
export type NotifyPayload = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  minIntervalMinutes: number;
};

function formatBytes(bytes: unknown): string {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function seconds(ms: unknown): string {
  return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1);
}

export function buildSuccessPayload(run: NotifyRun): NotifyPayload {
  const lines = [
    '结果：成功',
    `文件：${String(run.filename || '未生成文件')
      .split(/[\\/]/)
      .pop()}`,
    `大小：${formatBytes(run.sizeBytes)}`,
    `耗时：${seconds(run.durationMs)} 秒`,
    `加密：${run.encrypted ? '开启' : '关闭'}`,
    `异地副本：${REMOTE_RESULT_LABELS[run.remoteResult as keyof typeof REMOTE_RESULT_LABELS] || REMOTE_RESULT_LABELS.not_configured}`,
  ];
  if (run.cleanupWarning) lines.push('清理：未完成（超出份数的旧包仍在，下次运行重试）');
  if (run.keyWarning) lines.push('提示：备份未包含密钥（数据库无密文）');
  return {
    eventType: NOTIFY_EVENTS.succeeded,
    eventKey: 'backup|run',
    objectName: String(run.filename || '自动备份')
      .split(/[\\/]/)
      .pop() as string,
    title: '备份成功',
    message: lines.join('\n'),
    minIntervalMinutes: 0,
  };
}

export function buildFailurePayload(
  run: NotifyRun,
  { nextRunAt = null }: { nextRunAt?: number | null } = {},
): NotifyPayload {
  const interrupted = run.outcome === 'interrupted' || run.category === 'interrupted';
  const stageText = interrupted
    ? '中断'
    : STAGE_LABELS[run.stage as keyof typeof STAGE_LABELS] || STAGE_LABELS.local;
  const lines = [
    '结果：失败',
    `阶段：${stageText}`,
    `原因：${CATEGORY_LABELS[run.category as keyof typeof CATEGORY_LABELS] || CATEGORY_LABELS.unknown}`,
    `本地包：${run.localFileExists ? '保留' : '未生成'}`,
  ];
  if (nextRunAt) lines.push(`下次计划：${formatLocalDateTime(nextRunAt)}`);
  else lines.push('下次计划：未安排');
  return {
    eventType: NOTIFY_EVENTS.failed,
    eventKey: 'backup|run',
    objectName: '自动备份',
    title: `备份失败（${OUTCOME_LABELS[run.outcome as keyof typeof OUTCOME_LABELS] || '失败'}）`,
    message: lines.join('\n'),
    minIntervalMinutes: 0,
  };
}
