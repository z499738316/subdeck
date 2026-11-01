export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const API_BASE = '/deck/api';

async function request(path, options = {}) {
  // 工作台固定挂载在 /deck 下，与同源的 Sub-Store /api 区分开。
  if (path.startsWith('/api/')) path = `${API_BASE}${path.slice(4)}`;
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers,
      body,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new ApiError('网络连接失败，请检查服务是否正常运行', 0, null);
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => '');
  }

  if (!response.ok) {
    const message =
      (data && data.error && data.error.message) ||
      (typeof data === 'string' && data.trim() && data.length < 200 ? data.trim() : '') ||
      `请求失败（${response.status}）`;
    throw new ApiError(message, response.status, data);
  }

  return data;
}

export const api = {
  me: () => request('/api/auth/me'),
  setup: (username, password) =>
    request('/api/auth/setup', { method: 'POST', body: { username, password } }),
  login: (username, password) =>
    request('/api/auth/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),

  resources: () => request('/api/resources'),
  resource: (id) => request(`/api/resources/${id}`),
  createResource: (data) => request('/api/resources', { method: 'POST', body: data }),
  updateResource: (id, data) => request(`/api/resources/${id}`, { method: 'PUT', body: data }),
  deleteResource: (id) => request(`/api/resources/${id}`, { method: 'DELETE' }),
  duplicateResource: (id) => request(`/api/resources/${id}/duplicate`, { method: 'POST' }),
  snippet: (id) => request(`/api/resources/${id}/snippet`),

  aggregates: () => request('/api/aggregates'),
  aggregate: (id) => request(`/api/aggregates/${id}`),
  createAggregate: (data) => request('/api/aggregates', { method: 'POST', body: data }),
  updateAggregate: (id, data) => request(`/api/aggregates/${id}`, { method: 'PUT', body: data }),
  deleteAggregate: (id) => request(`/api/aggregates/${id}`, { method: 'DELETE' }),
  previewAggregate: (data) => request('/api/aggregates/preview', { method: 'POST', body: data }),
  substoreOverview: () => request('/api/substore/overview'),
  embedStatus: () => request('/api/embed/status'),

  settings: () => request('/api/settings'),
  saveSettings: (data) => request('/api/settings', { method: 'PUT', body: data }),
  testAi: () => request('/api/settings/ai/test', { method: 'POST' }),
  changePassword: (data) => request('/api/settings/password', { method: 'PUT', body: data }),

  aiChat: (data, options = {}) => request('/api/ai/chat', { method: 'POST', body: data, ...options }),
};
