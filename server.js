import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, DATA_DIR } from './src/paths.js';
import {
  db,
  findResourceById,
  findResourceBySlug,
  listResourceRows,
  insertResource,
  updateResource,
  deleteResource,
  rowToResource,
} from './src/db.js';
import {
  isInitialized,
  ensureAdminPassword,
  initializeAdmin,
  createSession,
  getSession,
  destroySession,
  verifyAdminPassword,
  verifyAdminCredentials,
  getAdminUsername,
  isValidAdminUsername,
  setAdminUsername,
  setAdminPassword,
  checkLoginAllowed,
  recordLoginFailure,
  clearLoginFailures,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
} from './src/auth.js';
import {
  getSettingsForClient,
  updateSettings,
  readAiConfig,
  getPublicBaseUrl,
} from './src/settings.js';
import {
  KIND_INFO,
  normalizeResourceInput,
  computeStats,
  renderPublicContent,
  uniqueSlug,
} from './src/resources.js';
import {
  listAggregates,
  findAggregateById,
  findAggregateBySlug,
  insertAggregate,
  updateAggregate,
  deleteAggregate,
  normalizeAggregateInput,
  serializeAggregate,
  previewAggregateConfig,
  fetchAggregateFormat,
  getAggregateFormats,
  resolveAggregateFormat,
} from './src/aggregates.js';
import {
  getSubStoreOverview,
  getSubStoreFrontendUrl,
  isSubStoreConfigured,
  setSubStoreFrontendUrl,
} from './src/substore.js';
import { startSubStoreFrontendServer } from './src/frontend-static.js';
import { isSubStoreApiPath, proxySubStoreRequest } from './src/substore-proxy.js';
import { runAiChat, testAiConnection } from './src/ai.js';
import { HttpError } from './src/errors.js';
import { safeEqual, sha1 } from './src/crypto.js';

const VERSION = '1.6.3';
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const BODY_LIMIT = 8 * 1024 * 1024;
const COOKIE_DOMAIN = String(process.env.COOKIE_DOMAIN || '').trim();
let subStoreFrontendServer = null;

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const CSP_BASE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'";

// 工作台以同源 iframe 嵌入 Sub-Store；只有带 cd_embed=1 的面板允许被框。
function isEmbeddedAppRequest(req) {
  try {
    const url = new URL(req.url, 'http://localhost');
    return url.searchParams.get('cd_embed') === '1';
  } catch {
    return false;
  }
}

function isDeckPath(pathname) {
  return pathname === '/deck' || pathname.startsWith('/deck/');
}

function cspFor(req) {
  if (isEmbeddedAppRequest(req)) {
    return `${CSP_BASE}; frame-src 'self'; frame-ancestors 'self'`;
  }
  return `${CSP_BASE}; frame-src 'self'; frame-ancestors 'none'`;
}

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: { message, ...extra } });
}

function sendText(res, status, text, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function isSecure(req) {
  if (req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https';
}

function cookieDomainPart() {
  if (!COOKIE_DOMAIN || !/^\.?[A-Za-z0-9.-]+$/.test(COOKIE_DOMAIN)) return '';
  return `Domain=${COOKIE_DOMAIN}`;
}

function setSessionCookie(req, res, token) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    cookieDomainPart(),
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE}`,
  ].filter(Boolean);
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    cookieDomainPart(),
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ].filter(Boolean);
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getAuth(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE] || '';
  return { token, session: getSession(token) };
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function publicBaseFor(req) {
  const configured = String(getPublicBaseUrl() || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return `${isSecure(req) ? 'https' : 'http'}://${req.headers.host || 'localhost'}`;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, '请求体过大');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function serializeResource(resource, { includeContent = true } = {}) {
  const { content, ...rest } = resource;
  const out = {
    ...rest,
    publicPath: KIND_INFO[resource.kind]?.publicPath(resource) || `/raw/${resource.slug}.txt`,
    stats: computeStats(resource),
  };
  if (includeContent) out.content = content;
  return out;
}

