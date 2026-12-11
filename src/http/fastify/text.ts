/* B1 文本清洗：错误/日志只保留限长、去控制字符的文本；裸 PAT 令牌统一脱敏。 */
import { redactPatTokens } from '../../shared/pat-redact.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL，防日志与响应注入

export function sanitizeText(value: unknown, max = 200) {
  return redactPatTokens(String(value ?? ''))
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}
