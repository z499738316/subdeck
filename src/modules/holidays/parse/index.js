/* S4-23 C2：CN/Timor 文档解析与专属校验；年份边界只在本目录声明。 */
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;
export const MAX_ENTRIES_PER_KIND = 400;

export function parseDateText(value) {
  const text = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, dateText: text };
}

export function truncateText(value, max) {
  return String(value ?? '').slice(0, max);
}

function invalidSchema(message) {
  const error = new Error(message);
  error.code = 'invalid_schema';
  return error;
}

function validateCnEnvelope(parsed, requestedYear) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidSchema('顶层必须是 JSON 对象');
  }
  if (!Number.isInteger(parsed.year) || parsed.year < MIN_YEAR || parsed.year > MAX_YEAR) {
    throw invalidSchema('year 必须是 2000–2100 的整数');
  }
  if (parsed.year !== requestedYear) {
    throw invalidSchema('文件年份与请求年份不一致');
  }
  if (!Array.isArray(parsed.days)) {
    if (!('days' in parsed) && Object.keys(parsed).length === 0) {
      return { notPublished: true };
    }
    throw invalidSchema('days 必须是数组');
  }
  if (parsed.days.length === 0) throw invalidSchema('days 不能为空');
  if (parsed.days.length > MAX_ENTRIES_PER_KIND) {
    throw invalidSchema(`days 不能超过 ${MAX_ENTRIES_PER_KIND} 条`);
  }
}

function parseCnRecords(days, requestedYear) {
  const records = [];
  const seen = new Map();
  for (const item of days) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidSchema('days 条目必须是对象');
    }
    const date = parseDateText(item.date);
    if (!date) throw invalidSchema('日期格式非法或超出 2000–2100');
    if (Math.abs(date.year - requestedYear) > 1) {
      throw invalidSchema('日期超出请求年份前后 1 年范围');
    }
    if (typeof item.isOffDay !== 'boolean') {
      throw invalidSchema('isOffDay 必须是布尔值');
    }
    if (item.name !== undefined && typeof item.name !== 'string') {
      throw invalidSchema('name 必须是字符串');
    }
    if (seen.has(date.dateText) && seen.get(date.dateText) !== item.isOffDay) {
      throw invalidSchema('同一日期 isOffDay 冲突');
    }
    seen.set(date.dateText, item.isOffDay);
    records.push({
      date: date.dateText,
      year: date.year,
      offDay: item.isOffDay,
      name: truncateText(item.name, 100),
    });
  }
  if (!records.some((item) => item.year === requestedYear)) {
    throw invalidSchema('文件未包含请求年份的数据');
  }
  return records;
}

function parseCnPapers(parsed) {
  const papers = [];
  if (parsed.papers !== undefined) {
    if (!Array.isArray(parsed.papers)) {
      throw invalidSchema('papers 必须是数组');
    }
    for (const item of parsed.papers.slice(0, 20)) {
      const url = typeof item === 'string' ? item.trim() : String(item?.url || '').trim();
      if (!url) continue;
      try {
        const parsedUrl = new URL(url);
        if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
          papers.push(url.slice(0, 500));
        }
      } catch {
        /* 溯源字段非法只忽略，不阻断整份数据 */
      }
    }
  }
  return papers;
}

export function parseHolidayCnDocument(parsed, requestedYear) {
  const notPublished = validateCnEnvelope(parsed, requestedYear);
  if (notPublished) return notPublished;
  const records = parseCnRecords(parsed.days, requestedYear);
  const papers = parseCnPapers(parsed);
  return { notPublished: false, records, papers };
}

function timorKeyToDate(key, requestedYear) {
  const match = /^(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const dateText = `${requestedYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return parseDateText(dateText);
}

export function parseTimorDocument(parsed, requestedYear) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidSchema('顶层必须是 JSON 对象');
  }
  if (parsed.code !== 0) {
    if (parsed.code === 404 || parsed.code === '404') return { notPublished: true };
    throw invalidSchema('timor 返回 code 非 0');
  }
  if (!parsed.holiday || typeof parsed.holiday !== 'object' || Array.isArray(parsed.holiday)) {
    if (parsed.holiday === undefined || parsed.holiday === null) {
      return { notPublished: true };
    }
    throw invalidSchema('holiday 必须是对象');
  }
  const keys = Object.keys(parsed.holiday);
  if (keys.length === 0) return { notPublished: true };
  const records = [];
  const seen = new Map();
  for (const key of keys) {
    const item = parsed.holiday[key];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidSchema('holiday 条目必须是对象');
    }
    if (typeof item.holiday !== 'boolean') {
      throw invalidSchema('holiday 必须是布尔值');
    }
    const date = timorKeyToDate(key, requestedYear);
    if (!date) throw invalidSchema('日期键必须是 MM-DD');
    if (item.date !== undefined) {
      const declared = parseDateText(item.date);
      if (!declared || declared.dateText !== date.dateText) {
        throw invalidSchema('date 与日期键不一致');
      }
    }
    if (item.name !== undefined && typeof item.name !== 'string') {
      throw invalidSchema('name 必须是字符串');
    }
    if (seen.has(date.dateText) && seen.get(date.dateText) !== item.holiday) {
      throw invalidSchema('同一日期 holiday 冲突');
    }
    seen.set(date.dateText, item.holiday);
    records.push({
      date: date.dateText,
      year: date.year,
      offDay: item.holiday,
      name: truncateText(item.name, 100),
    });
  }
  if (!records.some((item) => item.year === requestedYear)) {
    throw invalidSchema('文件未包含请求年份的数据');
  }
  return { notPublished: false, records, papers: [] };
}

export function validateFetchedDocumentWithSource(primarySource, source, rawText, requestedYear) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw invalidSchema('响应不是合法 JSON');
  }
  return source === primarySource
    ? parseHolidayCnDocument(parsed, requestedYear)
    : parseTimorDocument(parsed, requestedYear);
}
