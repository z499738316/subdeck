/*
 * AI 计费数字与开关的解析（S4-4 从 src/resources.js 搬移，函数体未改）。
 */

/** 计费数字解析选项：标签、上限与小数位、空白回落值。 */
export type AiBillingNumberOptions = {
  label: string;
  max: number;
  maxDecimals: number;
  fallback: number;
};

/** 计费数字解析结果：空白返回 fallback 的 value，非法返回可读 error。 */
export type AiBillingNumberResult = {
  value?: number;
  error?: string;
};

/** 校验单个计费数字；空白返回 fallback，非法返回可读错误。 */
export function normalizeAiBillingNumber(
  raw: unknown,
  { label, max, maxDecimals, fallback }: AiBillingNumberOptions,
): AiBillingNumberResult {
  if (raw === undefined || raw === null) return { value: fallback };
  const text = String(raw).trim();
  if (!text) return { value: fallback };
  if (/[eE]/.test(text)) return { error: `${label}不支持科学计数法` };
  if (/^-/.test(text)) return { error: `${label}不能为负数` };
  // 仅接受半角十进制数字；全角数字、逗号、正号、多个小数点都归为数字错误。
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    return { error: `${label}请输入半角数字，例如 2 或 0.5` };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) {
    return { error: `${label}请输入半角数字，例如 2 或 0.5` };
  }
  if (value > max) {
    return { error: `${label}不能超过 ${max.toLocaleString('en-US')}` };
  }
  // 小数位按去掉末尾无意义 0 后的有效位数计算（2.5000000 视为 2.5）。
  const fraction = text.includes('.') ? text.split('.')[1] : '';
  if (fraction.replace(/0+$/, '').length > maxDecimals) {
    return { error: `${label}最多 ${maxDecimals} 位小数` };
  }
  return { value };
}

export function aiBillingFlag(raw: unknown, fallback: boolean) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'on') return true;
  }
  return Boolean(raw);
}