function getConfigSnippet(resource) {
  const baseUrl = getSettingsForClient().publicBaseUrl || 'https://你的域名';
  const pathName = KIND_INFO[resource.kind]?.publicPath(resource) || '';
  const tokenQuery = resource.accessToken ? `?token=${encodeURIComponent(resource.accessToken)}` : '';
  return [
    'rule-providers:',
    `  ${resource.slug}:`,
    '    type: http',
    '    behavior: ' + resource.behavior,
    '    format: ' + resource.format,
    `    url: "${baseUrl}${pathName}${tokenQuery}"`,
    `    interval: ${resource.interval}`,
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* API 处理函数                                                        */
/* ------------------------------------------------------------------ */

async function handleSetup(req, res) {
  if (isInitialized()) throw new HttpError(409, '服务已初始化，请直接登录');
  const body = await readJson(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!isValidAdminUsername(username)) {
    throw new HttpError(400, '账号需要 3 到 32 个字符，且不能包含空格');
  }
  if (password.length < 6) {
    throw new HttpError(400, '密码至少需要 6 个字符');
  }
  if (password.length > 128) {
    throw new HttpError(400, '密码不能超过 128 个字符');
  }

  const created = await initializeAdmin(username, password);
  if (!created) throw new HttpError(409, '服务已初始化，请直接登录');

  const ip = clientIp(req);
  clearLoginFailures(ip);
  const token = createSession();
  setSessionCookie(req, res, token);
  sendJson(res, 201, { ok: true, username });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  if (!isInitialized()) throw new HttpError(503, '服务尚未初始化');
  const ip = clientIp(req);
  if (!checkLoginAllowed(ip)) {
    throw new HttpError(429, '尝试次数过多，请 1 分钟后再试');
  }
  const ok = await verifyAdminCredentials(body.username, body.password);
  if (!ok) {
    recordLoginFailure(ip);
    throw new HttpError(401, '账号或密码错误');
  }
  clearLoginFailures(ip);
  const token = createSession();
  setSessionCookie(req, res, token);
  sendJson(res, 200, { ok: true });
}

async function handleLogout(req, res) {
  const { token } = getAuth(req);
  destroySession(token);
  clearSessionCookie(req, res);
  sendJson(res, 200, { ok: true });
}

async function handleMe(req, res) {
  const { session } = getAuth(req);
  sendJson(res, 200, {
    authenticated: Boolean(session),
    initialized: isInitialized(),
    version: VERSION,
    username: session ? getAdminUsername() : '',
  });
}

async function handleListResources(req, res) {
  const items = listResourceRows().map((row) => {
    const resource = rowToResource(row);
    return serializeResource(resource, { includeContent: false });
  });
  sendJson(res, 200, { items });
}

async function handleGetResource(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, '资源不存在');
  sendJson(res, 200, { resource: serializeResource(resource) });
}

async function handleCreateResource(req, res) {
  const body = await readJson(req);
  const { errors, warnings, value } = normalizeResourceInput(body);
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
  if (findResourceBySlug(value.slug)) {
    throw new HttpError(409, `标识「${value.slug}」已被使用`, { errors: ['标识已被使用'] });
  }
  const created = insertResource(value);
  sendJson(res, 201, { resource: serializeResource(created), warnings });
}

async function handleUpdateResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在');

  const body = await readJson(req);
  const force = Boolean(body.force);
  if (body.revision !== undefined && Number(body.revision) !== existing.revision && !force) {
    throw new HttpError(409, '该资源已在其他地方被修改', {
      resource: serializeResource(existing),
    });
  }

  const { errors, warnings, value } = normalizeResourceInput(body, existing);
  value.kind = existing.kind; // 类型创建后不可变更，避免公开路径错乱
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });

  const clash = findResourceBySlug(value.slug);
  if (clash && clash.id !== existing.id) {
    throw new HttpError(409, `标识「${value.slug}」已被使用`, { errors: ['标识已被使用'] });
  }

  const updated = updateResource(existing.id, value);
  sendJson(res, 200, { resource: serializeResource(updated), warnings });
}

async function handleDeleteResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在');
  deleteResource(existing.id);
  sendJson(res, 200, { ok: true });
}

