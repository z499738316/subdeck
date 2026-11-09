import { URL } from 'node:url';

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

// 字符串内嵌凭证名：大小写不敏感，支持 -/_ 分隔与 accessToken/apiKey 连写。
const CREDENTIAL_NAME =
  'proxy[-_]?authorization|authorization|access[-_]?token|refresh[-_]?token|id[-_]?token|credentials?|signature|password|passwd|api[-_]?key|apikey|token|secret|pwd|auth|sign|sig|cookie|jwt|key';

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

function defaultSink(line) {
  process.stdout.write(`${line}\n`);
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

function buildRecord(level, messageInput, contextInput, base) {
  const source = contextInput && typeof contextInput === 'object' ? { ...contextInput } : {};
  let message;
  if (messageInput instanceof Error) {
    message = messageInput.message;
    source.error = serializeError(messageInput);
  } else {
    message = typeof messageInput === 'string' ? messageInput : String(messageInput);
  }

  const { requestId, module: moduleName, ...context } = source;
  const record = {
    level,
    time: new Date().toISOString(),
    message: sanitizeString(message),
  };
  Object.assign(record, sanitizeValue(base));
  if (requestId !== undefined) record.requestId = sanitizeString(String(requestId));
  if (moduleName !== undefined) record.module = sanitizeString(String(moduleName));
  record.context = sanitizeValue(context);
  return record;
}

export function createLogger({ level = 'info', sink, base = {} } = {}) {
  if (sink !== undefined && typeof sink !== 'function') {
    throw new TypeError('sink 必须是函数');
  }

  let currentLevelName = normalizeLevel(level);
  const currentSink = sink ?? defaultSink;
  const loggerBase = base && typeof base === 'object' ? { ...base } : {};

  function write(levelName, messageInput, contextInput) {
    if (LEVELS[levelName] < LEVELS[currentLevelName]) return;
    const record = buildRecord(levelName, messageInput, contextInput, loggerBase);
    currentSink(JSON.stringify(record));
  }

  return {
    debug: (messageInput, contextInput) => write('debug', messageInput, contextInput),
    info: (messageInput, contextInput) => write('info', messageInput, contextInput),
    warn: (messageInput, contextInput) => write('warn', messageInput, contextInput),
    error: (messageInput, contextInput) => write('error', messageInput, contextInput),
    child(bindings = {}) {
      return createLogger({
        level: currentLevelName,
        sink: currentSink,
        base: {
          ...loggerBase,
          ...(bindings && typeof bindings === 'object' ? bindings : {}),
        },
      });
    },
    setLevel(nextLevel) {
      currentLevelName = normalizeLevel(nextLevel);
    },
  };
}
