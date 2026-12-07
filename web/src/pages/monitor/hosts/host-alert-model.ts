import type { HostItem, HostMutationInput } from '../monitor-types';

/*
 * 主机「资源告警」表单模型（4.5.0）：默认值、合法区间与字符串校验的单一来源。
 * 以字符串原值校验，避免 Number('') === 0 把空值当成合法 0；
 * 服务端仍会独立校验同一区间（见 src/modules/monitor-hosts/validation.js）。
 */
export const HOST_ALERT_DEFAULTS = {
  cpu: '90',
  memory: '90',
  disk: '90',
  load: '2.0',
  duration: '5',
} as const;

export const HOST_ALERT_RANGE = {
  pctMin: 1,
  pctMax: 100,
  loadMin: 0.1,
  loadMax: 100,
  durationMin: 1,
  durationMax: 60,
} as const;

export interface HostAlertValues {
  alertEnabled: boolean;
  alertCpuPct: string;
  alertMemoryPct: string;
  alertDiskPct: string;
  alertLoadPerCore: string;
  alertDurationMinutes: string;
}

export interface HostAlertErrors {
  alertCpuPct: string | null;
  alertMemoryPct: string | null;
  alertDiskPct: string | null;
  alertLoadPerCore: string | null;
  alertDurationMinutes: string | null;
}

export const NO_ALERT_ERRORS: HostAlertErrors = {
  alertCpuPct: null,
  alertMemoryPct: null,
  alertDiskPct: null,
  alertLoadPerCore: null,
  alertDurationMinutes: null,
};

export type HostAlertInput = Pick<
  HostMutationInput,
  | 'alertEnabled'
  | 'alertCpuPct'
  | 'alertMemoryPct'
  | 'alertDiskPct'
  | 'alertLoadPerCore'
  | 'alertDurationMinutes'
>;

function textOf(value: number | undefined, fallback: string): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;
}

function loadTextOf(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(1)
    : HOST_ALERT_DEFAULTS.load;
}

/** 编辑时优先用主机返回的告警字段；缺失（旧响应/未配置）按默认值兜底。 */
export function hostAlertValuesOf(host: HostItem | null): HostAlertValues {
  return {
    alertEnabled: host?.alertEnabled === true,
    alertCpuPct: textOf(host?.alertCpuPct, HOST_ALERT_DEFAULTS.cpu),
    alertMemoryPct: textOf(host?.alertMemoryPct, HOST_ALERT_DEFAULTS.memory),
    alertDiskPct: textOf(host?.alertDiskPct, HOST_ALERT_DEFAULTS.disk),
    alertLoadPerCore: loadTextOf(host?.alertLoadPerCore),
    alertDurationMinutes: textOf(host?.alertDurationMinutes, HOST_ALERT_DEFAULTS.duration),
  };
}

function integerError(
  raw: string,
  min: number,
  max: number,
  label: string,
  unit = '',
): string | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return `${label}需为 ${min}–${max} 的整数${unit}`;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return `${label}需为 ${min}–${max} 的整数${unit}`;
  }
  return null;
}

function loadError(raw: string): string | null {
  const text = raw.trim();
  const message = `每核负载需为 ${HOST_ALERT_RANGE.loadMin.toFixed(1)}–${HOST_ALERT_RANGE.loadMax.toFixed(1)}，最多 1 位小数`;
  if (!/^\d+(\.\d)?$/.test(text)) return message;
  const value = Number(text);
  if (value < HOST_ALERT_RANGE.loadMin || value > HOST_ALERT_RANGE.loadMax) return message;
  return null;
}

/**
 * 关闭时也校验 5 个值（值会随保存持久化），避免把非法草稿写回；
 * 正常默认值/已保存合法值不受影响。
 */
export function validateHostAlert(values: HostAlertValues): HostAlertErrors {
  return {
    alertCpuPct: integerError(
      values.alertCpuPct,
      HOST_ALERT_RANGE.pctMin,
      HOST_ALERT_RANGE.pctMax,
      'CPU 使用率',
    ),
    alertMemoryPct: integerError(
      values.alertMemoryPct,
      HOST_ALERT_RANGE.pctMin,
      HOST_ALERT_RANGE.pctMax,
      '内存使用率',
    ),
    alertDiskPct: integerError(
      values.alertDiskPct,
      HOST_ALERT_RANGE.pctMin,
      HOST_ALERT_RANGE.pctMax,
      '磁盘使用率',
    ),
    alertLoadPerCore: loadError(values.alertLoadPerCore),
    alertDurationMinutes: integerError(
      values.alertDurationMinutes,
      HOST_ALERT_RANGE.durationMin,
      HOST_ALERT_RANGE.durationMax,
      '连续满足时长',
      '分钟',
    ),
  };
}

export function hasAlertErrors(errors: HostAlertErrors): boolean {
  return Object.values(errors).some(Boolean);
}

/** 输入框失焦时把负载格式化为 1 位小数；非法草稿不打断用户。 */
export function formatAlertLoad(raw: string): string {
  const text = raw.trim();
  if (!/^\d+(\.\d)?$/.test(text)) return raw;
  return Number(text).toFixed(1);
}

/** 编辑态提交的告警片段（创建态不显示该分区，也不发送这些字段）。 */
export function buildHostAlertInput(values: HostAlertValues): HostAlertInput {
  return {
    alertEnabled: values.alertEnabled,
    alertCpuPct: Number(values.alertCpuPct.trim()),
    alertMemoryPct: Number(values.alertMemoryPct.trim()),
    alertDiskPct: Number(values.alertDiskPct.trim()),
    alertLoadPerCore: Math.round(Number(values.alertLoadPerCore.trim()) * 10) / 10,
    alertDurationMinutes: Number(values.alertDurationMinutes.trim()),
  };
}
