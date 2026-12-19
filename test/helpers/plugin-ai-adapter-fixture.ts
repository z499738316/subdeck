/*
 * 主仓库最小 ai-adapter 测试插件（动态生成，不入库）：阶段 B OpenAI 兼容面（/v1/models、
 * /v1/chat/completions 流式/非流式、错误映射、输出前换号、输出后不重放）、自管 Key 与
 * 插件页面脱敏账号/额度摘要（/plugin-api）。不实现 WorkBuddy 业务，不使用真实凭据。
 */
const AI_ADAPTER_ENTRY = `
let hostApi;
let accounts = [
  { id: 'primary', models: ['model-a', 'model-b'], quotaRemaining: 1000, coolingUntil: 0, secret: 'wk_test_upstream_primary_secret' },
  { id: 'backup', models: ['model-a', 'model-b'], quotaRemaining: 500, coolingUntil: 0, secret: 'wk_test_upstream_backup_secret' },
];
const API_KEY = '__API_KEY__';
const UPSTREAM_URL = 'http://127.0.0.1:__UPSTREAM_PORT__/v1/chat/completions';
export async function activate(host) { hostApi = host; }
export async function deactivate() {}
function sanitizeAccounts() {
  return accounts.map((a) => ({ id: a.id, models: [...a.models], quotaRemaining: a.quotaRemaining, coolingUntil: a.coolingUntil }));
}
function clientKey(request) {
  const auth = String(request.headers.authorization || '');
  const bearer = auth.replace(/^Bearer\\s+/i, '').trim();
  return bearer || String(request.headers['x-api-key'] || '').trim();
}
async function readRequestBody(request, limit = 2 * 1024 * 1024) {
  let total = 0; const chunks = [];
  for await (const chunk of request.body) {
    total += chunk.length;
    if (total > limit) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
function errorBody(code, type, message) {
  return { error: { message: message || code, type, param: null, code } };
}
function sendError(response, status, code, type, headers = {}) {
  response.status(status);
  response.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  return response.end(JSON.stringify(errorBody(code, type)));
}
function mapUpstreamError(response, status, headers, text) {
  let code = '';
  try { code = String((JSON.parse(text).error || {}).code || ''); } catch {}
  if (status === 400) return code === 'content_policy_violation'
    ? sendError(response, 400, 'content_policy_violation', 'invalid_request_error')
    : sendError(response, 400, 'invalid_request_error', 'invalid_request_error');
  if (status === 401 || status === 403) return sendError(response, 503, 'service_unavailable', 'server_error');
  if (status === 402) return sendError(response, 402, 'quota_exceeded', 'insufficient_quota');
  if (status === 404) return sendError(response, 404, 'model_not_found', 'invalid_request_error');
  if (status === 429) return sendError(response, 429, 'rate_limit_exceeded', 'rate_limit_error', { 'retry-after': String(headers['retry-after'] || '1') });
  if (status >= 500) return sendError(response, 502, 'upstream_error', 'server_error');
  return sendError(response, 502, 'upstream_error', 'server_error');
}
function scenarioFor(prompt) {
  if (prompt.includes('switch-primary')) return 'primary-429';
  if (prompt.includes('upstream-500')) return 'upstream-500';
  if (prompt.includes('upstream-moderation')) return 'moderation';
  if (prompt.includes('upstream-quota')) return 'quota';
  if (prompt.includes('upstream-429')) return 'always-429';
  if (prompt.includes('upstream-unauth')) return 'unauth';
  if (prompt.includes('slow-stream')) return 'slow-stream';
  if (prompt.includes('cut-after-first')) return 'cut-after-first';
  if (prompt.includes('upstream-hang')) return 'hang';
  return '';
}
function precheckPrompt(response, prompt) {
  if (prompt.includes('client-moderation')) { sendError(response, 400, 'content_policy_violation', 'invalid_request_error'); return false; }
  if (prompt.includes('client-quota')) { sendError(response, 402, 'quota_exceeded', 'insufficient_quota'); return false; }
  if (prompt.includes('client-429')) { sendError(response, 429, 'rate_limit_exceeded', 'rate_limit_error', { 'retry-after': '2' }); return false; }
  if (prompt.includes('client-no-account')) { sendError(response, 503, 'service_unavailable', 'server_error'); return false; }
  return true;
}
async function callUpstream(account, scenario, body, stream, signal) {
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + account.secret, 'x-account': account.id };
  if (scenario) headers['x-mock-scenario'] = scenario;
  return hostApi.http.stream({
    url: UPSTREAM_URL,
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, stream }),
    signal,
  });
}
async function readUpstreamText(upstream) {
  let text = '';
  try { for await (const chunk of upstream.body) text += Buffer.from(chunk).toString('utf8'); } catch {}
  return text;
}
async function streamUpstream(response, upstream, signal) {
  response.status(200);
  response.setHeader('content-type', upstream.headers['content-type'] || 'text/event-stream');
  let started = false;
  try {
    for await (const chunk of upstream.body) {
      if (signal.aborted) break;
      await response.write(chunk);
      started = true;
    }
    await response.end();
  } catch (e) {
    if (signal.aborted) { try { await response.end(); } catch {} return; }
    if (started) {
      const frame = 'data: ' + JSON.stringify(errorBody('upstream_error', 'upstream_error', '上游响应中断')) + '\\n\\n';
      try { await response.write(frame); await response.end(); } catch {}
      return;
    }
    response.status(504);
    response.setHeader('content-type', 'application/json; charset=utf-8');
    try { await response.end(JSON.stringify(errorBody('upstream_timeout', 'server_error'))); } catch {}
  }
}
async function handleChat(request, response) {
  const raw = await readRequestBody(request);
  if (raw === null) return sendError(response, 400, 'invalid_request_error', 'invalid_request_error');
  let body;
  try { body = JSON.parse(raw); } catch { return sendError(response, 400, 'invalid_request_error', 'invalid_request_error'); }
  if (!body || typeof body !== 'object' || typeof body.model !== 'string' || !Array.isArray(body.messages) || body.messages.length === 0) {
    return sendError(response, 400, 'invalid_request_error', 'invalid_request_error');
  }
  const prompt = body.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join(' ');
  if (!precheckPrompt(response, prompt)) return;
  const available = accounts.filter((a) => a.quotaRemaining > 0 && a.coolingUntil <= Date.now() && a.models.includes(body.model));
  if (available.length === 0) return sendError(response, 404, 'model_not_found', 'invalid_request_error');
  const stream = body.stream === true;
  const scenario = scenarioFor(prompt);
  const candidates = scenario === 'primary-429' ? available.slice(0, 2) : [available[0]];
  let attempt = 0;
  for (const account of candidates) {
    attempt += 1;
    let upstream;
    try {
      upstream = await callUpstream(account, scenario, body, stream, request.signal);
    } catch (e) {
      if (request.signal.aborted) { try { await response.end(); } catch {} return; }
      return sendError(response, 504, 'upstream_timeout', 'server_error');
    }
    if (upstream.status >= 400) {
      const errorText = await readUpstreamText(upstream);
      if (scenario === 'primary-429' && upstream.status === 429 && attempt < candidates.length) continue;
      return mapUpstreamError(response, upstream.status, upstream.headers, errorText);
    }
    if (!stream) {
      const text = await readUpstreamText(upstream);
      response.status(upstream.status);
      response.setHeader('content-type', 'application/json; charset=utf-8');
      return response.end(text);
    }
    return streamUpstream(response, upstream, request.signal);
  }
  return sendError(response, 503, 'service_unavailable', 'server_error');
}
export async function handleHttp(request, response) {
  const key = clientKey(request);
  if (key !== API_KEY) return sendError(response, 401, 'invalid_api_key', 'authentication_error');
  if (request.method === 'GET' && request.path === '/v1/models') {
    const models = [];
    const seen = new Set();
    for (const account of accounts) {
      if (account.quotaRemaining <= 0 || account.coolingUntil > Date.now()) continue;
      for (const model of account.models) {
        if (!seen.has(model)) { seen.add(model); models.push({ id: model, object: 'model', created: 1700000000, owned_by: 'plugin' }); }
      }
    }
    return response.json(200, { object: 'list', data: models });
  }
  if (request.method === 'POST' && request.path === '/v1/chat/completions') return handleChat(request, response);
  return sendError(response, 404, 'invalid_request_error', 'invalid_request_error');
}
function applyAccounts(input) {
  if (!Array.isArray(input) || input.length > 10) return false;
  const next = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') return false;
    const models = Array.isArray(item.models) ? item.models.filter((m) => typeof m === 'string') : [];
    const quotaRemaining = Number.isFinite(Number(item.quotaRemaining)) ? Number(item.quotaRemaining) : 0;
    const coolingUntil = Number.isFinite(Number(item.coolingUntil)) ? Number(item.coolingUntil) : 0;
    next.push({ id: item.id, models, quotaRemaining, coolingUntil, secret: 'wk_test_upstream_' + item.id });
  }
  accounts = next;
  return true;
}
export async function handleApi(request) {
  if (request.path === '/accounts' && request.method === 'GET') {
    return { status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: sanitizeAccounts() }) };
  }
  if (request.path === '/accounts' && request.method === 'POST') {
    let parsed = {};
    try { parsed = JSON.parse(request.body || '{}'); } catch { parsed = {}; }
    if (!applyAccounts(parsed.accounts)) {
      return { status: 422, contentType: 'application/json', body: JSON.stringify(errorBody('invalid_request_error', 'invalid_request_error')) };
    }
    return { status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: sanitizeAccounts() }) };
  }
  return { status: 404, contentType: 'application/json', body: JSON.stringify(errorBody('not_found', 'invalid_request_error')) };
}
`;

export const AI_ADAPTER_TEST_KEY = 'wbk_test_adapter_fake_key';

export function aiAdapterEntry(upstreamPort: number, apiKey = AI_ADAPTER_TEST_KEY): string {
  return AI_ADAPTER_ENTRY.replaceAll('__UPSTREAM_PORT__', String(upstreamPort)).replaceAll(
    '__API_KEY__',
    apiKey,
  );
}

export function aiAdapterManifest(id: string, upstreamPort: number): Record<string, unknown> {
  return {
    apiVersion: 'host.v1',
    id,
    name: `AI 适配器 ${id}`,
    version: '1.0.0',
    type: 'ai-adapter',
    entry: 'index.mjs',
    description: '最小 AI 适配器测试插件',
    compatibility: { subdeck: '>=4.24.0' },
    permissions: {
      network: [`127.0.0.1:${upstreamPort}`],
      allowPrivateNetwork: true,
      hostApi: ['http.request', 'log.write'],
      publicHttp: true,
    },
    ui: { entry: 'ui/index.html' },
    configSchema: [],
    configReload: 'restart',
  };
}
