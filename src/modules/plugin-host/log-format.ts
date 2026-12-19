/* L2 插件日志格式化：清洗、脱敏、截断与查询行解析。 */
import { LOG_ENTRY_MAX_BYTES } from './types.js';

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error'] as const);
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LogSource = 'stdout' | 'stderr' | 'log.write';

export interface LogEntryView {
  time: string;
  level: LogLevel;
  source: LogSource;
  message: string;
}

export interface LogQuery {
  level?: string;
  limit?: number;
  before?: string;
}

export interface LogManager {
  write(
    pluginId: string,
    level: LogLevel,
    source: LogSource,
    message: string,
    secrets?: ReadonlyArray<string>,
  ): boolean;
  feed(
    pluginId: string,
    source: 'stdout' | 'stderr',
    chunk: Buffer,
    secrets?: ReadonlyArray<string> | (() => ReadonlyArray<string>),
  ): void;
  flushStreams(pluginId: string, secrets?: ReadonlyArray<string>): void;
  query(pluginId: string, query: LogQuery): LogEntryView[];
  download(pluginId: string): Buffer;
  dropBuffers(pluginId: string): void;
  logBytes(pluginId: string): number;
}

// eslint-disable-next-line no-control-regex -- 有意清洗 ANSI 控制序列
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex -- 有意清洗控制字符防日志伪造
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const CR_PATTERN = /\r/g;

export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = Math.min(maxBytes, bytes.length);
  while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

export function cleanLogText(text: string): string {
  return String(text ?? '')
    .replace(ANSI_PATTERN, '')
    .replace(CR_PATTERN, '')
    .replace(CONTROL_PATTERN, ' ');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactSecrets(text: string, secrets: ReadonlyArray<string>): string {
  let output = text;
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < 4) continue;
    variants.add(secret);
    variants.add(encodeURIComponent(secret));
    variants.add(JSON.stringify(secret).slice(1, -1));
  }
  for (const variant of variants) {
    if (!variant) continue;
    output = output.replace(new RegExp(escapeRegExp(variant), 'g'), '[REDACTED]');
  }
  return output;
}

export function redactLogPatterns(text: string): string {
  return text
    .replace(/(\bhttps?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(
      /\b(Authorization|Proxy-Authorization)\s*[:=]\s*(?:Bearer\s+)?[^\s,;"']+/gi,
      '$1: [REDACTED]',
    )
    .replace(/\b(Cookie|Set-Cookie)\s*[:=]\s*[^\n]+/gi, '$1: [REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/g, 'Bearer [REDACTED]')
    .replace(
      /\b(access_?token|token|password|passwd|secret|api[_-]?key|pwd)\b(\s*[:=]\s*)([^\s,;"'&]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\b(?:sk|pat|hk|spt)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
}

export function sanitizeLogLine(
  message: string,
  secrets: ReadonlyArray<string>,
  maxBytes = LOG_ENTRY_MAX_BYTES,
): string {
  const cleaned = cleanLogText(message);
  const redacted = redactLogPatterns(redactSecrets(cleaned, secrets));
  return truncateUtf8(redacted, maxBytes);
}

export function parseLogLines(buffer: Buffer): LogEntryView[] {
  const entries: LogEntryView[] = [];
  for (const line of buffer.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<LogEntryView>;
      if (
        typeof parsed.time === 'string' &&
        typeof parsed.level === 'string' &&
        LOG_LEVELS.includes(parsed.level as LogLevel) &&
        typeof parsed.source === 'string' &&
        typeof parsed.message === 'string'
      ) {
        entries.push(parsed as LogEntryView);
      }
    } catch {
      /* 跳过损坏行 */
    }
  }
  return entries;
}
