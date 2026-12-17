import type { MonitorItem, MonitorMutationInput, MonitorType } from '../monitor-types';
import {
  EMPTY_ASSERTIONS,
  assertionFormFromItem,
  buildAssertionsPayload,
  validateAssertionsForm,
  withoutBodyAssertions,
  type AssertionFormErrors,
  type AssertionFormValues,
  type MonitorAssertions,
} from './service-assertion-model';

/** 服务监控表单：默认值、校验与提交载荷（02-ui §6.13）。 */

export const MONITOR_NAME_MAX = 32;
export const MONITOR_GROUP_MAX = 20;
export const MONITOR_HTTP_TARGET_MAX = 2000;
export const MONITOR_HOST_MAX = 255;
export const MONITOR_LIMIT = 50;

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export const MONITOR_TYPE_OPTIONS: { value: MonitorType; name: string; desc: string }[] = [
  { value: 'http', name: 'HTTP', desc: '状态码与证书' },
  { value: 'tcp', name: 'TCP', desc: '端口连通' },
  { value: 'ping', name: 'Ping', desc: '主机可达' },
];

export interface MonitorFormValues {
  type: MonitorType;
  name: string;
  target: string;
  method: 'GET' | 'HEAD';
  expectedStatus: string;
  intervalSeconds: string;
  timeoutSeconds: string;
  retries: string;
  group: string;
  notifyEnabled: boolean;
  enabled: boolean;
  assertions: AssertionFormValues;
}

export type MonitorFormErrors = Partial<
  Record<'name' | 'target' | 'expectedStatus' | 'timeoutSeconds' | 'retries' | 'group', string>
> & { assertions?: AssertionFormErrors };

export const EMPTY_MONITOR_FORM: MonitorFormValues = {
  type: 'http',
  name: '',
  target: '',
  method: 'GET',
  expectedStatus: '200',
  intervalSeconds: '60',
  timeoutSeconds: '10',
  retries: '2',
  group: '',
  notifyEnabled: false,
  enabled: true,
  assertions: EMPTY_ASSERTIONS,
};

export function monitorFormFromItem(
  monitor: MonitorItem,
  target: string,
  assertions: MonitorAssertions | null | undefined = monitor.assertions,
): MonitorFormValues {
  return {
    type: monitor.type,
    name: monitor.name,
    target,
    method: monitor.method === 'HEAD' ? 'HEAD' : 'GET',
    expectedStatus: String(monitor.expectedStatus),
    intervalSeconds: String(monitor.intervalSeconds),
    timeoutSeconds: String(monitor.timeoutSeconds),
    retries: String(monitor.retries),
    group: monitor.group,
    notifyEnabled: monitor.notifyEnabled,
    enabled: monitor.enabled,
    assertions: assertionFormFromItem(assertions),
  };
}

export function targetFieldCopy(type: MonitorType): {
  label: string;
  placeholder: string;
  hint: string;
} {
  if (type === 'tcp') {
    return {
      label: '目标 host:port',
      placeholder: 'db.example.com:3306',
      hint: 'IPv6 使用 [addr]:port；不接受路径或查询。',
    };
  }
  if (type === 'ping') {
    return {
      label: '目标主机',
      placeholder: 'nas.example.com 或 192.0.2.10',
      hint: '域名或 IP 地址；不接受端口、路径或查询。',
    };
  }
  return {
    label: '目标 URL',
    placeholder: 'https://nas.example.com:5001/health',
    hint: '仅 http:// 或 https://，不含账号密码。',
  };
}

