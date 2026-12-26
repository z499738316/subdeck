/*
 * 上游网络错误固定类别映射（批次 5 自 upstream-client 抽出满足行数上限）：
 * 只按传输错误码归类，不透传 cause.message，避免端点解析地址/端口进入错误面。
 */

/** 网络异常的只读视图（code 来自底层传输/Node 错误）。 */
type ErrorCodeView = {
  code?: unknown;
  cause?: { code?: unknown } | null;
};
/*
 * 连接失败的固定类别：只按错误码归类，不透传 cause.message，
 * 避免把端点解析地址/端口带进界面、日志或审计。
 */
const NETWORK_ERROR_CATEGORIES = [
  {
    label: '域名解析失败',
    codes: ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL', 'EAI_NODATA'],
  },
  { label: '连接被拒绝', codes: ['ECONNREFUSED'] },
  {
    label: '连接超时',
    codes: [
      'ETIMEDOUT',
      'ESOCKETTIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
    ],
  },
];
const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'CERT_UNTRUSTED',
  'HOSTNAME_MISMATCH',
  'EPROTO',
]);
const TLS_ERROR_PREFIXES = ['CERT_', 'ERR_TLS_', 'ERR_SSL_'];

export function connectionErrorLabel(err: unknown) {
  // 异常对象边界：base 用可选链读取 code/cause.code，这里保持读同一组字段。
  const view = err as ErrorCodeView | null | undefined;
  const codes = [view?.code, view?.cause?.code].filter(
    (code): code is string => typeof code === 'string',
  );
  if (codes.includes('ERR_TRUSTED_TARGET')) return '接口地址无效';
  if (
    codes.some(
      (code) =>
        TLS_ERROR_CODES.has(code) || TLS_ERROR_PREFIXES.some((prefix) => code.startsWith(prefix)),
    )
  ) {
    return '证书或 TLS 校验失败';
  }
  for (const category of NETWORK_ERROR_CATEGORIES) {
    if (codes.some((code) => category.codes.includes(code))) return category.label;
  }
  return '其它网络错误';
}
