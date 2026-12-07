import type { HostItem, HostMutationInput } from '../monitor-types';
import {
  type HostAlertErrors,
  type HostAlertValues,
  buildHostAlertInput,
  hostAlertValuesOf,
  validateHostAlert,
} from './host-alert-model';
import {
  validateHostExpiry,
  validateHostGroup,
  validateHostName,
  validateHostTags,
} from './hosts-model';

/*
 * 主机表单模型（4.5.0 从 host-form-dialog.tsx 抽出，避免对话框超过 400 行）。
 * 名称/分组/到期/标签沿用 hosts-model 的校验；资源告警用 host-alert-model。
 */
export interface HostFormValues extends HostAlertValues {
  name: string;
  group: string;
  expiry: string;
  tags: string[];
  autoUpdate: boolean;
}

export interface HostFormErrors extends HostAlertErrors {
  name: string | null;
  group: string | null;
  expiry: string | null;
  tags: string | null;
}

export const NO_FORM_ERRORS: HostFormErrors = {
  name: null,
  group: null,
  expiry: null,
  tags: null,
  alertCpuPct: null,
  alertMemoryPct: null,
  alertDiskPct: null,
  alertLoadPerCore: null,
  alertDurationMinutes: null,
};

export function initialHostFormValues(host: HostItem | null): HostFormValues {
  return {
    name: host?.name ?? '',
    group: host?.group ?? '',
    expiry: host?.expiresAt ?? '',
    tags: host?.tags ?? [],
    autoUpdate: host?.autoUpdate === true,
    ...hostAlertValuesOf(host),
  };
}

export function validateHostForm(
  values: HostFormValues,
  host: HostItem | null,
  hosts: HostItem[],
): HostFormErrors {
  const otherNames = hosts.filter((item) => item.id !== host?.id).map((item) => item.name);
  return {
    name: validateHostName(values.name, otherNames),
    group: validateHostGroup(values.group),
    expiry: validateHostExpiry(values.expiry),
    tags: validateHostTags(values.tags),
    ...validateHostAlert(values),
  };
}

export function hasHostFormErrors(errors: HostFormErrors): boolean {
  return Object.values(errors).some(Boolean);
}

/** 创建态只提交名称/分组/到期/标签；编辑态追加自动升级与 5 个告警值。 */
export function buildHostFormInput(values: HostFormValues, editing: boolean): HostMutationInput {
  const input: HostMutationInput = {
    name: values.name.trim(),
    group: values.group.trim(),
    expiresAt: values.expiry.trim() || null,
    tags: values.tags.map((tag) => tag.trim()),
  };
  if (editing) {
    input.autoUpdate = values.autoUpdate;
    Object.assign(input, buildHostAlertInput(values));
  }
  return input;
}