async function handleDuplicateResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在');
  const copy = {
    ...existing,
    slug: uniqueSlug(`${existing.slug}-copy`),
    name: `${existing.name} 副本`,
  };
  const created = insertResource(copy);
  sendJson(res, 201, { resource: serializeResource(created) });
}

async function handleGetSettings(req, res) {
  sendJson(res, 200, { settings: getSettingsForClient() });
}

async function handleRevealAiKey(req, res) {
  const { apiKey } = readAiConfig();
  sendJson(res, 200, { apiKey });
}

async function handleUpdateSettings(req, res) {
  const body = await readJson(req);
  if (typeof body.publicBaseUrl === 'string' && body.publicBaseUrl.trim()) {
    if (!/^https?:\/\/[^\s]+$/i.test(body.publicBaseUrl.trim())) {
      throw new HttpError(400, '公开地址必须以 http:// 或 https:// 开头');
    }
  }
  const settings = updateSettings(body);
  sendJson(res, 200, { settings });
}

async function handleTestAi(req, res) {
  const result = await testAiConnection();
  sendJson(res, 200, result);
}

async function handleChangePassword(req, res) {
  const body = await readJson(req);
  const current = String(body.currentPassword || '');
  const next = String(body.newPassword || '');
  const username = body.username === undefined ? undefined : String(body.username).trim();
  if (!(await verifyAdminPassword(current))) {
    throw new HttpError(400, '当前密码不正确');
  }

  const usernameChanged = username !== undefined && username !== getAdminUsername();
  const passwordChanged = Boolean(next);
  if (!usernameChanged && !passwordChanged) {
    throw new HttpError(400, '没有需要更新的内容');
  }
  if (usernameChanged && !isValidAdminUsername(username)) {
    throw new HttpError(400, '账号需要 3 到 32 个字符，且不能包含空格');
  }
  if (passwordChanged && next.length < 6) {
    throw new HttpError(400, '新密码至少需要 6 个字符');
  }

  if (usernameChanged) setAdminUsername(username);

  if (passwordChanged) {
    await setAdminPassword(next);
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true, message: '密码已更新，请重新登录' });
    return;
  }

  sendJson(res, 200, { ok: true, message: '管理员账号已更新' });
}

async function handleAiChat(req, res) {
  const body = await readJson(req);
  let resource = null;
  if (body.resourceId !== undefined && body.resourceId !== null && body.resourceId !== '') {
    resource = findResourceById(body.resourceId);
    if (!resource) throw new HttpError(404, '资源不存在');
  }
  const currentContent = typeof body.currentContent === 'string' ? body.currentContent : undefined;
  const result = await runAiChat({
    messages: body.messages,
    resource,
    content: currentContent,
    desiredKind: body.desiredKind,
  });
  sendJson(res, 200, result);
}

async function handleSnippet(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, '资源不存在');
  if (resource.kind !== 'mihomo_rules') throw new HttpError(400, '只有规则集可以生成 rule-providers 片段');
  sendJson(res, 200, { snippet: getConfigSnippet(resource) });
}

/* ------------------------------------------------------------------ */
/* 订阅聚合                                                            */
/* ------------------------------------------------------------------ */

async function handleListAggregates(req, res) {
  sendJson(res, 200, {
    items: listAggregates().map(serializeAggregate),
    formats: getAggregateFormats(),
  });
}

async function handleGetAggregate(req, res, { params }) {
  const aggregate = findAggregateById(params[0]);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  sendJson(res, 200, { aggregate: serializeAggregate(aggregate) });
}

async function handleCreateAggregate(req, res) {
  const body = await readJson(req);
  const { errors, warnings, value } = normalizeAggregateInput(body);
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
  if (findAggregateBySlug(value.slug)) {
    throw new HttpError(409, `标识「${value.slug}」已被使用`, { errors: ['标识已被使用'] });
  }
  const created = insertAggregate(value);
  sendJson(res, 201, { aggregate: serializeAggregate(created), warnings });
}

