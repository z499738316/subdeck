import { URL } from 'node:url';
import { requestContext } from '@fastify/request-context';
import pino from 'pino';
import { PAT_TOKEN_PATTERN, PAT_TOKEN_REPLACEMENT } from '../shared/pat-redact.js';

const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });

const REDACTED = '[REDACTED]';

// 完整词命中：apiKey / x-api-key / accessToken 这类拆词后仍能识别。
// auth / sig / signature / credential 等是 SEC-P1-02 补充的常见参数名变体。
const SENSITIVE_WORDS = new Set([
  'authorization',
  'cookie',
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'key',
  'auth',
  'sig',
  'sign',
  'signature',
  'credential',
  'credentials',
  'jwt',
]);

// 连写命中：access_token、refreshToken、apikey 去分隔符后与下列形式一致。
const SENSITIVE_JOINED = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'backuppassphrase',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'auth',
  'sig',
  'sign',
  'signature',
  'credential',
  'credentials',
  'jwt',
]);

const URL_PATTERN = /https?:\/\/[^\s"'`<>]+/gi;
// 任意 scheme 的 URL userinfo（含 postgres/redis 等连接串），只保留 scheme 与主机部分。
const USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@?#]+@/gi;
const QUERY_PATTERN = /\?[^\s#]*/g;
const TRAILING_PUNCTUATION = /[),.;:!?，。；：！？、）】]$/;
// 裸 PAT（4.7.0）：完整令牌只保留前缀；规则与审计/错误/投递共用 shared/pat-redact.js。

// 字符串内嵌凭证名：大小写不敏感，支持 -/_ 分隔与 accessToken/apiKey 连写。
const CREDENTIAL_NAME =
  'proxy[-_]?authorization|authorization|access[-_]?token|refresh[-_]?token|id[-_]?token|credentials?|signature|password|passwd|passphrase|backup[-_]?passphrase|api[-_]?key|apikey|token|secret|pwd|auth|sign|sig|cookie|jwt|key';

// Authorization 头值形如 "Bearer xxx"，必须连 scheme 一起匹配，否则只会遮住 "Bearer"。
const AUTH_SCHEME_PATTERN =
  /((?:proxy[-_]?)?authorization\s*[:=]\s*)(bearer|basic|digest|token)\s+[^\s,;&"'`]+/gi;
const JSON_CREDENTIAL_PATTERN = new RegExp(
  String.raw`("(?:${CREDENTIAL_NAME})"\s*:\s*)"(?:[^"\\]|\\.)*"`,
  'gi',
);
const CREDENTIAL_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9])(${CREDENTIAL_NAME})(["']?\s*[:=]\s*)((?!\[REDACTED\])"(?:[^"\\]|\\.)*"|(?!\[REDACTED\])'(?:[^'\\]|\\.)*'|(?!\[REDACTED\])[^\s,;&"'}\])]+)`,
  'gi',
);

function normalizeLevel(level: unknown): string {
  if (typeof level !== 'string' || !Object.hasOwn(LEVELS, level)) {
    throw new RangeError(`非法日志级别：${String(level)}`);
  }
  return level;
}

function defaultDestination(): { write: (line: string) => boolean } {
  return { write: (line) => process.stdout.write(line) };
}

interface AdaptedArgs {
  message: string;
  context: Record<string, unknown>;
}

function adaptArgs(messageInput: unknown, contextInput: unknown): AdaptedArgs {
  const context: Record<string, unknown> =
    contextInput && typeof contextInput === 'object' ? { ...contextInput } : {};
  let message: string;
  if (messageInput instanceof Error) {
    message = messageInput.message;
    context.error = serializeError(messageInput);
  } else {
    message = typeof messageInput === 'string' ? messageInput : String(messageInput);
  }
  return { message, context };
}

type LogLevelName = 'debug' | 'info' | 'warn' | 'error';

interface LoggerApi {
  debug: (messageInput?: unknown, contextInput?: unknown) => void;
  info: (messageInput?: unknown, contextInput?: unknown) => void;
  warn: (messageInput?: unknown, contextInput?: unknown) => void;
  error: (messageInput?: unknown, contextInput?: unknown) => void;
  child: (bindings?: Record<string, unknown>) => LoggerApi;
  setLevel: (nextLevel: unknown) => void;
}

function makeLoggerApi(instance: pino.Logger): LoggerApi {
  function write(levelName: LogLevelName) {
    return (messageInput: unknown, contextInput: unknown): void => {
      const { message, context } = adaptArgs(messageInput, contextInput);
      if (context.requestId === undefined) {
        try {
          const requestId = requestContext.get('requestId');
          if (requestId !== undefined) context.requestId = requestId;
        } catch {
          // 非请求上下文（启动/后台任务）没有 requestId，保持原样。
        }
      }
      instance[levelName](context, message);
    };
  }

  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child(bindings = {}) {
      const safeBindings = bindings && typeof bindings === 'object' ? bindings : {};
      return makeLoggerApi(instance.child(safeBindings));
    },
    setLevel(nextLevel) {
      instance.level = normalizeLevel(nextLevel);
    },
  };
}

interface CreateLoggerOptions {
  level?: string;
  sink?: (line: string) => void;
  base?: Record<string, unknown>;
}

export function createLogger({ level = 'info', sink, base = {} }: CreateLoggerOptions = {}) {
  if (sink !== undefined && typeof sink !== 'function') {
    throw new TypeError('sink 必须是函数');
  }

  const loggerBase = base && typeof base === 'object' ? { ...base } : {};
  const destination = sink
    ? { write: (line: string) => sink(String(line).replace(/\n$/, '')) }
    : defaultDestination();
  const instance = pino(
    {
      level: normalizeLevel(level),
      base: loggerBase,
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'message',
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => {
          const { requestId, module: moduleName, ...rest } = object;
          const record: Record<string, unknown> = {};
          if (requestId !== undefined) record.requestId = sanitizeString(String(requestId));
          if (moduleName !== undefined) record.module = sanitizeString(String(moduleName));
          record.context = sanitizeValue(rest);
          return record;
        },
      },
      hooks: {
        logMethod(args, method) {
          const sanitized = args.map((arg) =>
            typeof arg === 'string' ? sanitizeString(arg) : sanitizeValue(arg),
          ) as Parameters<typeof method>;
          return method.apply(this, sanitized);
        },
      },
    },
    destination,
  );

  return makeLoggerApi(instance);
}

function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .filter(Boolean);
}

function isSensitiveKey(key: string): boolean {
  if (typeof key !== 'string' || key.length === 0) return false;
  const joined = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (SENSITIVE_JOINED.has(joined)) return true;
  return keyWords(key).some((word) => SENSITIVE_WORDS.has(word));
}

function sanitizeUrl(match: string): string {
  let raw = match;
  let suffix = '';
  while (raw.length > 0 && TRAILING_PUNCTUATION.test(raw)) {
    suffix = raw.slice(-1) + suffix;
    raw = raw.slice(0, -1);
  }
  try {
    const parsed = new URL(raw);
    if (!parsed.host) return match;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${suffix}`;
  } catch {
    // URL 解析失败时按分隔符手工裁剪，保证 userinfo/query/hash 不落日志。
    const withoutFragment = raw.split('#')[0];
    const withoutQuery = withoutFragment.split('?')[0];
    const withoutUserInfo = withoutQuery.replace(/^(https?:\/\/)[^/@]*@/i, '$1');
    return `${withoutUserInfo}${suffix}`;
  }
}

