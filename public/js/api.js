export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const API_BASE = '/deck/api';

function withQuery(path, params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

async function request(path, options = {}) {
  // 工作台固定挂载在 /deck 下。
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
  validateResources: () => request('/api/resources/validation'),
  resource: (id) => request(`/api/resources/${id}`),
  resourceAiKey: (id) => request(`/api/resources/${id}/ai-key`),
  resourceAvailability: (id, params) =>
    request(withQuery(`/api/resources/${id}/availability`, params)),
  createResource: (data) => request('/api/resources', { method: 'POST', body: data }),
  importResource: (data) => request('/api/resources/import', { method: 'POST', body: data }),
  updateResource: (id, data) => request(`/api/resources/${id}`, { method: 'PUT', body: data }),
  deleteResource: (id) => request(`/api/resources/${id}`, { method: 'DELETE' }),
  duplicateResource: (id) => request(`/api/resources/${id}/duplicate`, { method: 'POST' }),
  syncResource: (id, data) =>
    request(`/api/resources/${id}/sync`, { method: 'POST', body: data || {} }),
  resourceVersions: (id, params) =>
    request(withQuery(`/api/resources/${id}/versions`, params || {})),
  resourceVersionDiff: (id, from, to) =>
    request(withQuery(`/api/resources/${id}/versions/diff`, { from, to })),
  restoreResourceVersion: (id, versionId, data) =>
    request(`/api/resources/${id}/versions/${versionId}/restore`, {
      method: 'POST',
      body: data,
    }),
  testAiModel: (data) => request('/api/ai/models/test', { method: 'POST', body: data }),
  previewTvbox: (data) => request('/api/tvbox/preview', { method: 'POST', body: data }),

  aggregates: () => request('/api/aggregates'),
  aggregate: (id) => request(`/api/aggregates/${id}`),
  createAggregate: (data) => request('/api/aggregates', { method: 'POST', body: data }),
  updateAggregate: (id, data) => request(`/api/aggregates/${id}`, { method: 'PUT', body: data }),
  setAggregateEnabled: (id, data) =>
    request(`/api/aggregates/${id}/enabled`, { method: 'PATCH', body: data }),
  deleteAggregate: (id) => request(`/api/aggregates/${id}`, { method: 'DELETE' }),
  substoreOverview: () => request('/api/substore/overview'),

  subscriptions: () => request('/api/substore/subscriptions'),
  subscription: (name) =>
    request(`/api/substore/subscriptions/${encodeURIComponent(name)}`),
  createSubscription: (data) =>
    request('/api/substore/subscriptions', { method: 'POST', body: data }),
  updateSubscription: (name, data) =>
    request(`/api/substore/subscriptions/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: data,
    }),
  deleteSubscription: (name) =>
    request(`/api/substore/subscriptions/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  setSubscriptionEnabled: (name, data) =>
    request(`/api/substore/subscriptions/${encodeURIComponent(name)}/enabled`, {
      method: 'PATCH',
      body: data,
    }),
  previewSubscription: (data) =>
    request('/api/substore/subscriptions/preview', { method: 'POST', body: data }),
  copySubscriptionLink: (name, data) =>
    request(`/api/substore/subscriptions/${encodeURIComponent(name)}/link`, {
      method: 'POST',
      ...(data === undefined ? {} : { body: data }),
    }),

  subscriptionChecks: () => request('/api/subscription-checks'),
  subscriptionCheck: (name) =>
    request(`/api/subscription-checks/${encodeURIComponent(name)}`),
  runSubscriptionCheck: (name) =>
    request(`/api/subscription-checks/${encodeURIComponent(name)}/run`, { method: 'POST' }),
  runAllSubscriptionChecks: () =>
    request('/api/subscription-checks/run-all', { method: 'POST' }),
  subscriptionCheckRun: (runId) =>
    request(`/api/subscription-checks/run/${encodeURIComponent(runId)}`),

  bookSourceChecks: (params) => request(withQuery('/api/book-source-checks', params)),
  bookSourceCheck: (hash) =>
    request(`/api/book-source-checks/${encodeURIComponent(hash)}`),
  bookSourceCheckRuns: (limit = 10) =>
    request(withQuery('/api/book-source-checks/runs', { limit })),
  bookSourceCheckRun: (runId) =>
    request(`/api/book-source-checks/runs/${encodeURIComponent(runId)}`),
  startBookSourceCheckRun: (scope) =>
    request('/api/book-source-checks/runs', { method: 'POST', body: { scope } }),
  cancelBookSourceCheckRun: (runId) =>
    request(`/api/book-source-checks/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
  recheckBookSource: (hash) =>
    request(`/api/book-source-checks/${encodeURIComponent(hash)}/check`, { method: 'POST' }),
  estimateBookSourceCheck: (params) =>
    request(withQuery('/api/book-source-checks/estimate', params)),
  previewBookSourceHealthAggregate: (params) =>
    request(withQuery('/api/book-source-checks/aggregate-preview', params)),

  notificationChannels: () => request('/api/notification-channels'),
  createNotificationChannel: (data) =>
    request('/api/notification-channels', { method: 'POST', body: data }),
  updateNotificationChannel: (id, data) =>
    request(`/api/notification-channels/${id}`, { method: 'PUT', body: data }),
  deleteNotificationChannel: (id) =>
    request(`/api/notification-channels/${id}`, { method: 'DELETE' }),
  setNotificationChannelEnabled: (id, data) =>
    request(`/api/notification-channels/${id}/enabled`, { method: 'PATCH', body: data }),
  testNotificationChannel: (id) =>
    request(`/api/notification-channels/${id}/test`, { method: 'POST' }),
  testNotificationDraft: (data) =>
    request('/api/notification-channels/test', { method: 'POST', body: data }),
  notificationDeliveries: () => request('/api/notification-deliveries'),

  settings: () => request('/api/settings'),
  revealAiKey: () => request('/api/settings/ai-key'),
  saveSettings: (data) => request('/api/settings', { method: 'PUT', body: data }),
  testAi: () => request('/api/settings/ai/test', { method: 'POST' }),
  changePassword: (data) => request('/api/settings/password', { method: 'PUT', body: data }),
  previewAiPricing: (data) =>
    request('/api/ai/pricing/preview', { method: 'POST', body: data }),
  aiHolidays: () => request('/api/settings/ai-holidays'),
  saveAiHolidays: (data) =>
    request('/api/settings/ai-holidays', { method: 'PUT', body: data }),
  resetAiHolidays: () =>
    request('/api/settings/ai-holidays/reset', { method: 'POST' }),

  aiChat: (data, options = {}) => request('/api/ai/chat', { method: 'POST', body: data, ...options }),

  trafficStats: (params) => request(withQuery('/api/stats/traffic', params)),
  accessLogs: (params) => request(withQuery('/api/logs/access', params)),
  auditLogs: (params) => request(withQuery('/api/logs/audit', params)),
};
