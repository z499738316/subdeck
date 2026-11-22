/*
 * 脱敏错误码白名单（1.25.0）。
 * 只允许把下面这些底层网络/TLS 码写进 subscription_checks.error_code；
 * 其它异常码、异常 message、URL、路径、查询串与 token 一律不落库。
 * 分类可以读取更多原始码（只用于判断阶段），但落库值必须命中白名单。
 */
const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_TLS_INVALID_PROTOCOL_VERSION',
  'ERR_TLS_PROTOCOL_VERSION_CONFLICT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'EPROTO',
]);

const DNS_ERROR_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
]);

export const PROBE_ERROR_CODES = new Set([
  ...TLS_ERROR_CODES,
  ...DNS_ERROR_CODES,
  ...NETWORK_ERROR_CODES,
]);

/* 具体连接错误优先于 undici 的包装码，便于测试与用户定位阶段。 */
const SPECIFIC_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
]);

export function classifySafeUrlError(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  if (message.includes('不合法') || message.includes('只支持') || message.includes('账号密码')) {
    return 'invalid_url';
  }
  return 'invalid_url';
}

/** 收集异常链里的原始错误码，只用于分类，绝不直接落库。 */
function collectRawErrorCodes(err, out = [], depth = 0) {
  if (!err || depth > 4) return out;
  const code = String(err.code || '').toUpperCase();
  if (code) out.push(code);
  if (Array.isArray(err.errors)) {
    for (const nested of err.errors) collectRawErrorCodes(nested, out, depth + 1);
  }
  const cause = err.cause;
  if (cause && cause !== err) collectRawErrorCodes(cause, out, depth + 1);
  return out;
}

function isTlsCode(code) {
  if (TLS_ERROR_CODES.has(code)) return true;
  // 未列入白名单的同类错误码仍按 TLS 阶段归类，但不会落库。
  return (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code.startsWith('UNABLE_TO_')
  );
}

function pickStoredErrorCode(kind, rawCodes) {
  const whitelisted = rawCodes.filter((code) => PROBE_ERROR_CODES.has(code));
  if (!whitelisted.length) return '';
  if (kind === 'dns') {
    return whitelisted.find((code) => DNS_ERROR_CODES.has(code)) || '';
  }
  if (kind === 'tls') {
    return (
      whitelisted.find((code) => TLS_ERROR_CODES.has(code)) ||
      whitelisted.find((code) => isTlsCode(code)) ||
      ''
    );
  }
  // connect：优先记录具体的底层码，其次才是 undici 包装码。
  return (
    whitelisted.find((code) => SPECIFIC_NETWORK_CODES.has(code)) ||
    whitelisted.find((code) => NETWORK_ERROR_CODES.has(code)) ||
    ''
  );
}

/**
 * 把 fetch 异常映射到稳定 errorKind + 白名单 errorCode。
 * 分类边界（与 1.24.0 语义一致）：
 * - AbortError / TimeoutError（体检预算耗尽、未收到响应头）→ timeout；
 * - DNS 解析失败 → dns；
 * - 证书/握手类（CERT_*、ERR_TLS_*、ERR_SSL_*、UNABLE_TO_*、EPROTO）→ tls；
 * - ETIMEDOUT / UND_ERR_CONNECT_TIMEOUT 属于 TCP 连接阶段超时 → connect，
 *   由 errorCode 让界面细分「连接超时」，不归入整次体检预算超时的 timeout；
 * - 其它连接阶段失败 → connect，未知错误同样不得显示为正常。
 */
export function classifyProbeError(err) {
  const rawCodes = collectRawErrorCodes(err);
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return { kind: 'timeout', errorCode: pickStoredErrorCode('timeout', rawCodes) };
  }
  if (rawCodes.some((code) => DNS_ERROR_CODES.has(code))) {
    return { kind: 'dns', errorCode: pickStoredErrorCode('dns', rawCodes) };
  }
  if (rawCodes.some(isTlsCode)) {
    return { kind: 'tls', errorCode: pickStoredErrorCode('tls', rawCodes) };
  }
  return { kind: 'connect', errorCode: pickStoredErrorCode('connect', rawCodes) };
}