function decodeQueryName(rawName: string): string {
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName;
  }
}

function isSensitiveQuery(match: string): boolean {
  return match
    .slice(1)
    .split('&')
    .filter(Boolean)
    .some((pair) => {
      const rawName = pair.split('=')[0];
      return rawName.length > 0 && isSensitiveKey(decodeQueryName(rawName));
    });
}

// 只替换值，保留键名/分隔符/引号，日志仍然可读（不会把整条消息吞掉）。
function redactCredentialValue(match: string, name: string, separator: string, value: string) {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
  return `${name}${separator}${quote}${REDACTED}${quote}`;
}

function sanitizeString(value: string): string {
  if (typeof value !== 'string' || value.length === 0) return value;
  return value
    .replace(USERINFO_PATTERN, '$1')
    .replace(URL_PATTERN, sanitizeUrl)
    .replace(QUERY_PATTERN, (match) => (isSensitiveQuery(match) ? '' : match))
    .replace(PAT_TOKEN_PATTERN, PAT_TOKEN_REPLACEMENT)
    .replace(AUTH_SCHEME_PATTERN, `$1${REDACTED}`)
    .replace(JSON_CREDENTIAL_PATTERN, `$1"${REDACTED}"`)
    .replace(CREDENTIAL_ASSIGNMENT_PATTERN, redactCredentialValue);
}

