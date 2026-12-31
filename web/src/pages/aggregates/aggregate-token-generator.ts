/*
 * 聚合访问密钥生成器（纯函数）：从 aggregate-model 拆出以守住前端单文件规模上限。
 * 统一 `sk-` + 48 位 base62（总长 51）；订阅内部标识沿用旧 URL 安全片段生成器。
 */
export function generateAccessToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const SK_TOKEN_PREFIX = 'sk-';
const SK_TOKEN_BODY_LENGTH = 48;
const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * 统一访问密钥格式：`sk-` + 48 位 base62（总长 51）。
 * 拒绝采样：字节 < 248（62 的整数倍）才接受，避免取模偏差。
 */
export function generateSkAccessToken(): string {
  let body = '';
  while (body.length < SK_TOKEN_BODY_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(SK_TOKEN_BODY_LENGTH));
    for (const byte of bytes) {
      if (byte >= 248) continue;
      body += BASE62_ALPHABET[byte % 62];
      if (body.length === SK_TOKEN_BODY_LENGTH) break;
    }
  }
  return `${SK_TOKEN_PREFIX}${body}`;
}