async function handleUpdateAggregate(req, res, { params }) {
  const existing = findAggregateById(params[0]);
  if (!existing) throw new HttpError(404, '聚合配置不存在');

  const body = await readJson(req);
  const force = Boolean(body.force);
  if (body.revision !== undefined && Number(body.revision) !== existing.revision && !force) {
    throw new HttpError(409, '该聚合配置已在其他地方被修改', {
      aggregate: serializeAggregate(existing),
    });
  }

  const { errors, warnings, value } = normalizeAggregateInput(body, existing);
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });

  const clash = findAggregateBySlug(value.slug);
  if (clash && clash.id !== existing.id) {
    throw new HttpError(409, `标识「${value.slug}」已被使用`, { errors: ['标识已被使用'] });
  }

  const updated = updateAggregate(existing.id, value);
  sendJson(res, 200, { aggregate: serializeAggregate(updated), warnings });
}

async function handleDeleteAggregate(req, res, { params }) {
  const existing = findAggregateById(params[0]);
  if (!existing) throw new HttpError(404, '聚合配置不存在');
  deleteAggregate(existing.id);
  sendJson(res, 200, { ok: true });
}

async function handlePreviewAggregate(req, res) {
  const body = await readJson(req);
  const result = await previewAggregateConfig(body, publicBaseFor(req));
  sendJson(res, 200, result);
}

async function handleSubStoreOverview(req, res) {
  const overview = await getSubStoreOverview();
  sendJson(res, 200, overview);
}

async function handleEmbedStatus(req, res) {
  const configured = isSubStoreConfigured();
  sendJson(res, 200, {
    configured,
    substoreConfigured: configured,
  });
}

/* ------------------------------------------------------------------ */
/* 路由表                                                              */
/* ------------------------------------------------------------------ */

const apiRoutes = [
  { method: 'POST', path: '/api/auth/setup', auth: false, handler: handleSetup },
  { method: 'POST', path: '/api/auth/login', auth: false, handler: handleLogin },
  { method: 'POST', path: '/api/auth/logout', auth: false, handler: handleLogout },
  { method: 'GET', path: '/api/auth/me', auth: false, handler: handleMe },
  { method: 'GET', path: '/api/resources', auth: true, handler: handleListResources },
  { method: 'POST', path: '/api/resources', auth: true, handler: handleCreateResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleGetResource },
  { method: 'PUT', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleUpdateResource },
  { method: 'DELETE', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleDeleteResource },
  { method: 'POST', path: /^\/api\/resources\/(\d+)\/duplicate$/, auth: true, handler: handleDuplicateResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)\/snippet$/, auth: true, handler: handleSnippet },
  { method: 'GET', path: '/api/aggregates', auth: true, handler: handleListAggregates },
  { method: 'POST', path: '/api/aggregates', auth: true, handler: handleCreateAggregate },
  { method: 'POST', path: '/api/aggregates/preview', auth: true, handler: handlePreviewAggregate },
  { method: 'GET', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleGetAggregate },
  { method: 'PUT', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleUpdateAggregate },
  { method: 'DELETE', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleDeleteAggregate },
  { method: 'GET', path: '/api/substore/overview', auth: true, handler: handleSubStoreOverview },
  { method: 'GET', path: '/api/embed/status', auth: true, handler: handleEmbedStatus },
  { method: 'GET', path: '/api/settings', auth: true, handler: handleGetSettings },
  { method: 'GET', path: '/api/settings/ai-key', auth: true, handler: handleRevealAiKey },
  { method: 'PUT', path: '/api/settings', auth: true, handler: handleUpdateSettings },
  { method: 'POST', path: '/api/settings/ai/test', auth: true, handler: handleTestAi },
  { method: 'PUT', path: '/api/settings/password', auth: true, handler: handleChangePassword },
  { method: 'POST', path: '/api/ai/chat', auth: true, handler: handleAiChat },
];

async function handleApi(req, res, pathname) {
  for (const route of apiRoutes) {
    if (route.method !== req.method) continue;
    let params;
    if (typeof route.path === 'string') {
      if (route.path !== pathname) continue;
      params = [];
    } else {
      const match = pathname.match(route.path);
      if (!match) continue;
      params = match.slice(1);
    }

    if (route.auth) {
      const { session } = getAuth(req);
      if (!session) {
        sendError(res, 401, '请先登录');
        return;
      }
    }

    await route.handler(req, res, { params });
    return;
  }
  sendError(res, 404, '接口不存在');
}