function serializeError(error: Error): Record<string, unknown> {
  const serialized: Record<string, unknown> = {
    name: typeof error.name === 'string' ? error.name : 'Error',
    message: typeof error.message === 'string' ? error.message : String(error.message ?? ''),
  };
  if (typeof error.stack === 'string') serialized.stack = error.stack;
  for (const key of Object.keys(error)) {
    if (!Object.hasOwn(serialized, key)) {
      // 边界：Error 的既有自有键（extra 等）无索引签名，按类型层只读视图读取。
      serialized[key] = (error as Error & Record<string, unknown>)[key];
    }
  }
  return serialized;
}

function sanitizeValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return sanitizeValue(serializeError(value), seen);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, seen));
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    output[key] = isSensitiveKey(key)
      ? REDACTED
      : sanitizeValue((value as Record<string, unknown>)[key], seen);
  }
  return output;
}

// 错误摘要专用：任意 scheme 的 URL 整段换成 [url]（路径/query 里可能带 token），各模块共用这一份。
const SUMMARY_URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，逐个换成空格
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

/** 纯文本去 URL 并截断；null/undefined 视为空串。 */
export function redactUrls(text: unknown, max = 200): string {
  return String(text ?? '')
    .replace(SUMMARY_URL_PATTERN, '[url]')
    .slice(0, max);
}

/**
 * 错误摘要：取 message（非 Error 取自身）→ 去 URL → 截断。
 * stripControl 时顺序为去 URL → 控制字符换空格 → trim → 截断（URL 的 \S+ 会吞掉控制字符，顺序不能换）。
 */
