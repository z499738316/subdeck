/*
 * 安全出站目标标记（纯函数，无 IO）。
 *
 * SSRF 校验阶段把「本次解析出的地址」附在 URL 对象上；统一出站传输
 * （src/infra/outbound-http.js）读取该标记，把同一份地址交给 undici 连接，
 * 避免校验与连接各解析一次（DNS rebinding）。
 *
 * 标记只挂在内存对象上，不改变 URL 的字符串形态；调用方仍可正常使用
 * .href/.origin/.hostname 等接口。
 */
const SAFE_TARGET = Symbol.for('subdeck.safe-target');

interface ResolvedAddress {
  address: string;
  family: number;
}

interface SafeTarget {
  allowPrivate: boolean;
  addresses: ReadonlyArray<ResolvedAddress> | null;
}

interface SafeTargetOptions {
  allowPrivate?: boolean;
  addresses?: ReadonlyArray<{ address: string; family: number }> | null;
}

/**
 * 附加安全目标信息并返回同一个 URL。
 */
export function attachSafeTarget(
  url: URL,
  { allowPrivate = false, addresses = null }: SafeTargetOptions = {},
): URL {
  Object.defineProperty(url, SAFE_TARGET, {
    value: Object.freeze({
      allowPrivate: Boolean(allowPrivate),
      addresses: Array.isArray(addresses)
        ? Object.freeze(
            addresses.map((item) =>
              Object.freeze({ address: String(item.address), family: Number(item.family) || 0 }),
            ),
          )
        : null,
    }),
    configurable: true,
  });
  return url;
}

/**
 * 读取附加的安全目标信息；普通 URL/字符串/其它输入返回 null。
 */
export function readSafeTarget(value: unknown): SafeTarget | null {
  if (!value || typeof value !== 'object') return null;
  // 边界：symbol 属性只由 attachSafeTarget 写入，这里按内部标记读取。
  return (value as Record<symbol, SafeTarget | undefined>)[SAFE_TARGET] || null;
}

const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * 受信目标可接受的 URL 形态：仅 http/https 且不带账号密码（纯函数，无 IO）。
 * 返回 null 表示通过，否则返回固定原因（'protocol' | 'userinfo'）。
 * 私网/DNS 校验不在这里：受信目标按既有口径跳过。
 */
export function checkTargetUrl(url: URL): 'protocol' | 'userinfo' | null {
  if (!SUPPORTED_PROTOCOLS.has(url.protocol)) return 'protocol';
  if (url.username || url.password) return 'userinfo';
  return null;
}

function trustedTargetError(message: string): Error & { code: string } {
  // 边界：Error 扩展 code 字段是既有对外契约（ERR_TRUSTED_TARGET）。
  const error = new Error(message) as Error & { code: string };
  error.code = 'ERR_TRUSTED_TARGET';
  return error;
}

/**
 * 受信目标（管理员配置的 Sub-Store/VM 地址等）：不做私网校验，
 * 但协议与账号密码口径与严格校验一致；传输层仍会单次解析并把结果绑定到连接。
 * 只用于既有口径本就不校验私网的调用方，不得用于用户可控 URL。
 * 错误为固定文案，不回显原 URL（可能含账号密码）。
 */
export function trustedTarget(value: unknown): URL {
  let url: URL;
  try {
    url = value instanceof URL ? value : new URL(String(value));
  } catch {
    throw trustedTargetError('受信目标 URL 不合法');
  }
  const invalid = checkTargetUrl(url);
  if (invalid === 'protocol') throw trustedTargetError('受信目标只支持 http/https 地址');
  if (invalid === 'userinfo') throw trustedTargetError('受信目标不能包含账号密码');
  return attachSafeTarget(url, { allowPrivate: true, addresses: null });
}
