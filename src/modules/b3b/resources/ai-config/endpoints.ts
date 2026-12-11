/*
 * AI 上游接口地址归一化（S4-4 从 src/resources.js 搬移）。
 * src/resources.js 以同名再导出 normalizeAiBaseUrl。
 *
 * 端点配置自 P1a 端点归属模型行后按行归一（见 ai-config/models.js）；
 * 本模块只保留 baseUrl 与单条端点路径的语法归一，供按行校验复用。
 */

/** baseUrl 归一结果：成功时 value 为归一地址、parsed 为 URL 对象；失败时只有 error。 */
export type AiBaseUrlResult = {
  error?: string;
  value?: string;
  parsed?: URL;
};

/** 端点路径归一结果：成功时 value 为安全路径。 */
export type AiEndpointPathResult = {
  error?: string;
  value?: string;
};

/** 归一化 AI 上游接口地址；缺少协议时补 https://，去掉末尾斜杠与 hash。 */
export function normalizeAiBaseUrl(value: unknown): AiBaseUrlResult {
  let raw = String(value ?? '').trim();
  if (!raw) return { error: '接口地址不能为空' };
  if (raw.length > 2048) return { error: '接口地址不能超过 2048 个字符' };
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: '接口地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '接口地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) {
    return { error: '接口地址不能包含账号密码' };
  }
  if (!parsed.hostname) return { error: '接口地址缺少域名' };

  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  let normalized = parsed.toString();
  if (!parsed.pathname && !parsed.search) normalized = normalized.replace(/\/$/, '');
  return { value: normalized, parsed };
}

/**
 * 校验单条端点路径（01 §3.3 冻结）：必须是安全 `/...` 路径。
 * 不接受相对路径、完整 URL、协议相对地址、查询串或 .. 段；
 * 不要求标准端点后缀，任意安全的 `/...` 均可。
 */
export function normalizeAiEndpointPath(value: unknown): AiEndpointPathResult {
  const path = String(value ?? '').trim();
  if (!path) return { error: '端点路径不能为空' };
  if (path.length > 512) return { error: '端点路径不能超过 512 个字符' };
  if (!path.startsWith('/')) return { error: '端点路径必须以 / 开头' };
  if (path.startsWith('//')) return { error: '端点路径不能以 // 开头' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
    return { error: '端点路径不能包含协议' };
  }
  // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符、空格和 DEL
  if (/[\u0000- \u007f]/.test(path)) {
    return { error: '端点路径不能包含空白或控制字符' };
  }
  if (path.includes('?') || path.includes('#')) {
    return { error: '端点路径不能包含查询串或锚点' };
  }
  if (path.includes('\\')) return { error: '端点路径不能包含反斜杠' };
  if (path.split('/').some((segment) => segment === '..')) {
    return { error: '端点路径不能包含 ..' };
  }
  return { value: path };
}
