/*
 * 资源归一化的通用校验（S4-5 从 src/resources.js 搬移）：访问密钥最短长度、
 * 来源链接四项校验（长度 → 解析 → 协议 → 账号密码）。
 * 只做同步的格式校验，不做私网/DNS 判断；外呼时的 SSRF 防线在 src/tvbox.js 的拉取侧校验。
 */

export function checkAccessToken(accessToken: string, errors: string[]) {
  if (accessToken && accessToken.length < 6) {
    errors.push('访问密钥至少需要 6 个字符');
  }
}

export function checkSourceUrl(sourceUrl: string, errors: string[]) {
  if (sourceUrl.length > 2048) {
    errors.push('来源链接不能超过 2048 个字符');
  } else {
    let parsedSource: URL | null = null;
    try {
      parsedSource = new URL(sourceUrl);
    } catch {
      errors.push('来源链接不是合法的 URL');
    }
    if (parsedSource) {
      if (parsedSource.protocol !== 'http:' && parsedSource.protocol !== 'https:') {
        errors.push('来源链接只支持 http/https 地址');
      }
      if (parsedSource.username || parsedSource.password) {
        errors.push('来源链接不能包含账号密码');
      }
    }
  }
}