/* ------------------------------------------------------------------ */
/* 公开订阅端点                                                        */
/* ------------------------------------------------------------------ */

function getPublicAggregate(req, slug, query) {
  const aggregate = findAggregateBySlug(slug);
  if (!aggregate || !aggregate.enabled) return null;
  if (aggregate.accessToken) {
    const provided =
      query.get('token') || req.headers['x-access-token'] || req.headers['x-token'] || '';
    if (!safeEqual(aggregate.accessToken, String(provided))) return null;
  }
  return aggregate;
}

function queryFlag(query, name) {
  const value = String(query.get(name) || '').toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function sendPublicContent(req, res, body, contentType, extraHeaders = {}) {
  const etag = `"${sha1(body)}"`;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
    ...extraHeaders,
  };

  const inm = String(req.headers['if-none-match'] || '');
  if (inm && inm.split(',').map((value) => value.trim()).includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  headers['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function sendAggregateContent(req, res, aggregate, format, query) {
  try {
    const result = await fetchAggregateFormat(aggregate, format, {
      includeUnsupportedProxy: queryFlag(query, 'includeUnsupportedProxy'),
      prettyYaml: queryFlag(query, 'prettyYaml'),
      noFlow: queryFlag(query, 'noFlow'),
    });
    const headers = {
      'X-ConfigDeck-Format': format.id,
      'X-ConfigDeck-Mode': result.passthrough ? 'passthrough' : 'aggregate',
    };
    sendPublicContent(req, res, result.content, format.contentType, headers);
  } catch (err) {
    console.error(`[aggregate] 「${aggregate.name}」格式 ${format.id} 生成失败:`, err.message);
    sendText(res, 502, 'Format Unavailable');
  }
}

async function handlePublicAggregate(req, res, slug, query) {
  const aggregate = getPublicAggregate(req, slug, query);
  if (!aggregate) {
    sendText(res, 404, 'Not Found');
    return;
  }

  const format = resolveAggregateFormat('mihomo');
  await sendAggregateContent(req, res, aggregate, format, query);
}

async function handlePublicAggregateFormat(req, res, slug, query) {
  const aggregate = getPublicAggregate(req, slug, query);
  if (!aggregate) {
    sendText(res, 404, 'Not Found');
    return;
  }

  const format = resolveAggregateFormat(query.get('target'));
  if (!format) {
    sendText(res, 400, 'Unsupported Format');
    return;
  }

  await sendAggregateContent(req, res, aggregate, format, query);
}

async function handlePublic(req, res, pathname, query) {
  let match;
  let expectedKind;
  if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await handlePublicAggregate(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)$/))) {
    await handlePublicAggregateFormat(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/rules\/([A-Za-z0-9._-]+)\.list$/))) {
    expectedKind = 'mihomo_rules';
  } else if ((match = pathname.match(/^\/tvbox\/([A-Za-z0-9._-]+)\.json$/))) {
    expectedKind = 'tvbox_json';
  } else if ((match = pathname.match(/^\/raw\/([A-Za-z0-9._-]+)\.txt$/))) {
    expectedKind = 'raw';
  } else {
    return false;
  }

  const resource = findResourceBySlug(match[1]);
  const notFound = () => {
    sendText(res, 404, 'Not Found');
    return true;
  };
  if (!resource || !resource.enabled || resource.kind !== expectedKind) return notFound();

  if (resource.accessToken) {
    const provided =
      query.get('token') || req.headers['x-access-token'] || req.headers['x-token'] || '';
    if (!safeEqual(resource.accessToken, String(provided))) return notFound();
  }

  const { body, contentType } = renderPublicContent(resource);
  const etag = `"${sha1(body)}"`;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
    'Last-Modified': new Date(resource.updatedAt).toUTCString(),
  };

  const inm = String(req.headers['if-none-match'] || '');
  if (inm && inm.split(',').map((s) => s.trim()).includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  headers['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (rel === '/') rel = '/index.html';
  const filePath = path.resolve(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) return false;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const data = fs.readFileSync(filePath);
  const noCache = ext === '.html' || ext === '.js' || ext === '.css';
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
  };
  if (ext === '.html') headers['Content-Security-Policy'] = cspFor(req);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!isEmbeddedAppRequest(req)) res.setHeader('X-Frame-Options', 'DENY');

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }
  const pathname = url.pathname;

  try {
    // 1. 工作台固定在同源 /deck 下：登录页、面板静态文件与 API。
    if (isDeckPath(pathname)) {
      const deckPath = pathname === '/deck' ? '/index.html' : pathname.slice('/deck'.length);
      if (deckPath === '/api' || deckPath.startsWith('/api/')) {
        await handleApi(req, res, deckPath);
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (serveStatic(req, res, deckPath || '/index.html')) return;
      }
      sendText(res, 404, 'Not Found');
      return;
    }

    // 2. 已发布的规则集 / 影视仓源 / 聚合订阅始终公开，带 token 的照常校验。
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (await handlePublic(req, res, pathname, url.searchParams)) return;
    }

    // 3. 未配置 Sub-Store 时保留独立工作台模式。
    if (!isSubStoreConfigured()) {
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (serveStatic(req, res, pathname)) return;
      }
      sendText(res, 404, 'Not Found');
      return;
    }

    const authenticated = Boolean(getAuth(req).session);
    const isApi = isSubStoreApiPath(pathname);

    // 4. 未登录时把当前地址直接渲染成登录页，不再跳转到别的端口。
    if (!authenticated) {
      if (isApi) {
        sendJson(res, 401, {
          status: 'failed',
          error: { message: '请先登录' },
        });
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (serveStatic(req, res, '/index.html')) return;
      }
      sendText(res, 404, 'Not Found');
      return;
    }

    // 5. 登录后当前地址就是改版 Sub-Store，没有重定向，也没有 cd_app 参数。
    proxySubStoreRequest(req, res, url);
  } catch (err) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    if (err instanceof HttpError) {
      sendError(res, err.status, err.message, err.extra);
      return;
    }
    console.error('[server] 未处理的错误:', err);
    sendError(res, 500, '服务器内部错误');
  }
});

