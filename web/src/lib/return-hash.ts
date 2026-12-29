/*
 * 未登录往返的回跳地址（批次 3，R1 修订 / threats T-F-05 / 00 裁决「R1 红线修订」）：
 * 保留语义从「剥离全部 query」改为「白名单保留」——仅 `/ai` 的 conversation / run /
 * trigger / proposal / output 五键、值过正整数校验后**重新序列化**（不保存原文）；其余页面与其余
 * query（含 fragment）继续剥离，防 URL token / 外部构造的 query 进会话存储。
 * 站内确有把凭据放 query 的入口（聚合 AI 访问的 token），白名单外一律不保留。
 */
const RETURN_KEY = 'subdeck:return-hash';

/** `/ai` 深链白名单五键（01 §4.4 深链落地；值恒为正整数）；`output` 追加在既有四键之后。 */
const AI_DEEP_LINK_KEYS: ReadonlySet<string> = new Set([
  'conversation',
  'run',
  'trigger',
  'proposal',
  'output',
]);

/** 正整数校验（与前端 use-workbench-url 的 parsePositiveInt 同口径：1–12 位十进制）。 */
function isPositiveInt(value: string | null): value is string {
  return value !== null && /^\d{1,12}$/.test(value) && Number(value) >= 1;
}

/** `/ai` 白名单保留：只保留五键、值过正整数、重新序列化；其余 query 与 fragment 剥离。 */
function safeAiHash(query: string): string | null {
  const params = new URLSearchParams(query);
  const kept = new URLSearchParams();
  for (const key of AI_DEEP_LINK_KEYS) {
    const value = params.get(key);
    if (isPositiveInt(value)) kept.set(key, value);
  }
  const serialized = kept.toString();
  return serialized === '' ? '#/ai' : `#/ai?${serialized}`;
}

/**
 * 白名单保留：路径 `/ai` → 重新序列化的深链 hash；其他安全路径 → 不含 query 的裸路径
 * （既有行为不变）；`/login` 与非 hash 地址 → null。
 */
function safeReturnHash(value: string | null): string | null {
  if (!value || !value.startsWith('#/')) return null;
  const withoutPrefix = value.slice(1);
  const queryStart = withoutPrefix.search(/[?#]/);
  const path = queryStart === -1 ? withoutPrefix : withoutPrefix.slice(0, queryStart);
  if (!path.startsWith('/') || path.startsWith('/login')) return null;
  if (path === '/ai' && queryStart !== -1 && withoutPrefix[queryStart] === '?') {
    const queryEnd = withoutPrefix.indexOf('#', queryStart);
    const query =
      queryEnd === -1
        ? withoutPrefix.slice(queryStart + 1)
        : withoutPrefix.slice(queryStart + 1, queryEnd);
    return safeAiHash(query);
  }
  return `#${path}`;
}

/** 登录前保存回跳地址（白名单保留语义）；隐私模式下忽略写入失败。 */
export function saveReturnHash(hash: string): void {
  const safe = safeReturnHash(hash);
  if (!safe) return;
  try {
    sessionStorage.setItem(RETURN_KEY, safe);
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 读取（回放前再做一次同样的白名单解析，防会话存储被外部改写后带非法值导航）。 */
export function readReturnHash(): string | null {
  try {
    return safeReturnHash(sessionStorage.getItem(RETURN_KEY));
  } catch {
    return null;
  }
}

export function takeReturnHash(): string | null {
  const value = readReturnHash();
  try {
    sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* ignore */
  }
  return value;
}
