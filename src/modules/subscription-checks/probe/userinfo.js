function parseNonNegativeInt(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * 解析 subscription-userinfo。缺失/非法字段返回 null，绝不补 0。
 * expire: 秒级时间戳；13 位按毫秒处理；0 表示无到期时间。
 */
export function parseSubscriptionUserInfo(raw) {
  const text = String(raw || '').trim();
  const result = {
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfoPresent: Boolean(text),
  };
  if (!text) return result;

  const fields = new Map();
  for (const part of text.split(/[;,]/)) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (key) fields.set(key, value);
  }

  result.upload = parseNonNegativeInt(fields.get('upload'));
  result.download = parseNonNegativeInt(fields.get('download'));
  result.total = parseNonNegativeInt(fields.get('total'));
  const rawExpire = parseNonNegativeInt(fields.get('expire'));
  if (rawExpire !== null) {
    if (rawExpire === 0) result.expire = 0;
    else if (String(rawExpire).length >= 13) result.expire = rawExpire;
    else result.expire = rawExpire * 1000;
  }
  return result;
}
