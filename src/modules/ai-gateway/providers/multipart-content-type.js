const MULTIPART_BOUNDARY_MAX = 70;
export const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// RFC 2046 bchars：boundary 只允许这些字符，空格只能出现在中间。
const MULTIPART_BOUNDARY_RE = /^[0-9A-Za-z'()+_,\-./:=? ]+$/;
// 用码点拼接而不是带控制字符的正则字面量，满足 no-control-regex；匹配集合与旧值一致。
export const CONTROL_RE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);
// 头值允许 \t（0x09），拒绝其余控制字符；与旧正则的排除集合逐字一致。
export const HEADER_VALUE_CONTROL_RE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(10)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);
export const MULTIPART_HEADER_LIMIT = 16 * 1024;
export const MULTIPART_FIELD_VALUE_LIMIT = 8192;

function multipartTypeError(status, message) {
  return { ok: false, status, message, boundary: '', contentType: '' };
}

function parseQuotedMultipartValue(rest) {
  let end = -1;
  for (let i = 1; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === '\\') {
      return multipartTypeError(400, 'multipart Content-Type 参数不允许转义');
    }
    if (ch === '"') {
      end = i;
      break;
    }
    if (CONTROL_RE.test(ch)) {
      return multipartTypeError(400, 'multipart Content-Type 参数包含控制字符');
    }
  }
  if (end < 0) {
    return multipartTypeError(400, 'multipart Content-Type 参数引号未闭合');
  }
  const value = rest.slice(1, end);
  const remaining = rest.slice(end + 1);
  if (remaining && remaining[0] !== ';') {
    return multipartTypeError(400, 'multipart Content-Type 参数引号后存在多余内容');
  }
  return { ok: true, value, rest: remaining };
}

function parseTokenMultipartValue(rest) {
  const end = rest.indexOf(';');
  const value = end < 0 ? rest : rest.slice(0, end);
  const remaining = end < 0 ? '' : rest.slice(end);
  if (!value || !HTTP_TOKEN_RE.test(value)) {
    return multipartTypeError(400, 'multipart Content-Type 参数值不合法');
  }
  return { ok: true, value, rest: remaining };
}

function parseMultipartParam(rest) {
  if (rest[0] !== ';') {
    return multipartTypeError(400, 'multipart Content-Type 参数格式不合法');
  }
  let tail = rest.slice(1);
  if (tail.startsWith(' ')) tail = tail.slice(1);
  if (!tail) {
    return multipartTypeError(400, 'multipart Content-Type 存在空参数');
  }
  const eq = tail.indexOf('=');
  if (eq <= 0) {
    return multipartTypeError(400, 'multipart Content-Type 参数缺少等号');
  }
  const key = tail.slice(0, eq);
  if (!HTTP_TOKEN_RE.test(key)) {
    return multipartTypeError(400, 'multipart Content-Type 参数名不合法');
  }
  const valueRest = tail.slice(eq + 1);
  const parsed = valueRest.startsWith('"')
    ? parseQuotedMultipartValue(valueRest)
    : parseTokenMultipartValue(valueRest);
  if (!parsed.ok) return parsed;
  return { ok: true, key, lowerKey: key.toLowerCase(), value: parsed.value, rest: parsed.rest };
}

function applyMultipartParam(state, param) {
  const { lowerKey, value, key } = param;
  if (lowerKey === 'boundary') {
    if (state.boundary !== null) {
      return multipartTypeError(400, 'multipart Content-Type 中出现重复 boundary');
    }
    state.boundary = value;
    return null;
  }
  if (lowerKey === 'charset') {
    if (state.charset !== null) {
      return multipartTypeError(400, 'multipart Content-Type 中出现重复 charset');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(value)) {
      return multipartTypeError(400, 'multipart Content-Type 的 charset 不合法');
    }
    state.charset = value;
    return null;
  }
  return multipartTypeError(400, `multipart Content-Type 存在不支持的参数：${key}`);
}

/**
 * 严格解析 ASR 的 Content-Type。
 * 只接受顶层 `multipart/form-data`；boundary 必须恰好一个、非空且符合 RFC 2046 字符集；
 * 只允许 boundary/charset 两个参数，未知参数、重复参数、空白变体、引号转义、
 * 参数值内嵌 `boundary=` 等歧义一律拒绝。返回值里的 contentType 是重建后的
 * canonical 头，转发上游时必须使用它，不能使用客户端原始头。
 * 缺 boundary 返回 415（保持既有契约）；有 boundary 但存在歧义返回 400。
 */
export function parseMultipartContentType(contentType) {
  const text = String(contentType ?? '').trim();
  if (!text) {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  const semicolon = text.indexOf(';');
  const mediaType = (semicolon < 0 ? text : text.slice(0, semicolon)).trim().toLowerCase();
  if (mediaType !== 'multipart/form-data') {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  let rest = semicolon < 0 ? '' : text.slice(semicolon);
  const state = { boundary: null, charset: null };
  while (rest) {
    const parsed = parseMultipartParam(rest);
    if (!parsed.ok) return parsed;
    rest = parsed.rest;
    const failure = applyMultipartParam(state, parsed);
    if (failure) return failure;
  }
  if (state.boundary === null) {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  if (
    state.boundary.length > MULTIPART_BOUNDARY_MAX ||
    !MULTIPART_BOUNDARY_RE.test(state.boundary) ||
    /^ | $/.test(state.boundary)
  ) {
    return multipartTypeError(400, 'multipart boundary 长度或字符集不合法');
  }
  const headerBoundary = HTTP_TOKEN_RE.test(state.boundary)
    ? state.boundary
    : `"${state.boundary}"`;
  return {
    ok: true,
    status: 200,
    message: '',
    boundary: state.boundary,
    contentType: `multipart/form-data; boundary=${headerBoundary}`,
  };
}

/** 从 Content-Type 中提取 multipart boundary；没有或存在歧义则返回空字符串。 */
export function multipartBoundary(contentType) {
  const parsed = parseMultipartContentType(contentType);
  return parsed.ok ? parsed.boundary : '';
}
