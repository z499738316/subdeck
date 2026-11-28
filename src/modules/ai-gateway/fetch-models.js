import { HttpError } from '../../errors.js';
import { normalizeAiAuthMode } from '../../shared/ai/protocol/index.js';
import { AiUpstreamError } from './errors.js';
import { fetchAiUpstream, readResponseText } from './http.js';
import { firstEnabledKey } from './upstream-keys.js';

/*
 * FetchModels（P1a 1a，01 §3.5）：按当前草稿的连接从上游读取模型列表。
 * - GET {baseUrl}/v1/models（base 以 /v1 结尾时不重复）；只读；
 * - 不写资源、不写 ai_usage_counters/计费；不返回/记录密钥；
 * - 仅 http(s)、禁止 userinfo、禁止重定向、allowPrivate 恒 true（复用网关 guard）；
 * - 401/403、非 JSON、网络/超时、缺 baseUrl/密钥都返回可读错误，不静默成功。
 */

const FETCH_MODELS_TIMEOUT_MS = 15_000;
const EMPTY_LIST = '上游没有返回模型。';
const INVALID_LIST = '上游返回的内容不是模型列表。';

/** 接口地址归一：缺协议补 https，只允许 http(s)，禁止 userinfo，去掉 hash/末尾斜杠。 */
function normalizeBaseUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) return { error: '接口地址不能为空' };
  if (raw.length > 2048) return { error: '接口地址不能超过 2048 个字符' };
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: '接口地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '接口地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) return { error: '接口地址不能包含账号密码' };
  if (!parsed.hostname) return { error: '接口地址缺少域名' };
  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  let normalized = parsed.toString();
  if (!parsed.pathname && !parsed.search) normalized = normalized.replace(/\/$/, '');
  return { value: normalized };
}

function resolveFetchKey(resource, auth, apiKey) {
  if (normalizeAiAuthMode(auth) === 'none') return '';
  const submitted = String(apiKey || '').trim();
  if (submitted) return submitted;
  const entry = resource?.id ? firstEnabledKey(resource.id) : null;
  if (!entry) {
    throw new HttpError(400, '没有启用的密钥，无法获取模型。', {
      code: 'fetch_models_no_key',
    });
  }
  return entry.key;
}

function networkError(error) {
  if (error instanceof HttpError) return error;
  const code = error instanceof AiUpstreamError ? error.upstreamStatus : 0;
  if (code === 401 || code === 403) {
    return new HttpError(400, `密钥被上游拒绝（HTTP ${code}），请检查密钥或鉴权方式。`, {
      code: 'fetch_models_auth',
    });
  }
  const reason =
    error instanceof AiUpstreamError ? error.message : '无法连接上游，请检查接口地址与网络。';
  return new HttpError(502, `无法连接上游：${reason}`, { code: 'fetch_models_network' });
}

function parseModelIds(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, INVALID_LIST, { code: 'fetch_models_invalid' });
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.data;
  if (!Array.isArray(list)) {
    throw new HttpError(502, INVALID_LIST, { code: 'fetch_models_invalid' });
  }
  const ids = [];
  const seen = new Set();
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.id;
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export async function fetchAiModels({ resource = null, baseUrl, auth, apiKey, signal } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (base.error) throw new HttpError(400, base.error, { code: 'fetch_models_base_url' });
  const key = resolveFetchKey(resource, auth, apiKey);
  const ai = {
    baseUrl: base.value,
    auth: normalizeAiAuthMode(auth),
    protocol: 'openai',
    allowPrivate: true,
  };
  let response;
  try {
    response = await fetchAiUpstream({
      ai,
      apiKey: key,
      body: null,
      stream: false,
      signal,
      timeoutMs: FETCH_MODELS_TIMEOUT_MS,
      method: 'GET',
      endpointPath: '/v1/models',
    });
  } catch (error) {
    throw networkError(error);
  }
  let text;
  try {
    text = await readResponseText(response, undefined, { timeoutMs: FETCH_MODELS_TIMEOUT_MS });
  } catch (error) {
    throw networkError(error);
  }
  const models = parseModelIds(text);
  return {
    ok: true,
    baseUrl: base.value,
    models: models.map((id) => ({ id })),
    count: models.length,
    emptyMessage: models.length ? '' : EMPTY_LIST,
  };
}
