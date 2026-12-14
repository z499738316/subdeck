/* B3b 文本清洗：审计/错误 details 只落限长、去控制字符的文本。 */
import { clampText } from '../../shared/string.js';

export { clampText };

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL

export function hasControlChar(value: unknown): boolean {
  return CONTROL_PATTERN.test(String(value ?? ''));
}

/** 审计 targetName：从不落 URL/token；调用方负责只传名称。 */
export function auditName(value: unknown, max = 100): string {
  return clampText(value, max);
}
