import { HttpError } from '../../../infra/errors.js';
import {
  CONTROL_RE,
  HEADER_VALUE_CONTROL_RE,
  HTTP_TOKEN_RE,
  MULTIPART_FIELD_VALUE_LIMIT,
  MULTIPART_HEADER_LIMIT,
} from './multipart-content-type.js';

/**
 * 严格解析单个 part 的 Content-Disposition。
 * 只认 `form-data` 与 `name`/`filename` 两个参数：参数名精确匹配（大小写不敏感），
 * 拒绝 `name = "model"`、未加引号、未知参数、重复参数等歧义写法。
 * 返回 null 表示该 part 头不可信，调用方必须整体拒绝请求。
 */
function parseMultipartDisposition(value) {
  const text = String(value);
  const shape = /^form-data((?:;[ ]?[A-Za-z0-9_*.-]+="[^"]*")*)$/i.exec(text);
  if (!shape) return null;
  const params = new Map();
  const paramRe = /;[ ]?([A-Za-z0-9_*.-]+)="([^"]*)"/g;
  let match;
  while ((match = paramRe.exec(text.slice('form-data'.length)))) {
    const key = match[1].toLowerCase();
    if (key !== 'name' && key !== 'filename') return null;
    if (params.has(key)) return null;
    if (CONTROL_RE.test(match[2])) return null;
    params.set(key, match[2]);
  }
  const name = params.get('name');
  if (!name) return null;
  return {
    name,
    filename: params.has('filename') ? params.get('filename') : null,
    fileLike: params.has('filename'),
  };
}

/** 严格解析 part 头块；只读取 Content-Disposition，其他头忽略但格式必须合法。 */
function parseMultipartHeaderBlock(block) {
  const lines = block.split('\r\n');
  let disposition = null;
  for (const line of lines) {
    if (!line) return null;
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const field = line.slice(0, colon);
    if (!HTTP_TOKEN_RE.test(field)) return null;
    let value = line.slice(colon + 1);
    if (/^[ \t]/.test(value)) value = value.replace(/^[ \t]+/, '');
    if (HEADER_VALUE_CONTROL_RE.test(value)) return null;
    if (field.toLowerCase() === 'content-disposition') {
      if (disposition !== null) return null;
      disposition = value.replace(/[ \t]+$/, '');
    }
  }
  if (disposition === null) return null;
  return parseMultipartDisposition(disposition);
}

/**
 * 严格扫描 multipart：要求标准 CRLF 分隔、每个 part 的 Content-Disposition 可解析。
 * 任何歧义（重复头、空白变体、未知参数、非标准 boundary）都返回 ok:false，
 * 由 ASR 入口返回 400，避免“网关与上游解析结果不一致”导致 model 绕过。
 */
function scanMultipartParts(buffer, boundary) {
  const fail = (error) => ({ ok: false, error, parts: [], boundary, closingStart: -1 });
  if (!Buffer.isBuffer(buffer) || !boundary) return fail('multipart 请求体为空或缺少 boundary');
  const delimiter = Buffer.from(`--${boundary}`);
  const marker = Buffer.from(`\r\n--${boundary}`);
  if (
    buffer.length < delimiter.length ||
    buffer.compare(delimiter, 0, delimiter.length, 0, delimiter.length) !== 0
  ) {
    return fail('multipart 请求体缺少起始 boundary');
  }
  const parts = [];
  let index = 0;
  while (index < buffer.length) {
    if (buffer.compare(delimiter, 0, delimiter.length, index, index + delimiter.length) !== 0) {
      return fail('multipart boundary 不连续');
    }
    const after = index + delimiter.length;
    if (buffer[after] === 45 && buffer[after + 1] === 45) {
      if (!parts.length) return fail('multipart 请求体没有任何 part');
      const tail = buffer.subarray(after + 2);
      if (tail.length && !/^\r\n[ \t\r\n]*$/.test(tail.toString('latin1'))) {
        return fail('multipart 结束标记后存在无法识别的数据');
      }
      return { ok: true, error: '', parts, boundary, closingStart: index };
    }
    if (buffer[after] !== 13 || buffer[after + 1] !== 10) {
      return fail('multipart boundary 后缺少 CRLF');
    }
    const partStart = after + 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', partStart);
    if (headerEnd < 0 || headerEnd - partStart > MULTIPART_HEADER_LIMIT) {
      return fail('multipart part 头缺失或过长');
    }
    const parsed = parseMultipartHeaderBlock(buffer.toString('utf8', partStart, headerEnd));
    if (!parsed) return fail('multipart part 头不合法或存在歧义');
    let next = buffer.indexOf(marker, headerEnd + 4);
    while (next >= 0) {
      const follow = next + marker.length;
      const isPartEnd = buffer[follow] === 13 && buffer[follow + 1] === 10;
      const isClose = buffer[follow] === 45 && buffer[follow + 1] === 45;
      if (isPartEnd || isClose) break;
      next = buffer.indexOf(marker, next + 1);
    }
    if (next < 0) return fail('multipart 请求体缺少结束 boundary');
    parts.push({ ...parsed, valueStart: headerEnd + 4, valueEnd: next });
    index = next + 2;
  }
  return fail('multipart 请求体缺少结束 boundary');
}

