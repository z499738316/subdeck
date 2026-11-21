/*
 * family 探测结果分类（S4-19 自 src/family.js 原样移出，纯函数零改动）：
 * HTTP 状态码 → online/auth/error；fetch 异常 → timeout/dns/tls/network。
 */

function classifyStatusCode(statusCode) {
  if (statusCode >= 200 && statusCode < 400) return 'online';
  if (statusCode === 401 || statusCode === 403) return 'auth';
  return 'error';
}

function classifyFetchError(err, aborted) {
  if (aborted) return 'timeout';
  const code = String(err?.cause?.code || err?.code || '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  if (
    code.startsWith('ERR_TLS') ||
    code.includes('CERT_') ||
    code.includes('UNABLE_TO_VERIFY') ||
    code.includes('SELF_SIGNED')
  ) {
    return 'tls';
  }
  return 'network';
}

export { classifyFetchError, classifyStatusCode };
