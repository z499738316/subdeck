/* B3b 文本清洗：审计/错误 details 只落限长、去控制字符的文本。 */
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL

export function clampText(value, max = 200) {
  return String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

export function hasControlChar(value) {
  return CONTROL_PATTERN.test(String(value ?? ''));
}

/** 审计 targetName：从不落 URL/token；调用方负责只传名称。 */
export function auditName(value, max = 100) {
  return clampText(value, max);
}