function validateHttpTarget(raw: string): string | null {
  if (raw.length > MONITOR_HTTP_TARGET_MAX) return `目标最长 ${MONITOR_HTTP_TARGET_MAX} 个字符`;
  if (!/^https?:\/\//i.test(raw)) return 'HTTP 目标需以 http:// 或 https:// 开头';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '目标格式无效';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '仅支持 http:// 或 https://';
  if (url.username || url.password) return '目标不能包含账号或密码';
  if (url.hash) return '目标不能包含片段';
  if (!url.hostname) return '目标必须包含主机';
  return null;
}

function validateTcpTarget(raw: string): string | null {
  const bracket = /^\[([^\]]+)\]:(\d{1,5})$/.exec(raw);
  let host: string;
  let portText: string;
  if (bracket) {
    host = bracket[1];
    portText = bracket[2];
  } else {
    const index = raw.lastIndexOf(':');
    if (index <= 0) return 'TCP 目标格式应为 host:port';
    host = raw.slice(0, index);
    portText = raw.slice(index + 1);
    if (host.includes(':')) return 'IPv6 目标需使用 [addr]:port';
  }
  if (!host) return '目标必须包含主机';
  if (host.length > MONITOR_HOST_MAX) return `主机最长 ${MONITOR_HOST_MAX} 个字符`;
  if (/[/?#@\s]/.test(host)) return 'TCP 目标不能包含路径、查询或账号';
  if (!/^\d+$/.test(portText)) return '端口需在 1–65535 之间';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口需在 1–65535 之间';
  return null;
}

function validatePingTarget(raw: string): string | null {
  if (raw.length > MONITOR_HOST_MAX) return `目标最长 ${MONITOR_HOST_MAX} 个字符`;
  if (/[/?#@\s]/.test(raw)) return 'Ping 目标只能是主机名或 IP';
  if (!raw) return '请输入目标';
  return null;
}

function validateName(raw: string, existingNames: string[]): string | undefined {
  const name = raw.trim();
  if (!name) return '请输入监控名称';
  if (name.length > MONITOR_NAME_MAX) return `名称最多 ${MONITOR_NAME_MAX} 个字符`;
  if (hasControlChars(name)) return '名称包含非法字符';
  if (existingNames.some((item) => item.trim().toLowerCase() === name.toLowerCase())) {
    return '名称重复，请换一个';
  }
  return undefined;
}

function validateGroup(raw: string): string | undefined {
  const group = raw.trim();
  if (group.length > MONITOR_GROUP_MAX) return `分组最多 ${MONITOR_GROUP_MAX} 个字符`;
  if (hasControlChars(group)) return '分组包含非法字符';
  return undefined;
}

function validateTargetField(values: MonitorFormValues): string | undefined {
  const target = values.target.trim();
  if (!target) return '请输入目标';
  if (values.type === 'http') return validateHttpTarget(target) ?? undefined;
  if (values.type === 'tcp') return validateTcpTarget(target) ?? undefined;
  return validatePingTarget(target) ?? undefined;
}

function validateExpectedStatus(raw: string): string | undefined {
  const expected = Number(raw);
  if (
    !/^\d+$/.test(raw.trim()) ||
    !Number.isInteger(expected) ||
    expected < 100 ||
    expected > 599
  ) {
    return '期望状态码需在 100–599 之间';
  }
  return undefined;
}

function validateTimeoutSeconds(raw: string): string | undefined {
  const timeout = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(timeout) || timeout < 1 || timeout > 60) {
    return '超时需要 1–60 秒';
  }
  return undefined;
}

function validateRetries(raw: string): string | undefined {
  const retries = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(retries) || retries < 0 || retries > 5) {
    return '重试次数需要 0–5';
  }
  return undefined;
}

export function validateMonitorForm(
  values: MonitorFormValues,
  existingNames: string[],
): MonitorFormErrors {
  const errors: MonitorFormErrors = {};
  const nameError = validateName(values.name, existingNames);
  if (nameError) errors.name = nameError;
  const groupError = validateGroup(values.group);
  if (groupError) errors.group = groupError;
  const targetError = validateTargetField(values);
  if (targetError) errors.target = targetError;
  if (values.type === 'http') {
    const statusError = validateExpectedStatus(values.expectedStatus);
    if (statusError) errors.expectedStatus = statusError;
  }
  const timeoutError = validateTimeoutSeconds(values.timeoutSeconds);
  if (timeoutError) errors.timeoutSeconds = timeoutError;
  const retriesError = validateRetries(values.retries);
  if (retriesError) errors.retries = retriesError;
  if (values.type === 'http') {
    const assertionErrors = validateAssertionsForm(values.assertions, {
      method: values.method,
      timeoutSeconds: Number(values.timeoutSeconds) || 10,
    });
    if (Object.keys(assertionErrors).length > 0) errors.assertions = assertionErrors;
  }
  return errors;
}

export function hasFormErrors(errors: MonitorFormErrors): boolean {
  return Object.keys(errors).length > 0;
}

export function buildMonitorInput(
  values: MonitorFormValues,
  original: { type: MonitorType; target: string } | null = null,
): MonitorMutationInput {
  const typeChanged = !original || original.type !== values.type;
  const targetChanged =
    !original ||
    typeChanged ||
    canonicalMonitorTarget(original.type, original.target) !==
      canonicalMonitorTarget(values.type, values.target);
  // 边界：更新契约（B4MonitorUpdate）允许只提交变化字段；此处按需省略 type/target，
  // 与后端 canonical 比较对齐，避免非目标字段保存被当成目标变更。
  const input: Record<string, unknown> = {
    name: values.name.trim(),
    intervalSeconds: Number(values.intervalSeconds),
    timeoutSeconds: Number(values.timeoutSeconds),
    retries: Number(values.retries),
    group: values.group.trim(),
    notifyEnabled: values.notifyEnabled,
    enabled: values.enabled,
  };
  if (typeChanged) input.type = values.type;
  if (targetChanged) input.target = values.target.trim();
  if (values.type === 'http') {
    input.method = values.method;
    input.expectedStatus = Number(values.expectedStatus);
    const assertions = buildAssertionsPayload(values.assertions, values.method);
    if (assertions) input.assertions = assertions;
  }
  return input as MonitorMutationInput;
}

/** 类型/方法切换：HTTP→TCP/Ping 清空；GET→HEAD 清空正文。 */
export function assertionsAfterTypeChange(
  values: AssertionFormValues,
  type: MonitorType,
  method: 'GET' | 'HEAD',
): AssertionFormValues {
  if (type !== 'http') return EMPTY_ASSERTIONS;
  if (method === 'HEAD') return withoutBodyAssertions(values);
  return values;
}

function canonicalTcpTarget(text: string): string {
  const bracket = /^\[([^\]]+)\]:(\d{1,5})$/.exec(text);
  if (bracket) return `[${bracket[1].toLowerCase()}]:${Number(bracket[2])}`;
  const index = text.lastIndexOf(':');
  if (index <= 0 || text.indexOf(':') !== index) return text.toLowerCase();
  const host = text.slice(0, index).toLowerCase();
  const portText = text.slice(index + 1);
  if (!/^\d{1,5}$/.test(portText)) return text.toLowerCase();
  return `${host}:${Number(portText)}`;
}

/** 统一 canonical 目标：与后端 parseTarget 对齐（trim、主机小写、默认端口去除）。 */
export function canonicalMonitorTarget(type: MonitorType, raw: string): string {
  const text = raw.trim();
  if (type === 'http') {
    try {
      return new URL(text).toString();
    } catch {
      return text;
    }
  }
  if (type === 'tcp') return canonicalTcpTarget(text);
  const lower = text.toLowerCase();
  if (lower.includes(':')) return lower;
  return lower.replace(/\.+$/, '');
}

/** 编辑时只有类型或 canonical 目标实际变化才弹确认；仅改其他字段不弹。 */
export function needsTargetConfirm(
  original: { type: MonitorType; target: string } | null,
  values: MonitorFormValues,
): boolean {
  if (!original) return false;
  if (original.type !== values.type) return true;
  return (
    canonicalMonitorTarget(original.type, original.target) !==
    canonicalMonitorTarget(values.type, values.target)
  );
}
