/* B1 文本清洗：错误/日志只保留限长、去控制字符的文本。 */
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL，防日志与响应注入

export function sanitizeText(value, max = 200) {
  return String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}
