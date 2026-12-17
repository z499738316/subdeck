/*
 * R5 校验消息展示层清洗（防御性）：统一去除 C0/DEL/C1 控制字符与行分隔符、压缩空白并限长；
 * 不做括号匹配或截断改写，展示内容以服务端结构化脱敏后的固定文案为准。
 */
// eslint-disable-next-line no-control-regex -- 有意清洗 C0/C1/DEL 控制字符
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const ISSUE_MESSAGE_MAX = 200;

export function sanitizeIssueText(value: unknown): string {
  const text = String(value ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, ISSUE_MESSAGE_MAX).join('').trim();
}
