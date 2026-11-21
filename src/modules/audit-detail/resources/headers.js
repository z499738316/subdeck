function bookSourceHeaderInfo(content) {
  const info = { keys: new Set(), signature: '', parsed: false };
  let parsed;
  try {
    parsed = JSON.parse(String(content || ''));
  } catch {
    return info;
  }
  if (!Array.isArray(parsed)) return info;
  info.parsed = true;
  const parts = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const header = item.header;
    if (typeof header === 'string' && header.trim()) {
      let headerValue;
      try {
        headerValue = JSON.parse(header);
      } catch {
        parts.push(`raw:${header}`);
        continue;
      }
      if (headerValue && typeof headerValue === 'object' && !Array.isArray(headerValue)) {
        for (const key of Object.keys(headerValue).sort()) info.keys.add(key);
        parts.push(
          Object.keys(headerValue)
            .sort()
            .map((key) => `${key}=${JSON.stringify(headerValue[key])}`)
            .join('&'),
        );
      }
    } else if (header && typeof header === 'object' && !Array.isArray(header)) {
      for (const key of Object.keys(header).sort()) info.keys.add(key);
      parts.push(
        Object.keys(header)
          .sort()
          .map((key) => `${key}=${JSON.stringify(header[key])}`)
          .join('&'),
      );
    }
  }
  info.signature = parts.join('|');
  return info;
}

export function createBookSourceHeaderAudit({ pushSecret }) {
  function pushBookSourceHeaderChanges(changes, beforeContent, afterContent) {
    const before = bookSourceHeaderInfo(beforeContent);
    const after = bookSourceHeaderInfo(afterContent);
    const beforeKeys = [...before.keys].sort();
    const afterKeys = [...after.keys].sort();
    if (before.signature === after.signature) return;
    const keysEqual =
      beforeKeys.length === afterKeys.length &&
      beforeKeys.every((key, index) => key === afterKeys[index]);
    if (!keysEqual) {
      changes.push({
        field: 'bookSourceHeaders',
        label: '书源请求头',
        type: 'headers',
        from: beforeKeys.slice(0, 20),
        to: afterKeys.slice(0, 20),
      });
      return;
    }
    // 键名相同、仅值变化：只记状态，绝不落值。
    pushSecret(changes, { field: 'bookSourceHeaders', label: '书源请求头', change: 'updated' });
  }
  return { pushBookSourceHeaderChanges };
}
