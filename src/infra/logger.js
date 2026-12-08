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

function normalizeLevel(level) {
  if (typeof level !== 'string' || !Object.hasOwn(LEVELS, level)) {
    throw new RangeError(`非法日志级别：${String(level)}`);
  }
  return level;
}

function defaultDestination() {
  return { write: (line) => process.stdout.write(line) };
}

function adaptArgs(messageInput, contextInput) {
  const context = contextInput && typeof contextInput === 'object' ? { ...contextInput } : {};
  let message;
  if (messageInput instanceof Error) {
    message = messageInput.message;
    context.error = serializeError(messageInput);
  } else {
    message = typeof messageInput === 'string' ? messageInput : String(messageInput);
  }
  return { message, context };
}

function makeLoggerApi(instance) {
  function write(levelName) {
    return (messageInput, contextInput) => {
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

export function createLogger({ level = 'info', sink, base = {} } = {}) {
  if (sink !== undefined && typeof sink !== 'function') {
    throw new TypeError('sink 必须是函数');
  }

  const loggerBase = base && typeof base === 'object' ? { ...base } : {};
  const destination = sink
    ? { write: (line) => sink(String(line).replace(/\n$/, '')) }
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
          const record = {};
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
          );
          return method.apply(this, sanitized);
        },
      },
    },
    destination,
  );

  return makeLoggerApi(instance);
}

function keyWords(key) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .filter(Boolean);
}

function isSensitiveKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  const joined = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (SENSITIVE_JOINED.has(joined)) return true;
  return keyWords(key).some((word) => SENSITIVE_WORDS.has(word));
}

function sanitizeUrl(match) {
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

function decodeQueryName(rawName) {
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName;
  }
}

function isSensitiveQuery(match) {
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
function redactCredentialValue(match, name, separator, value) {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
  return `${name}${separator}${quote}${REDACTED}${quote}`;
}

function sanitizeString(value) {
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

function serializeError(error) {
  const serialized = {
    name: typeof error.name === 'string' ? error.name : 'Error',
    message: typeof error.message === 'string' ? error.message : String(error.message ?? ''),
  };
  if (typeof error.stack === 'string') serialized.stack = error.stack;
  for (const key of Object.keys(error)) {
    if (!Object.hasOwn(serialized, key)) serialized[key] = error[key];
  }
  return serialized;
}

function sanitizeValue(value, seen = new WeakSet()) {
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return sanitizeValue(serializeError(value), seen);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, seen));
  const output = {};
  for (const key of Object.keys(value)) {
    output[key] = isSensitiveKey(key) ? REDACTED : sanitizeValue(value[key], seen);
  }
  return output;
}

// 错误摘要专用：任意 scheme 的 URL 整段换成 [url]（路径/query 里可能带 token），各模块共用这一份。
const SUMMARY_URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，逐个换成空格
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

/** 纯文本去 URL 并截断；null/undefined 视为空串。 */
export function redactUrls(text, max = 200) {
  return String(text ?? '')
    .replace(SUMMARY_URL_PATTERN, '[url]')
    .slice(0, max);
}

/**
 * 错误摘要：取 message（非 Error 取自身）→ 去 URL → 截断。
 * stripControl 时顺序为去 URL → 控制字符换空格 → trim → 截断（URL 的 \S+ 会吞掉控制字符，顺序不能换）。
 */
export function errText(err, { max = 200, stripControl = false } = {}) {
  const text = String(err?.message ?? err);
  if (!stripControl) return redactUrls(text, max);
  return text
    .replace(SUMMARY_URL_PATTERN, '[url]')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

/** 模块 logger：未注入时新建默认 logger；module 始终以调用方源码给的 name 为准。 */
export function moduleLogger(name, logger) {
  return (logger ?? createLogger()).child({ module: name });
}