async function main() {
  await ensureAdminPassword((line) => console.log(line));

  // 构建了带扩展的 Sub-Store 前端时，由内置静态服务托管；否则沿用 SUBSTORE_FRONTEND_URL。
  const frontend = await startSubStoreFrontendServer();
  if (frontend) {
    subStoreFrontendServer = frontend.server;
    setSubStoreFrontendUrl(frontend.url);
  }

  server.listen(PORT, HOST, () => {
    const ai = readAiConfig();
    console.log('');
    console.log(`  ConfigDeck v${VERSION} 已启动`);
    console.log(`  访问地址: http://localhost:${PORT}`);
    console.log(`  数据目录: ${DATA_DIR}`);
    console.log(`  AI 助手: ${ai.apiKey ? `已配置（${ai.model || '未设置模型'}）` : '未配置'}`);
    if (isSubStoreConfigured()) {
      console.log(`  Sub-Store: ${process.env.SUBSTORE_API_URL}`);
      console.log(`  管理前端: ${getSubStoreFrontendUrl()}`);
      console.log('  登录后直接进入改版 Sub-Store（无跳转、无 cd_app 参数）');
    } else {
      console.log('  Sub-Store: 未配置（设置 SUBSTORE_API_URL 与 SUBSTORE_FRONTEND_URL 或 SUBSTORE_FRONTEND_DIST 后启用）');
    }
    console.log('');
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[server] 端口 ${PORT} 已被占用，请设置 PORT 环境变量或停止占用进程`);
    } else {
      console.error('[server] 启动失败:', err);
    }
    process.exit(1);
  });

  const shutdown = () => {
    console.log('\n[server] 正在关闭…');
    let remaining = 1 + (subStoreFrontendServer ? 1 : 0);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    };
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) finish();
    };
    server.close(done);
    if (subStoreFrontendServer) subStoreFrontendServer.close(done);
    setTimeout(finish, 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