/**
 * 判断字段名是否是 `model` 的大小写/空白/百分号编码变体。
 * 标准 multipart 不归一字段名，但不同上游可能 trim/小写/解码；为避免再次出现
 * “本地一个 model、上游另一个 model”，这类变体一律拒绝，而不是当作普通字段。
 */
function isAmbiguousModelFieldName(name) {
  if (name === 'model') return false;
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    /* 非法编码按原文比较 */
  }
  return decoded.trim().toLowerCase() === 'model';
}

/**
 * ASR 入口专用：严格解析并拒绝一切歧义；返回全部 part 与 model 字段列表。
 * 重复 model（含 file-like/普通混合）由调用方统一返回 400。
 */
export function analyzeAsrMultipart(buffer, boundary) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) throw new HttpError(400, `multipart 请求体不合法：${scanned.error}`);
  for (const part of scanned.parts) {
    if (isAmbiguousModelFieldName(part.name)) {
      throw new HttpError(
        400,
        'multipart 中存在 model 字段的大小写/空白/编码变体，无法确定路由模型',
      );
    }
  }
  const modelParts = scanned.parts.filter((part) => part.name === 'model');
  return { ...scanned, modelParts };
}

/**
 * 只解析 multipart 的文本字段用于路由；文件部分不读取、不重建。
 * 返回值只包含需要的小字段，音频字节不进入日志或数据库。
 */
export function extractMultipartFields(buffer, boundary, names = ['model']) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return {};
  const wanted = new Set(names);
  const fields = {};
  for (const part of scanned.parts) {
    if (part.fileLike || !wanted.has(part.name)) continue;
    if (part.valueEnd - part.valueStart > MULTIPART_FIELD_VALUE_LIMIT) continue;
    fields[part.name] = buffer.toString('utf8', part.valueStart, part.valueEnd);
  }
  return fields;
}

/**
 * 返回同名字段的全部值（含重复项与 file-like 混合项）。路由前用它拒绝重复 model，
 * 避免“网关只统计文本字段、上游却看到更多 model”的解析差异。
 */
export function multipartFieldValues(buffer, boundary, name = 'model') {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return [];
  return scanned.parts
    .filter((part) => part.name === name)
    .map((part) =>
      buffer.toString(
        'utf8',
        part.valueStart,
        Math.min(part.valueEnd, part.valueStart + MULTIPART_FIELD_VALUE_LIMIT),
      ),
    );
}

/**
 * 原位改写 multipart 文本字段：只替换该字段的值，boundary、文件字节和
 * 其他字段保持原样。重复字段或 file-like 字段不改写，由调用方拒绝。
 */
export function rewriteMultipartField(buffer, boundary, name, value) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return { body: buffer, changed: false, duplicates: 0 };
  const ranges = scanned.parts.filter((part) => part.name === name && !part.fileLike);
  if (!ranges.length) return { body: buffer, changed: false, duplicates: 0 };
  if (ranges.length > 1) return { body: buffer, changed: false, duplicates: ranges.length };
  const text = String(value ?? '');
  if (!text || CONTROL_RE.test(text)) {
    return { body: buffer, changed: false, duplicates: 1 };
  }
  const [{ valueStart, valueEnd }] = ranges;
  const replacement = Buffer.from(text, 'utf8');
  if (
    replacement.length === valueEnd - valueStart &&
    buffer.compare(replacement, 0, replacement.length, valueStart, valueEnd) === 0
  ) {
    return { body: buffer, changed: false, duplicates: 1 };
  }
  return {
    body: Buffer.concat([buffer.subarray(0, valueStart), replacement, buffer.subarray(valueEnd)]),
    changed: true,
    duplicates: 1,
  };
}

/**
 * ASR 转发前的 model 处理：有 model 字段就原位改写，没有就在结束 boundary 前
 * 注入新的 model part；文件字节与 boundary 不变。上游模型名必须非空且不含控制字符。
 */
export function applyAsrModelField(buffer, multipart, upstreamModel) {
  const value = String(upstreamModel ?? '').trim();
  if (!value || CONTROL_RE.test(value)) return buffer;
  if (multipart.modelParts.length === 1) {
    const [{ valueStart, valueEnd }] = multipart.modelParts;
    const replacement = Buffer.from(value, 'utf8');
    if (
      replacement.length === valueEnd - valueStart &&
      buffer.compare(replacement, 0, replacement.length, valueStart, valueEnd) === 0
    ) {
      return buffer;
    }
    return Buffer.concat([buffer.subarray(0, valueStart), replacement, buffer.subarray(valueEnd)]);
  }
  if (multipart.modelParts.length !== 0) return buffer;
  // closingStart 前是两个字节 CRLF；在此处插入新 part，保留原结束 boundary。
  const insertAt = multipart.closingStart - 2;
  if (insertAt < 0) return buffer;
  const insert = Buffer.from(
    `\r\n--${multipart.boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${value}`,
  );
  return Buffer.concat([buffer.subarray(0, insertAt), insert, buffer.subarray(insertAt)]);
}

/**
 * 取 multipart 中第一个文件部分的字节视图，仅用于本地读取媒体头（如 WAV 时长）。
 * 不复制、不落盘、不记录；调用方不得把返回值写入日志或数据库。
 */
export function extractMultipartFileBuffer(buffer, boundary) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return null;
  const file = scanned.parts.find((part) => part.fileLike);
  return file ? buffer.subarray(file.valueStart, file.valueEnd) : null;
}