export function errText(
  err: { message?: unknown } | null | undefined,
  { max = 200, stripControl = false }: { max?: number; stripControl?: boolean } = {},
): string {
  const text = String(err?.message ?? err);
  if (!stripControl) return redactUrls(text, max);
  return text
    .replace(SUMMARY_URL_PATTERN, '[url]')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

// 500 出口与启动/关闭链统一脱敏（M2/L4）：去 URL/query/凭证/token/绝对路径/SQL/敏感词，
// 控制字符换空格，单行化并截断 200；绝不保留 URL、路径、query、body、header、cookie 或堆栈。
const ERROR_NAME_MAX = 64;
const ERROR_CODE_MAX = 64;
const ERROR_REQUEST_ID_MAX = 128;
const ERROR_MESSAGE_MAX = 200;
const MESSAGE_SCAN_MAX = 100_000;
const ERROR_QUERY_PATTERN = /\?[^\s"'`<>]+/g;
const ERROR_COOKIE_HEADER_PATTERN =
  /\b(?:set[-_]?cookie|cookie)\s*[:=]\s*[^\s;]+(?:\s*;\s*[^\s;]+)*/gi;
const ERROR_SK_TOKEN_PATTERN = /\bsk-[A-Za-z0-9._-]{4,}/gi;
const ERROR_AUTH_SCHEME_PATTERN = /\b(?:bearer|basic|digest|token)\s+[^\s,;&"'`<>]+/gi;
const ERROR_CREDENTIAL_ASSIGNMENT_PATTERN =
  /\b(?:proxy[-_]?authorization|authorization|cookie|set[-_]?cookie|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|apikey|token|secret(?:\.key)?|password|passwd|pwd|passphrase|credentials?|jwt|session(?:[-_]?id)?|bearer)\b["']?\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?!\[REDACTED\])[^\s,;&"'}\])]+)/gi;
const ERROR_SENSITIVE_WORD_PATTERN =
  /\b(?:secret(?:\.key)?|password|passwd|passphrase|token|authorization|proxy[-_]?authorization|cookie|credentials?|jwt|bearer)\b/gi;
const ERROR_WINDOWS_PATH_PATTERN = /\b[A-Za-z]:[\\/][^\s"'`<>]*/g;
const ERROR_UNC_PATH_PATTERN = /\\\\[^\s"'`<>]+/g;
const ERROR_POSIX_PATH_PATTERN =
  /(^|[^\p{L}\p{N}_.:%])(?:\/(?:[\p{L}\p{N}._~%+-]+\/)*[\p{L}\p{N}._~%+-]+)/gu;
const ERROR_PROTOCOL_RELATIVE_USERINFO_PATTERN = /(^|[^\w:])\/\/[^\s/@"'`<>]+@[^\s"'`<>]+/g;
const ERROR_PROTOCOL_RELATIVE_URL_PATTERN =
  /(^|[^\w:])\/\/(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+(?::\d+)?(?:\/[^\s"'`<>]*)?/g;
const ERROR_SQL_PATTERN =
  /\b(?:select\s+[\s\S]+?\bfrom\b|insert\s+into\b|update\s+\S+\s+set\b|delete\s+from\b|pragma\s+\w+|create\s+(?:table|index|unique)\b|alter\s+table\b|drop\s+(?:table|index)\b)[\s\S]*/gi;

function singleLine(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^\s*at\s+/.test(line)) continue;
    kept.push(trimmed);
  }
  return kept.join(' ');
}

function isJsonishOpen(raw: string, start: number): boolean {
  if (raw[start] === '{') return true;
  if (raw[start] !== '[') return false;
  for (let index = start + 1; index < raw.length && index <= start + 64; index += 1) {
    const ch = raw[index];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;
    return (
      ch === '"' ||
      ch === '{' ||
      ch === '[' ||
      ch === '-' ||
      (ch >= '0' && ch <= '9') ||
      'tfn'.includes(ch)
    );
  }
  return false;
}

function findJsonEnd(raw: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = start; index < raw.length; index += 1) {
    const ch = raw[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
      if (stack.length > 64) return -1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return -1;
      if (!stack.length) return index;
    }
  }
  return -1;
}

function redactJsonBodies(raw: string): string {
  let output = '';
  let index = 0;
  while (index < raw.length) {
    const ch = raw[index];
    if ((ch === '{' || ch === '[') && isJsonishOpen(raw, index)) {
      const end = findJsonEnd(raw, index);
      if (end > index) {
        output += '[body]';
        index = end + 1;
        continue;
      }
    }
    output += ch;
    index += 1;
  }
  return output;
}

function sanitizeFieldText(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(PAT_TOKEN_PATTERN, PAT_TOKEN_REPLACEMENT)
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

export function sanitizeInternalErrorMessage(value: unknown): string {
  const raw = typeof value === 'string' ? value : value == null ? '' : String(value);
  if (!raw) return '';
  const base = redactUrls(singleLine(raw), MESSAGE_SCAN_MAX)
    .replace(ERROR_PROTOCOL_RELATIVE_USERINFO_PATTERN, '$1[url]')
    .replace(ERROR_PROTOCOL_RELATIVE_URL_PATTERN, '$1[url]')
    .replace(ERROR_COOKIE_HEADER_PATTERN, '[REDACTED]');
  const cleaned = redactJsonBodies(base)
    .replace(ERROR_QUERY_PATTERN, '[query]')
    .replace(ERROR_AUTH_SCHEME_PATTERN, '[REDACTED]')
    .replace(ERROR_CREDENTIAL_ASSIGNMENT_PATTERN, '[REDACTED]')
    .replace(ERROR_SK_TOKEN_PATTERN, '[REDACTED]')
    .replace(ERROR_WINDOWS_PATH_PATTERN, '[path]')
    .replace(ERROR_UNC_PATH_PATTERN, '[path]')
    .replace(ERROR_POSIX_PATH_PATTERN, (_match, lead: string) => `${lead}[path]`)
    .replace(ERROR_SQL_PATTERN, '[sql]')
    .replace(ERROR_SENSITIVE_WORD_PATTERN, '[REDACTED]')
    .replace(/\s+/g, ' ');
  return sanitizeFieldText(cleaned, ERROR_MESSAGE_MAX);
}

export interface InternalErrorLogFields {
  name: string;
  message: string;
  code: string;
  requestId?: string;
}

/** 启动/关闭链与 500 出口共用结构化错误字段：只含脱敏 name/message/code/requestId?。 */
export function internalErrorLogFields(
  error: unknown,
  requestId?: unknown,
): InternalErrorLogFields {
  const view = error as { name?: unknown; message?: unknown; code?: unknown } | null | undefined;
  const messageInput = view && typeof view === 'object' && 'message' in view ? view.message : error;
  const fields: InternalErrorLogFields = {
    name: sanitizeFieldText(view?.name || 'Error', ERROR_NAME_MAX) || 'Error',
    message: sanitizeInternalErrorMessage(messageInput),
    code: sanitizeFieldText(view?.code || '', ERROR_CODE_MAX),
  };
  const id = sanitizeFieldText(requestId ?? '', ERROR_REQUEST_ID_MAX);
  if (id) fields.requestId = id;
  return fields;
}

/** 模块 logger：未注入时新建默认 logger；module 始终以调用方源码给的 name 为准。 */
export function moduleLogger(name: string, logger?: unknown): LoggerApi {
  // 边界：注入 logger 以 unknown 进入；既有实现只要求 .child/.info 等最小接口。
  return ((logger as LoggerApi | null | undefined) ?? createLogger()).child({ module: name });
}
