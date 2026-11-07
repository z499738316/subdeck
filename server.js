import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, DATA_DIR } from './src/paths.js';
import {
  resolveClientIp,
  refreshTrustProxyHosts,
  TRUST_PROXY_HOST_REFRESH_MS,
  TRUSTED_PROXY_SOCKET,
} from './src/client-ip.js';
import {
  db,
  findResourceById,
  findResourceBySlug,
  findResourceRowById,
  listResourceRows,
  insertResource,
  updateResource,
  deleteResource,
  applyResourceSync,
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
  beginLoginAttempt,
  finishLoginAttempt,
  abandonLoginAttempt,
  clearLoginFailures,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
} from './src/auth.js';
import {
  ExpressionError,
  previewPricingExpression,
} from './src/ai-pricing.js';
import {
  describeHolidayCalendar,
  saveHolidayOverrides,
  resetHolidayOverrides,
} from './src/ai-holidays.js';
import {
  getSettingsForClient,
  updateSettings,
  readAiConfig,
  getPublicBaseUrl,
  getIcpNumber,
  getPoliceNumber,
  validateVersionRetention,
} from './src/settings.js';
import {
  normalizeAiModelConfig,
  normalizeResourceInput,
  computeStats,
  renderPublicContent,
  resourcePublicPath,
  uniqueSlug,
} from './src/resources.js';
import {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  normalizeRuleType,
} from './src/legado-rules.js';
import {
  buildTvboxAggregateBody,
  buildTvboxMergedBody,
  previewTvboxAggregate,
} from './src/tvbox-aggregates.js';
import {
  listAggregates,
  findAggregateById,
  findAggregateBySlug,
  findAggregateBySlugAndKind,
  insertAggregate,
  updateAggregate,
  deleteAggregate,
  normalizeAggregateInput,
  aggregateSubscriptionNames,
  serializeAggregate,
  previewAggregateConfig,
  buildRulesAggregateContent,
  buildBookSourceAggregateContent,
  fetchAggregateFormat,
  getAggregateFormats,
  resolveAggregateFormat,
} from './src/aggregates.js';
import {
  getSubStoreOverview,
  isSubStoreConfigured,
  setSubStoreApiUrl,
  listSubscriptionSummaries,
  listSubscriptionDetails,
  getSubscription,
  getSubscriptionAuditSnapshot,
  createSubscription,
  updateSubscription,
  deleteSubscription,
  setSubscriptionEnabled,
  previewSubscription,
  listCollectionSummaries,
  aggregateCollectionName,
  ensureAggregateCollection,
  deleteAggregateCollection,
  subscriptionAccessInfo,
  subscriptionAccessTokenForLink,
  findHiddenSubscriptionLink,
  syncHiddenLinkAccessToken,
} from './src/substore.js';
import {
  startEmbeddedSubStore,
  stopEmbeddedSubStore,
  getEmbeddedSubStoreStatus,
} from './src/substore-embedded.js';
import { runAiChat, testAiConnection } from './src/ai.js';
import {
  AiUpstreamError,
  collectGatewayTokens,
  handleChatCompletionsRequest,
  handleCountTokensRequest,
  handleMessagesRequest,
  handleResponsesRequest,
  sendAnthropicError,
  sendGatewayInfo,
  sendModel,
  sendModels,
  sendOpenAiError,
  setGatewayRequestId,
  testAiUpstream,
  validateAnthropicVersionHeader,
} from './src/ai-gateway.js';
import { recordAiGatewayFailure } from './src/ai-gateway-alerts.js';
import { importResourceFromUrl } from './src/resource-import.js';
import { auditResources } from './src/resource-audit.js';
import { startResourceSync } from './src/resource-sync.js';
import {
  cleanupAllResourceVersions,
  diffResourceVersions,
  listResourceVersions,
  recordVersionSafe,
  restoreResourceVersion,
  startVersionRetention,
} from './src/versions.js';
import {
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  getRun,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  runSubscriptionCheck,
  startRunAll,
  startSubscriptionChecks,
} from './src/subscription-checks.js';
import {
  createChannel,
  deleteChannel,
  getChannel,
  listChannels,
  listDeliveries,
  setChannelEnabled,
  testDraftChannel,
  testSavedChannel,
  updateChannel,
  channelAuditState,
} from './src/notifications.js';
import {
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
  credentialsUpdateAudit,
  notificationCreateAudit,
  notificationDeleteAudit,
  notificationToggleAudit,
  notificationUpdateAudit,
  resourceCreateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
  resourceUpdateAudit,
  settingsUpdateAudit,
  setupAudit,
  subscriptionCreateAudit,
  subscriptionDeleteAudit,
  subscriptionToggleAudit,
  subscriptionUpdateAudit,
} from './src/audit-detail.js';
import {
  cancelBookSourceCheckRun,
  estimateBookSourceCheckScope,
  getBookSourceCheckDetail,
  getBookSourceCheckOverview,
  getBookSourceCheckRun,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  runSingleBookSourceCheck,
  startBookSourceCheckRun,
  startBookSourceChecks,
} from './src/book-source-checks.js';
import {
  flushAccessLogs,
  getResourceAvailability,
  getTrafficStats,
  listAccessLogs,
  listAuditLogs,
  recordAuditLog,
  setAccessContext,
  startLogRetention,
  trackAccess,
} from './src/logs.js';
import { HttpError } from './src/errors.js';
import { decryptSecret, encryptSecret, safeEqual, sha1 } from './src/crypto.js';

const VERSION = '1.29.0';
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const BODY_LIMIT = 8 * 1024 * 1024;
const AI_BODY_LIMIT = 32 * 1024 * 1024;
const COOKIE_DOMAIN = String(process.env.COOKIE_DOMAIN || '').trim();
// 可选的 Unix socket：仅用于反向代理。TCP 端口仍用于直连和健康检查。
const PROXY_SOCKET = String(process.env.PROXY_SOCKET || '').trim();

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

function isDeckPath(pathname) {
  return pathname === '/deck' || pathname.startsWith('/deck/');
}

function cspFor() {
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
  return resolveClientIp(req);
}

/**
 * 记录后台操作审计。detail 只放结构化摘要，不能放密码、API Key、
 * 订阅地址或其他敏感内容。
 */
function audit(req, action, {
  targetType = '',
  targetId = null,
  targetName = '',
  detail = {},
  username,
} = {}) {
  recordAuditLog({
    action,
    targetType,
    targetId,
    targetName,
    detail,
    username: username === undefined ? getAdminUsername() : username,
    ip: clientIp(req),
    userAgent: req.headers['user-agent'] || '',
  });
}

function publicBaseFor(req) {
  const configured = String(getPublicBaseUrl() || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return `${isSecure(req) ? 'https' : 'http'}://${req.headers.host || 'localhost'}`;
}

async function readJson(req, limit = BODY_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求体过大');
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
    publicPath: resourcePublicPath(resource),
    stats: computeStats(resource),
  };
  if (includeContent) out.content = content;
  return out;
}

/* 规则 / TVBox / 书源订阅与书源合集使用同一个公开路径前缀，slug 不能互相遮蔽。 */
function aggregateConflictsWithResource(
  aggregateKind,
  resourceKind,
  aggregateRuleType = RULE_TYPE_PROXY,
  resourceRuleType = RULE_TYPE_PROXY
) {
  return (
    (aggregateKind === 'rules' &&
      resourceKind === 'rules' &&
      normalizeRuleType(aggregateRuleType) === normalizeRuleType(resourceRuleType)) ||
    (aggregateKind === 'tvbox' && resourceKind === 'tvbox_json') ||
    (aggregateKind === 'book_source' && resourceKind === 'legado_book_source')
  );
}

function assertAggregateSlugAvailable(slug, kind, ruleType = '', aggregateId = null) {
  const sameAggregate = findAggregateBySlug(slug);
  if (sameAggregate && sameAggregate.id !== aggregateId) {
    throw new HttpError(409, '该公开链接已被其他聚合使用', { errors: ['公开链接已被使用'] });
  }
  const resource = findResourceBySlug(slug);
  if (resource && aggregateConflictsWithResource(kind, resource.kind, ruleType, resource.ruleType)) {
    throw new HttpError(409, '该公开链接已被同名资源使用', { errors: ['公开链接已被使用'] });
  }
}

function assertResourceSlugAvailable(slug, kind, ruleType = '', resourceId = null) {
  const resource = findResourceBySlug(slug);
  if (resource && resource.id !== resourceId) {
    throw new HttpError(409, '该公开链接已被使用', { errors: ['公开链接已被使用'] });
  }
  const aggregate = findAggregateBySlug(slug);
  if (aggregate && aggregateConflictsWithResource(aggregate.kind, kind, aggregate.config?.ruleType, ruleType)) {
    throw new HttpError(409, '该公开链接已被同名聚合使用', { errors: ['公开链接已被使用'] });
  }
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
  audit(req, 'auth.setup', {
    targetType: 'auth',
    targetName: username,
    username,
    detail: setupAudit({ username }),
  });
  sendJson(res, 201, { ok: true, username });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  if (!isInitialized()) throw new HttpError(503, '服务尚未初始化');
  const ip = clientIp(req);
  if (!beginLoginAttempt(ip)) {
    throw new HttpError(429, '尝试次数过多，请 1 分钟后再试');
  }
  let ok = false;
  try {
    ok = await verifyAdminCredentials(body.username, body.password);
  } catch (err) {
    abandonLoginAttempt(ip);
    throw err;
  }
  finishLoginAttempt(ip, ok);
  if (!ok) {
    audit(req, 'auth.login_failed', {
      targetType: 'auth',
      targetName: String(body.username || '').trim().slice(0, 64),
      username: String(body.username || '').trim().slice(0, 64),
    });
    throw new HttpError(401, '账号或密码错误');
  }
  const token = createSession();
  setSessionCookie(req, res, token);
  audit(req, 'auth.login', { targetType: 'auth', targetName: getAdminUsername() });
  sendJson(res, 200, { ok: true });
}

async function handleLogout(req, res) {
  const { token } = getAuth(req);
  audit(req, 'auth.logout', { targetType: 'auth', targetName: getAdminUsername() });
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
    // 备案信息是公开信息，登录页无需认证也能展示在页脚。
    icpNumber: getIcpNumber(),
    policeNumber: getPoliceNumber(),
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

async function handleValidateResources(req, res) {
  const resources = listResourceRows().map((row) => rowToResource(row));
  sendJson(res, 200, auditResources(resources));
}

async function handleGetResource(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, '资源不存在');
  sendJson(res, 200, { resource: serializeResource(resource) });
}

async function handleCreateResource(req, res) {
  const body = await readJson(req);
  const { errors, errorDetails, warnings, value } = normalizeResourceInput(body);
  if (errors.length) {
    const first = errorDetails && errorDetails.length ? errorDetails[0] : null;
    throw new HttpError(400, errors[0], {
      errors,
      warnings,
      ...(errorDetails && errorDetails.length ? { errorDetails } : {}),
      ...(first ? { field: first.field, index: first.index, length: first.length } : {}),
    });
  }
  if (value.ai?.apiKey) value.aiKeyCipher = encryptSecret(value.ai.apiKey);
  assertResourceSlugAvailable(value.slug, value.kind, value.ruleType);
  const created = insertResource(value);
  const version = recordVersionSafe(created, {
    source: body.origin === 'ai' ? 'ai' : 'manual',
    actor: getAdminUsername(),
  });
  const responseWarnings = version.warning ? [...warnings, version.warning] : warnings;
  audit(req, 'resource.create', {
    targetType: 'resource',
    targetId: created.id,
    targetName: created.name,
    detail: resourceCreateAudit(created, { version: version.version }),
  });
  sendJson(res, 201, { resource: serializeResource(created), warnings: responseWarnings });
}

async function handleImportResource(req, res) {
  const body = await readJson(req);
  const result = await importResourceFromUrl({
    url: body.url,
    kind: body.kind,
    ruleType: body.ruleType,
  });
  audit(req, 'resource.import', {
    targetType: 'resource',
    targetName: result.suggestedName || '',
    detail: resourceImportAudit(result, { sourceUrl: body.url }),
  });
  sendJson(res, 200, result);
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

  const { errors, errorDetails, warnings, value } = normalizeResourceInput(body, existing);
  value.kind = existing.kind; // 类型创建后不可变更，避免公开路径错乱
  if (errors.length) {
    const first = errorDetails && errorDetails.length ? errorDetails[0] : null;
    throw new HttpError(400, errors[0], {
      errors,
      warnings,
      ...(errorDetails && errorDetails.length ? { errorDetails } : {}),
      ...(first ? { field: first.field, index: first.index, length: first.length } : {}),
    });
  }
  assertResourceSlugAvailable(value.slug, value.kind, value.ruleType, existing.id);

  let previousAiKeyCipher = '';
  if (value.ai) {
    const existingRow = findResourceRowById(existing.id);
    previousAiKeyCipher = existingRow?.ai_key || '';
    if (value.ai.clearKey) {
      value.aiKeyCipher = '';
    } else if (value.ai.apiKey) {
      value.aiKeyCipher = encryptSecret(value.ai.apiKey);
    } else {
      value.aiKeyCipher = previousAiKeyCipher;
    }
  }

  const updated = updateResource(existing.id, value, {
    // 换了来源地址就清空旧同步记录，下一轮自动更新会立即拉取新地址。
    resetSourceSync: value.sourceUrl !== existing.sourceUrl,
  });
  /*
   * 只有客户端显式声明 origin=ai 才记 AI 来源；sync/restore 只能由服务端
   * 内部产生，客户端伪造时按普通手动保存处理。版本写入失败不回滚保存。
   */
  const version = recordVersionSafe(updated, {
    source: body.origin === 'ai' ? 'ai' : 'manual',
    actor: getAdminUsername(),
    previousResource: existing,
  });
  const responseWarnings = version.warning ? [...warnings, version.warning] : warnings;
  let aiKeyStatus = '';
  if (value.ai?.clearKey) {
    aiKeyStatus = previousAiKeyCipher ? 'cleared' : '';
  } else if (value.ai?.apiKey) {
    const oldKey = previousAiKeyCipher ? decryptSecret(previousAiKeyCipher) || '' : '';
    aiKeyStatus = !oldKey ? 'set' : oldKey === value.ai.apiKey ? '' : 'updated';
  }
  audit(req, 'resource.update', {
    targetType: 'resource',
    targetId: updated.id,
    targetName: updated.name,
    detail: resourceUpdateAudit(existing, updated, {
      version: version.version,
      aiKeyStatus,
      aiKeyChanged: Boolean(value.ai?.clearKey || value.ai?.apiKey),
    }),
  });
  sendJson(res, 200, { resource: serializeResource(updated), warnings: responseWarnings });
}

async function handleDeleteResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在');
  let versionMeta = null;
  if (existing.kind !== 'ai_model') {
    try {
      const versions = listResourceVersions(existing.id, { page: 1, pageSize: 1 });
      const latest = versions.items?.[0] || null;
      if (versions.currentVersionNo) {
        versionMeta = {
          versionNo: versions.currentVersionNo,
          contentBytes: latest?.contentBytes ?? Buffer.byteLength(existing.content || '', 'utf8'),
          contentHash: latest?.contentHash || '',
        };
      }
    } catch {
      versionMeta = {
        contentBytes: Buffer.byteLength(existing.content || '', 'utf8'),
      };
    }
  }
  deleteResource(existing.id);
  audit(req, 'resource.delete', {
    targetType: 'resource',
    targetId: existing.id,
    targetName: existing.name,
    detail: resourceDeleteAudit(existing, { versionMeta }),
  });
  sendJson(res, 200, { ok: true });
}

async function handleDuplicateResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在');
  const existingRow = findResourceRowById(existing.id);
  const copy = {
    ...existing,
    slug: uniqueSlug(`${existing.slug}-copy`),
    name: `${existing.name} 副本`,
    aiKeyCipher: existingRow?.ai_key || '',
  };
  const created = insertResource(copy);
  const version = recordVersionSafe(created, { source: 'manual', actor: getAdminUsername() });
  audit(req, 'resource.duplicate', {
    targetType: 'resource',
    targetId: created.id,
    targetName: created.name,
    detail: resourceDuplicateAudit(created, existing, { version: version.version }),
  });
  sendJson(res, 201, { resource: serializeResource(created) });
}

async function handleGetSettings(req, res) {
  sendJson(res, 200, { settings: getSettingsForClient() });
}

/*
 * 计费表达式试算：与保存/统计共用 ai-pricing 的解析与求值逻辑，
 * 不落库、不写审计。错误统一映射成 400 + code/index/length。
 */
async function handlePreviewAiPricing(req, res) {
  const body = await readJson(req);
  try {
    const result = previewPricingExpression({
      expression: body.expression,
      usage: body.usage,
      time: body.time,
    });
    sendJson(res, 200, result);
  } catch (error) {
    if (error instanceof ExpressionError) {
      throw new HttpError(400, error.message, {
        code: 'invalid_expression',
        field: 'ai.pricing.expression',
        index: error.index,
        length: error.length,
      });
    }
    throw new HttpError(400, `试算失败：${error instanceof Error ? error.message : '未知错误'}`, {
      code: 'invalid_preview',
    });
  }
}

async function handleGetAiHolidays(req, res) {
  sendJson(res, 200, describeHolidayCalendar());
}

async function handleSaveAiHolidays(req, res) {
  const body = await readJson(req);
  if (body.json !== undefined && typeof body.json !== 'string') {
    throw new HttpError(400, '节假日覆盖数据必须是字符串', {
      code: 'invalid_holidays',
      errors: [{ message: '节假日覆盖数据必须是字符串' }],
    });
  }
  const result = saveHolidayOverrides(body.json ?? '');
  if (!result.ok) {
    const first = result.errors?.[0];
    throw new HttpError(400, first?.message || '节假日覆盖数据无效', {
      code: 'invalid_holidays',
      errors: result.errors || [],
    });
  }
  const { ok, ...calendar } = result;
  sendJson(res, 200, calendar);
}

async function handleResetAiHolidays(req, res) {
  sendJson(res, 200, resetHolidayOverrides());
}

/* ------------------------- D6 版本历史 API ------------------------- */

async function handleListResourceVersions(req, res, { params, query }) {
  const result = listResourceVersions(params[0], {
    page: query.get('page'),
    pageSize: query.get('pageSize'),
  });
  sendJson(res, 200, result);
}

async function handleDiffResourceVersions(req, res, { params, query }) {
  const result = diffResourceVersions(params[0], query.get('from'), query.get('to'));
  sendJson(res, 200, result);
}

async function handleRestoreResourceVersion(req, res, { params }) {
  const body = await readJson(req);
  const before = findResourceById(params[0]);
  const result = restoreResourceVersion(params[0], params[1], {
    revision: body.revision,
    actor: getAdminUsername(),
  });
  const resource = findResourceById(params[0]);
  audit(req, 'resource.restore', {
    targetType: 'resource',
    targetId: Number(params[0]),
    targetName: resource?.name || '',
    detail: resourceRestoreAudit(before, resource, { version: result.version }),
  });
  sendJson(res, 200, result);
}

/** 手动「更新来源」按来源同步口径应用，不经过客户端伪造 source。 */
async function handleSyncResource(req, res, { params }) {
  const existing = findResourceById(params[0]);
  if (!existing) throw new HttpError(404, '资源不存在', { code: 'resource_not_found' });
  if (!existing.sourceUrl) throw new HttpError(400, '该资源没有配置来源链接');
  const body = await readJson(req);
  if (body.revision !== undefined) {
    const revision = Number(body.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new HttpError(400, '请求参数无效', { code: 'invalid_parameter' });
    }
    if (revision !== existing.revision) {
      throw new HttpError(409, '该资源已在其他地方被修改，请刷新后重新操作', {
        code: 'revision_conflict',
        resource: serializeResource(existing),
      });
    }
  }
  const result = await importResourceFromUrl({
    url: existing.sourceUrl,
    kind: existing.kind,
    ruleType: existing.kind === 'rules' ? existing.ruleType : '',
  });
  const applied = applyResourceSync(existing.id, existing.revision, result.content);
  if (applied.skipped === 'deleted') {
    throw new HttpError(404, '资源不存在', { code: 'resource_not_found' });
  }
  if (applied.skipped === 'modified') {
    throw new HttpError(409, '该资源已在其他地方被修改，请刷新后重新操作', {
      code: 'revision_conflict',
    });
  }
  const updated = findResourceById(existing.id);
  let versionWarning = '';
  if (applied.changed) {
    const version = recordVersionSafe(updated, {
      source: 'sync',
      actor: 'system',
      previousResource: existing,
    });
    if (version.warning) versionWarning = version.warning;
    audit(req, 'resource.sync', {
      targetType: 'resource',
      targetId: existing.id,
      targetName: existing.name,
      detail: resourceSyncAudit(existing, updated, { version: version.version }),
    });
  }
  sendJson(res, 200, {
    resource: serializeResource(updated),
    changed: applied.changed,
    warnings: versionWarning ? [versionWarning] : [],
  });
}

async function handleRevealAiKey(req, res) {
  const { apiKey } = readAiConfig();
  audit(req, 'ai.key_reveal', {
    targetType: 'settings',
    targetName: 'AI 助手',
  });
  sendJson(res, 200, { apiKey });
}

async function handleRevealResourceAiKey(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  const row = findResourceRowById(resource.id);
  if (!row?.ai_key) {
    sendJson(res, 200, { apiKey: '' });
    return;
  }
  // decryptSecret 在密钥损坏或 secret.key 不匹配时返回 null，而不是抛异常。
  const apiKey = decryptSecret(row.ai_key);
  if (apiKey == null) {
    throw new HttpError(500, '已保存的 API Key 无法解密，请重新保存');
  }
  audit(req, 'ai.key_reveal', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
  });
  sendJson(res, 200, { apiKey });
}

async function handleUpdateSettings(req, res) {
  const body = await readJson(req);
  if (typeof body.publicBaseUrl === 'string' && body.publicBaseUrl.trim()) {
    if (!/^https?:\/\/[^\s]+$/i.test(body.publicBaseUrl.trim())) {
      throw new HttpError(400, '公开地址必须以 http:// 或 https:// 开头');
    }
  }
  const retention = validateVersionRetention(body);
  if (!retention.ok) {
    // 保留策略非法时整个保存不生效，原值保持不变。
    throw new HttpError(400, retention.message, { code: 'invalid_retention' });
  }
  const beforeSettings = getSettingsForClient();
  const beforeApiKey = readAiConfig().apiKey;
  const settings = updateSettings(body);
  const afterApiKey = readAiConfig().apiKey;
  audit(req, 'settings.update', {
    targetType: 'settings',
    targetName: '系统设置',
    detail: settingsUpdateAudit(beforeSettings, settings, {
      input: body,
      beforeApiKey,
      afterApiKey,
    }),
  });
  sendJson(res, 200, { settings });
  if (retention.value.versionRetentionCount !== undefined || retention.value.versionRetentionDays !== undefined) {
    // 保存成功后立即按新策略全库清理一次；异步执行，不阻塞响应。
    setImmediate(() => {
      try {
        cleanupAllResourceVersions();
      } catch {
        /* 清理失败由 versions 模块记录日志，下次清理重试 */
      }
    });
  }
}

async function handleTestAi(req, res) {
  const result = await testAiConnection();
  sendJson(res, 200, result);
}

async function handleTestAiModel(req, res) {
  const body = await readJson(req);
  let resource = null;
  if (body.resourceId !== undefined && body.resourceId !== null && body.resourceId !== '') {
    resource = findResourceById(body.resourceId);
    if (!resource) throw new HttpError(404, 'AI 模型不存在');
    if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  }
  const aiInput = body.ai && typeof body.ai === 'object' ? body.ai : {};
  const { errors, warnings, value } = normalizeAiModelConfig(aiInput, resource?.ai, {
    requireKey: !resource?.ai?.hasKey,
    /* 测试连接不校验计费，保证计费输入有误时仍可验证上游。 */
    validatePricing: false,
  });
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
  const result = await testAiUpstream({ resource, ai: value, apiKey: value.apiKey });
  sendJson(res, 200, { result, warnings });
}

async function handleChangePassword(req, res) {
  const body = await readJson(req);
  const current = String(body.currentPassword || '');
  const next = String(body.newPassword || '');
  const username = body.username === undefined ? undefined : String(body.username).trim();
  if (!(await verifyAdminPassword(current))) {
    throw new HttpError(400, '当前密码不正确');
  }

  const previousUsername = getAdminUsername();
  const usernameChanged = username !== undefined && username !== previousUsername;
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
    audit(req, 'auth.credentials_update', {
      targetType: 'auth',
      targetName: getAdminUsername(),
      detail: credentialsUpdateAudit({
        oldUsername: previousUsername,
        newUsername: getAdminUsername(),
        passwordChanged: true,
      }),
    });
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true, message: '密码已更新，请重新登录' });
    return;
  }

  audit(req, 'auth.credentials_update', {
    targetType: 'auth',
    targetName: getAdminUsername(),
    detail: credentialsUpdateAudit({
      oldUsername: previousUsername,
      newUsername: getAdminUsername(),
      passwordChanged: false,
    }),
  });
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
  audit(req, 'ai.chat', {
    targetType: resource ? 'resource' : 'settings',
    targetId: resource?.id ?? null,
    targetName: resource?.name || 'AI 助手',
    detail: { desiredKind: body.desiredKind || '' },
  });
  sendJson(res, 200, result);
}

async function handlePreviewTvbox(req, res) {
  const body = await readJson(req);
  const preview = previewTvboxAggregate(
    body.config ?? body.content ?? {},
    publicBaseFor(req)
  );
  sendJson(res, 200, { preview });
}

/* ------------------------------------------------------------------ */
/* 订阅聚合                                                            */
/* ------------------------------------------------------------------ */

async function enrichLegacyAggregateSubscriptions(aggregates) {
  const legacy = aggregates.filter(
    (item) =>
      item.kind === 'substore' &&
      !aggregateSubscriptionNames(item).length &&
      Boolean(item.collection)
  );
  if (!legacy.length || !isSubStoreConfigured()) return aggregates;

  let collections;
  try {
    collections = await listCollectionSummaries();
  } catch {
    // 引擎暂时不可用时保持旧数据原样，公开链接仍按原组合订阅读取。
    return aggregates;
  }
  const byName = new Map(collections.map((item) => [item.name, item]));
  return aggregates.map((item) => {
    if (
      item.kind !== 'substore' ||
      aggregateSubscriptionNames(item).length ||
      !item.collection
    ) {
      return item;
    }
    const collection = byName.get(item.collection);
    const members = Array.isArray(collection?.subscriptions)
      ? collection.subscriptions.map(String).filter(Boolean)
      : [];
    if (!members.length) return item;
    return { ...item, config: { ...item.config, subscriptions: members } };
  });
}

async function handleListAggregates(req, res) {
  const aggregates = await enrichLegacyAggregateSubscriptions(listAggregates());
  sendJson(res, 200, {
    items: aggregates.map(serializeAggregate),
    formats: getAggregateFormats(),
  });
}

async function handleGetAggregate(req, res, { params }) {
  const aggregate = findAggregateById(params[0]);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  const [enriched] = await enrichLegacyAggregateSubscriptions([aggregate]);
  sendJson(res, 200, { aggregate: serializeAggregate(enriched) });
}

async function handleCreateAggregate(req, res) {
  const body = await readJson(req);
  const { errors, warnings, value } = normalizeAggregateInput(body);
  if (errors.length) throw new HttpError(400, errors[0], { errors, warnings });
  assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType);
  const created = insertAggregate(value);
  const subscriptions = aggregateSubscriptionNames(created);
  if (subscriptions.length) {
    try {
      await ensureAggregateCollection(aggregateCollectionName(created.id), subscriptions, {
        displayName: created.name,
      });
    } catch (err) {
      deleteAggregate(created.id);
      throw err;
    }
  }
  if (created.kind === 'book_source' && created.config?.healthFilter === 'reachable') {
    const preview = previewBookSourceHealthAggregate(created.config);
    warnings.push(...preview.warnings);
  }
  audit(req, 'aggregate.create', {
    targetType: 'aggregate',
    targetId: created.id,
    targetName: created.name,
    detail: aggregateCreateAudit(created),
  });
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

  assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType, existing.id);

  const subscriptions = aggregateSubscriptionNames(value);
  if (subscriptions.length) {
    await ensureAggregateCollection(aggregateCollectionName(existing.id), subscriptions, {
      displayName: value.name,
    });
  }

  const updated = updateAggregate(existing.id, value);
  if (updated.kind === 'book_source' && updated.config?.healthFilter === 'reachable') {
    const preview = previewBookSourceHealthAggregate(updated.config);
    warnings.push(...preview.warnings);
  }
  audit(req, 'aggregate.update', {
    targetType: 'aggregate',
    targetId: updated.id,
    targetName: updated.name,
    detail: aggregateUpdateAudit(existing, updated),
  });
  sendJson(res, 200, { aggregate: serializeAggregate(updated), warnings });
}

async function handleSetAggregateEnabled(req, res, { params }) {
  const existing = findAggregateById(params[0]);
  if (!existing) throw new HttpError(404, '聚合配置不存在');

  const body = await readJson(req);
  const force = Boolean(body.force);
  if (body.revision !== undefined && Number(body.revision) !== existing.revision && !force) {
    throw new HttpError(409, '该聚合配置已在其他地方被修改', {
      aggregate: serializeAggregate(existing),
    });
  }

  const enabled = body.enabled === undefined ? !existing.enabled : Boolean(body.enabled);
  const updated = updateAggregate(existing.id, { ...existing, enabled });
  audit(req, enabled ? 'aggregate.enable' : 'aggregate.disable', {
    targetType: 'aggregate',
    targetId: updated.id,
    targetName: updated.name,
    detail: aggregateToggleAudit(existing, updated),
  });
  sendJson(res, 200, { aggregate: serializeAggregate(updated) });
}

async function handleDeleteAggregate(req, res, { params }) {
  const existing = findAggregateById(params[0]);
  if (!existing) throw new HttpError(404, '聚合配置不存在');
  const internalCollection =
    existing.kind === 'substore' && aggregateSubscriptionNames(existing).length
      ? aggregateCollectionName(existing.id)
      : '';
  deleteAggregate(existing.id);
  if (internalCollection) {
    void deleteAggregateCollection(internalCollection).catch(() => {});
  }
  audit(req, 'aggregate.delete', {
    targetType: 'aggregate',
    targetId: existing.id,
    targetName: existing.name,
    detail: aggregateDeleteAudit(existing),
  });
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

function decodeName(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, '名称格式不正确');
  }
}

async function handleListSubStoreSubscriptions(req, res) {
  sendJson(res, 200, { items: await listSubscriptionSummaries() });
}

async function handleGetSubStoreSubscription(req, res, { params }) {
  sendJson(res, 200, { subscription: await getSubscription(decodeName(params[0])) });
}

async function handleCreateSubStoreSubscription(req, res) {
  const body = await readJson(req);
  const subscription = await createSubscription(body);
  audit(req, 'subscription.create', {
    targetType: 'subscription',
    targetName: subscription?.name || String(body.name || '').slice(0, 200),
    detail: subscriptionCreateAudit(
      { ...subscription, enabled: true },
      { enabled: true, hasAccessToken: Boolean(subscription?.hasAccessToken) }
    ),
  });
  sendJson(res, 201, { subscription });
}

async function handleUpdateSubStoreSubscription(req, res, { params }) {
  const body = await readJson(req);
  const oldName = decodeName(params[0]);
  // 审计快照失败不能影响业务保存；取不到时降级为只记录更新后的状态。
  let beforeSubscription = null;
  try {
    beforeSubscription = await getSubscriptionAuditSnapshot(oldName);
  } catch {
    beforeSubscription = null;
  }
  let beforeToken = '';
  try {
    beforeToken = subscriptionAccessTokenForLink(oldName);
  } catch {
    beforeToken = '';
  }
  const subscription = await updateSubscription(oldName, body);
  if (subscription?.name && subscription.name !== oldName) {
    // 体检历史与阈值提醒去重状态跟随订阅改名迁移。
    renameSubscriptionCheckData(oldName, subscription.name);
  }
  const name = subscription?.name || oldName;
  const afterToken = subscriptionAccessTokenForLink(name);
  const accessTokenChange =
    beforeToken === afterToken
      ? ''
      : !beforeToken
        ? 'set'
        : !afterToken
          ? 'cleared'
          : 'updated';
  const requestedToken =
    typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
  const link = findHiddenSubscriptionLink(name);
  const oneTimeLink =
    requestedToken && link
      ? subscriptionLinkUrl(req, link, subscriptionAccessTokenForLink(name))
      : '';
  audit(req, 'subscription.update', {
    targetType: 'subscription',
    targetName: name,
    detail: subscriptionUpdateAudit(
      beforeSubscription,
      { ...subscription, enabled: beforeSubscription?.enabled ?? subscription?.enabled ?? true },
      {
        accessTokenChange,
        accessTokenRequested: Boolean(requestedToken) || Boolean(body.clearAccessToken),
      }
    ),
  });
  sendJson(res, 200, {
    subscription,
    ...(oneTimeLink ? { oneTimeLink } : {}),
  });
}

async function handleDeleteSubStoreSubscription(req, res, { params }) {
  const name = decodeName(params[0]);
  let before = null;
  try {
    before = await getSubscriptionAuditSnapshot(name);
  } catch {
    before = null;
  }
  await deleteSubscription(name);
  purgeSubscriptionCheckData(name);
  audit(req, 'subscription.delete', {
    targetType: 'subscription',
    targetName: name,
    detail: subscriptionDeleteAudit(before || { name }, {
      enabled: before?.enabled ?? true,
      hasAccessToken: Boolean(before?.hasAccessToken),
    }),
  });
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------------------------ */
/* 订阅独立链接访问密钥                                                */
/* ------------------------------------------------------------------ */

function subscriptionLinkName(name) {
  const title = String(name || '代理订阅').trim() || '代理订阅';
  const suffix = ' · 订阅链接';
  return `${title.slice(0, 80 - suffix.length)}${suffix}`;
}

function slugifySubscriptionLink(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
}

/** 懒创建/读取隐藏独立链接；不改动普通聚合。 */
async function ensureSubscriptionLink(name) {
  let link = findHiddenSubscriptionLink(name);
  if (link) return { link, created: false };
  const token = subscriptionAccessTokenForLink(name);
  const base = slugifySubscriptionLink(name) || `agg-${Math.random().toString(36).slice(2, 8)}`;
  let slug = base;
  let suffix = 2;
  while (findAggregateBySlug(slug)) {
    slug = `${base.slice(0, 56)}-${suffix}`;
    suffix += 1;
    if (suffix > 999) {
      slug = `agg-${Date.now().toString(36)}`;
      break;
    }
  }
  const { errors, value } = normalizeAggregateInput({
    name: subscriptionLinkName(name),
    slug,
    kind: 'substore',
    subscriptions: [name],
    accessToken: token,
    enabled: true,
    hidden: true,
  });
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  const created = insertAggregate(value);
  try {
    await ensureAggregateCollection(aggregateCollectionName(created.id), [name], {
      displayName: created.name,
    });
  } catch (err) {
    deleteAggregate(created.id);
    throw err;
  }
  link = findHiddenSubscriptionLink(name);
  return { link, created: true };
}

/** 复制链接支持的格式选项，顺序即 URL 查询参数顺序。 */
const SUBSCRIPTION_FORMAT_OPTIONS = ['includeUnsupportedProxy', 'prettyYaml', 'noFlow'];

function resolveSubscriptionLinkFormat(input) {
  const target = input?.target;
  if (target === undefined || target === null || target === '') {
    return resolveAggregateFormat('mihomo');
  }
  if (typeof target !== 'string') throw new HttpError(400, '不支持的订阅格式');
  const format = resolveAggregateFormat(target);
  if (!format) throw new HttpError(400, '不支持的订阅格式');
  return format;
}

function readSubscriptionFormatOptions(input) {
  const options = {};
  for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
    const value = input?.[key];
    if (value === undefined) {
      options[key] = false;
      continue;
    }
    if (typeof value !== 'boolean') throw new HttpError(400, '订阅格式选项不合法');
    options[key] = value;
  }
  return options;
}

function subscriptionLinkPath(link, format, options = {}) {
  // 非 mihomo 格式必须由 slug 重新拼 /sub/<slug>?target=<规范 id>，
  // 不能对默认 .yaml 的 publicPath 做字符串替换。
  const slug = String(link?.slug || '');
  const query = [];
  if (format.id === 'mihomo') {
    for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
      if (options[key]) query.push(`${key}=true`);
    }
    const path = slug ? `/sub/${slug}.yaml` : link?.publicPath || '/sub/.yaml';
    return query.length ? `${path}?${query.join('&')}` : path;
  }
  query.push(`target=${encodeURIComponent(format.id)}`);
  for (const key of SUBSCRIPTION_FORMAT_OPTIONS) {
    if (options[key]) query.push(`${key}=true`);
  }
  return `/sub/${slug}?${query.join('&')}`;
}

function subscriptionLinkUrl(
  req,
  link,
  token,
  format = resolveAggregateFormat('mihomo'),
  options = {}
) {
  const base = publicBaseFor(req);
  const path = subscriptionLinkPath(link, format, options);
  const separator = path.includes('?') ? '&' : '?';
  return `${base}${path}${token ? `${separator}token=${encodeURIComponent(token)}` : ''}`;
}

async function handleCopySubStoreSubscriptionLink(req, res, { params }) {
  const name = decodeName(params[0]);
  const body = await readJson(req);
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const details = await listSubscriptionDetails();
  const subscription = details.find((item) => item.name === name);
  if (!subscription) throw new HttpError(404, `订阅「${name}」不存在`);
  if (!subscription.enabled) {
    throw new HttpError(400, '代理订阅已停用，请先启用后再创建公开链接');
  }
  // 格式与选项必须在懒创建/同步隐藏链接之前校验，避免错误请求产生副作用。
  const format = resolveSubscriptionLinkFormat(input);
  const options = readSubscriptionFormatOptions(input);
  const token = subscriptionAccessTokenForLink(name);
  const { link, created } = await ensureSubscriptionLink(name);
  // 已存在的隐藏链接也要把当前密钥同步过去（含清除后的空值）。
  syncHiddenLinkAccessToken(name, token);
  audit(req, 'subscription.link', {
    targetType: 'subscription',
    targetName: name,
    detail: {
      created,
      hasAccessToken: Boolean(token),
      target: format.id,
      includeUnsupportedProxy: options.includeUnsupportedProxy,
      prettyYaml: options.prettyYaml,
      noFlow: options.noFlow,
    },
  });
  sendJson(res, 200, {
    url: subscriptionLinkUrl(req, link, token, format, options),
    hasAccessToken: Boolean(token),
    link: link
      ? {
          id: link.id,
          slug: link.slug,
          name: link.name,
          publicPath: link.publicPath,
        }
      : null,
    format: { id: format.id, label: format.label },
  });
}

async function handleSetSubStoreSubscriptionEnabled(req, res, { params }) {
  const body = await readJson(req);
  if (typeof body.enabled !== 'boolean') {
    throw new HttpError(400, '启用状态必须是布尔值');
  }
  const name = decodeName(params[0]);
  let before = null;
  try {
    before = await getSubscriptionAuditSnapshot(name);
  } catch {
    before = null;
  }
  const subscription = await setSubscriptionEnabled(name, body.enabled);
  audit(req, body.enabled ? 'subscription.enable' : 'subscription.disable', {
    targetType: 'subscription',
    targetName: name,
    detail: subscriptionToggleAudit(name, before?.enabled ?? !body.enabled, body.enabled),
  });
  sendJson(res, 200, { subscription });
}

async function handlePreviewSubStoreSubscription(req, res) {
  const body = await readJson(req);
  sendJson(res, 200, await previewSubscription(body));
}

/* ------------------------------------------------------------------ */
/* D2 订阅体检                                                         */
/* ------------------------------------------------------------------ */

async function handleSubscriptionCheckOverview(req, res) {
  sendJson(res, 200, await getSubscriptionCheckOverview());
}

async function handleSubscriptionCheckDetail(req, res, { params }) {
  sendJson(
    res,
    200,
    await getSubscriptionCheckDetail(decodeName(params[0]))
  );
}

async function handleRunSubscriptionCheck(req, res, { params }) {
  const name = decodeName(params[0]);
  const result = await runSubscriptionCheck(name, { trigger: 'manual' });
  audit(req, 'subscription.check', {
    targetType: 'subscription',
    targetName: name,
    detail: { status: result.check?.status || 'unknown' },
  });
  sendJson(res, 200, result);
}

async function handleRunAllSubscriptionChecks(req, res) {
  const run = await startRunAll();
  audit(req, 'subscription.check_all', {
    targetType: 'subscription',
    targetName: '全部订阅',
    detail: { total: run.total, skippedRecent: run.skippedRecent },
  });
  sendJson(res, 202, { run });
}

async function handleGetSubscriptionCheckRun(req, res, { params }) {
  sendJson(res, 200, { run: getRun(decodeName(params[0])) });
}

/* ------------------------------------------------------------------ */
/* D3 书源可达性体检                                                   */
/* ------------------------------------------------------------------ */

function parseIdList(value) {
  if (Array.isArray(value)) return value.flatMap((item) => parseIdList(item));
  return String(value || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function readBookSourceScope(query) {
  const mode = String(query.get('mode') || 'all') === 'selected' ? 'selected' : 'all';
  return { mode, resourceIds: parseIdList(query.get('resourceIds')) };
}

async function handleBookSourceCheckOverview(req, res, { query }) {
  const collectionId = Number(query.get('collectionId') || 0) || 0;
  sendJson(
    res,
    200,
    getBookSourceCheckOverview({
      status: query.get('status') || 'all',
      collectionId,
      q: query.get('q') || '',
      page: Number(query.get('page') || 1) || 1,
      pageSize: Number(query.get('pageSize') || 50) || 50,
    })
  );
}

async function handleEstimateBookSourceCheck(req, res, { query }) {
  sendJson(res, 200, estimateBookSourceCheckScope(readBookSourceScope(query)));
}

async function handlePreviewBookSourceHealthAggregate(req, res, { query }) {
  const scope = readBookSourceScope(query);
  sendJson(
    res,
    200,
    previewBookSourceHealthAggregate({
      mode: scope.mode,
      resourceIds: scope.resourceIds,
      healthFilter: String(query.get('healthFilter') || 'all'),
    })
  );
}

async function handleListBookSourceCheckRuns(req, res, { query }) {
  sendJson(res, 200, {
    items: listBookSourceCheckRuns(Number(query.get('limit') || 10) || 10),
  });
}

async function handleStartBookSourceCheckRun(req, res) {
  const body = await readJson(req);
  const run = await startBookSourceCheckRun({
    scope: body.scope || body,
    trigger: 'manual',
  });
  audit(req, 'book_source.check_run', {
    targetType: 'book_source',
    targetName: '书源体检',
    detail: { runId: run.runId, total: run.total, remaining: run.remaining },
  });
  sendJson(res, 202, { run });
}

async function handleGetBookSourceCheckRun(req, res, { params }) {
  sendJson(res, 200, { run: getBookSourceCheckRun(params[0]) });
}

async function handleCancelBookSourceCheckRun(req, res, { params }) {
  const result = cancelBookSourceCheckRun(params[0]);
  audit(req, 'book_source.check_cancel', {
    targetType: 'book_source',
    targetName: '书源体检',
    detail: { runId: result.runId },
  });
  sendJson(res, 200, result);
}

async function handleRecheckBookSource(req, res, { params }) {
  const result = await runSingleBookSourceCheck(params[0]);
  audit(req, 'book_source.check_single', {
    targetType: 'book_source',
    targetName: result.check?.name || '书源',
    detail: { status: result.check?.status || 'unknown' },
  });
  sendJson(res, 200, result);
}

async function handleBookSourceCheckDetail(req, res, { params }) {
  sendJson(res, 200, getBookSourceCheckDetail(params[0]));
}

/* ------------------------------------------------------------------ */
/* D5 通知渠道                                                         */
/* ------------------------------------------------------------------ */

async function handleListNotificationChannels(req, res) {
  sendJson(res, 200, { items: listChannels() });
}

async function handleCreateNotificationChannel(req, res) {
  const body = await readJson(req);
  const channel = createChannel(body);
  audit(req, 'notification.create', {
    targetType: 'notification_channel',
    targetId: channel.id,
    targetName: channel.name,
    detail: notificationCreateAudit(channelAuditState(channel.id)),
  });
  sendJson(res, 201, { channel });
}

async function handleUpdateNotificationChannel(req, res, { params }) {
  const id = Number(params[0]);
  const before = channelAuditState(id);
  const channel = updateChannel(id, await readJson(req));
  audit(req, 'notification.update', {
    targetType: 'notification_channel',
    targetId: channel.id,
    targetName: channel.name,
    detail: notificationUpdateAudit(before, channelAuditState(channel.id)),
  });
  sendJson(res, 200, { channel });
}

async function handleDeleteNotificationChannel(req, res, { params }) {
  const id = Number(params[0]);
  const before = channelAuditState(id);
  const channel = getChannel(id);
  deleteChannel(id);
  audit(req, 'notification.delete', {
    targetType: 'notification_channel',
    targetId: id,
    targetName: channel?.name || String(id),
    detail: notificationDeleteAudit(before),
  });
  sendJson(res, 200, { ok: true });
}

async function handleSetNotificationChannelEnabled(req, res, { params }) {
  const id = Number(params[0]);
  const body = await readJson(req);
  if (typeof body.enabled !== 'boolean') {
    throw new HttpError(400, '启用状态必须是布尔值');
  }
  const before = channelAuditState(id);
  const channel = setChannelEnabled(id, body.enabled);
  audit(req, body.enabled ? 'notification.enable' : 'notification.disable', {
    targetType: 'notification_channel',
    targetId: channel.id,
    targetName: channel.name,
    detail: notificationToggleAudit(before, channelAuditState(channel.id)),
  });
  sendJson(res, 200, { channel });
}

async function handleTestNotificationChannel(req, res, { params }) {
  const id = Number(params[0]);
  const channel = getChannel(id);
  const result = await testSavedChannel(id);
  audit(req, 'notification.test', {
    targetType: 'notification_channel',
    targetId: id,
    targetName: channel?.name || String(id),
    detail: { ok: result.ok, errorKind: result.errorKind || '' },
  });
  sendJson(res, 200, { result });
}

async function handleTestNotificationDraft(req, res) {
  const body = await readJson(req);
  const result = await testDraftChannel(body);
  audit(req, 'notification.test', {
    targetType: 'notification_channel',
    targetId: body.id === undefined || body.id === null || body.id === '' ? null : Number(body.id),
    targetName: String(body.name || '未保存渠道').slice(0, 100),
    detail: { ok: result.ok, errorKind: result.errorKind || '', unsaved: true },
  });
  sendJson(res, 200, { result });
}

async function handleListNotificationDeliveries(req, res, { query }) {
  sendJson(
    res,
    200,
    listDeliveries({ limit: query?.get('limit') || 100 })
  );
}

/* ------------------------------------------------------------------ */
/* 流量统计与日志                                                      */
/* ------------------------------------------------------------------ */

async function handleTrafficStats(req, res, { query }) {
  // tz：客户端上报的时区偏移（分钟，东八区 = 480），图表按它分桶；
  // 缺省/非法回落 0（UTC），老客户端不受影响。校验在 logs.js 内统一做。
  sendJson(
    res,
    200,
    getTrafficStats({
      range: query?.get('range') || '24h',
      tzMinutes: query?.get('tz'),
    })
  );
}

async function handleResourceAvailability(req, res, { params, query }) {
  const resource = findResourceById(params[0]);
  if (!resource || resource.kind !== 'ai_model') {
    sendError(res, 404, 'AI 模型不存在');
    return;
  }
  sendJson(
    res,
    200,
    getResourceAvailability({
      resource,
      range: query?.get('range') || '24h',
      tzMinutes: query?.get('tz'),
    })
  );
}

async function handleAccessLogs(req, res, { query }) {
  sendJson(
    res,
    200,
    listAccessLogs({
      page: query?.get('page'),
      pageSize: query?.get('pageSize'),
      range: query?.get('range') || '7d',
      kind: query?.get('kind') || '',
      status: query?.get('status') || 'all',
      q: query?.get('q') || '',
      // 模型精确过滤（只对 kind=ai 有意义，其余类型 model='' 天然不命中）。
      model: query?.get('model') || '',
      // 「只看流式」开关（'1' 生效）。
      stream: query?.get('stream') || '',
      // 渠道过滤（1.26.0）：resource_id > resource_slug > 历史名称，三者只生效一个。
      resourceId: query?.get('resource_id') || '',
      resourceSlug: query?.get('resource_slug') || '',
      channel: query?.get('channel') || '',
    })
  );
}

async function handleAuditLogs(req, res, { query }) {
  sendJson(
    res,
    200,
    listAuditLogs({
      page: query?.get('page'),
      pageSize: query?.get('pageSize'),
      range: query?.get('range') || '30d',
      q: query?.get('q') || '',
    })
  );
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
  { method: 'GET', path: '/api/resources/validation', auth: true, handler: handleValidateResources },
  { method: 'POST', path: '/api/resources', auth: true, handler: handleCreateResource },
  { method: 'POST', path: '/api/resources/import', auth: true, handler: handleImportResource },
  { method: 'GET', path: /^\/api\/resources\/([^/]+)\/versions\/diff$/, auth: true, handler: handleDiffResourceVersions },
  { method: 'GET', path: /^\/api\/resources\/([^/]+)\/versions$/, auth: true, handler: handleListResourceVersions },
  { method: 'POST', path: /^\/api\/resources\/([^/]+)\/versions\/([^/]+)\/restore$/, auth: true, handler: handleRestoreResourceVersion },
  { method: 'POST', path: /^\/api\/resources\/(\d+)\/sync$/, auth: true, handler: handleSyncResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)\/ai-key$/, auth: true, handler: handleRevealResourceAiKey },
  { method: 'GET', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleGetResource },
  { method: 'PUT', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleUpdateResource },
  { method: 'DELETE', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleDeleteResource },
  { method: 'POST', path: /^\/api\/resources\/(\d+)\/duplicate$/, auth: true, handler: handleDuplicateResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)\/availability$/, auth: true, handler: handleResourceAvailability },
  { method: 'POST', path: '/api/tvbox/preview', auth: true, handler: handlePreviewTvbox },
  { method: 'POST', path: '/api/ai/models/test', auth: true, handler: handleTestAiModel },
  { method: 'GET', path: '/api/aggregates', auth: true, handler: handleListAggregates },
  { method: 'POST', path: '/api/aggregates', auth: true, handler: handleCreateAggregate },
  { method: 'POST', path: '/api/aggregates/preview', auth: true, handler: handlePreviewAggregate },
  { method: 'GET', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleGetAggregate },
  { method: 'PUT', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleUpdateAggregate },
  {
    method: 'PATCH',
    path: /^\/api\/aggregates\/(\d+)\/enabled$/,
    auth: true,
    handler: handleSetAggregateEnabled,
  },
  { method: 'DELETE', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleDeleteAggregate },
  { method: 'GET', path: '/api/substore/overview', auth: true, handler: handleSubStoreOverview },
  {
    method: 'GET',
    path: '/api/substore/subscriptions',
    auth: true,
    handler: handleListSubStoreSubscriptions,
  },
  {
    method: 'POST',
    path: '/api/substore/subscriptions',
    auth: true,
    handler: handleCreateSubStoreSubscription,
  },
  {
    method: 'POST',
    path: '/api/substore/subscriptions/preview',
    auth: true,
    handler: handlePreviewSubStoreSubscription,
  },
  {
    method: 'POST',
    path: /^\/api\/substore\/subscriptions\/(.+)\/link$/,
    auth: true,
    handler: handleCopySubStoreSubscriptionLink,
  },
  {
    method: 'PATCH',
    path: /^\/api\/substore\/subscriptions\/(.+)\/enabled$/,
    auth: true,
    handler: handleSetSubStoreSubscriptionEnabled,
  },
  {
    method: 'GET',
    path: /^\/api\/substore\/subscriptions\/(.+)$/,
    auth: true,
    handler: handleGetSubStoreSubscription,
  },
  {
    method: 'PUT',
    path: /^\/api\/substore\/subscriptions\/(.+)$/,
    auth: true,
    handler: handleUpdateSubStoreSubscription,
  },
  {
    method: 'DELETE',
    path: /^\/api\/substore\/subscriptions\/(.+)$/,
    auth: true,
    handler: handleDeleteSubStoreSubscription,
  },
  {
    method: 'GET',
    path: '/api/subscription-checks',
    auth: true,
    handler: handleSubscriptionCheckOverview,
  },
  {
    method: 'POST',
    path: '/api/subscription-checks/run-all',
    auth: true,
    handler: handleRunAllSubscriptionChecks,
  },
  {
    method: 'GET',
    path: /^\/api\/subscription-checks\/run\/([^/]+)$/,
    auth: true,
    handler: handleGetSubscriptionCheckRun,
  },
  {
    method: 'POST',
    path: /^\/api\/subscription-checks\/([^/]+)\/run$/,
    auth: true,
    handler: handleRunSubscriptionCheck,
  },
  {
    method: 'GET',
    path: /^\/api\/subscription-checks\/([^/]+)$/,
    auth: true,
    handler: handleSubscriptionCheckDetail,
  },
  {
    method: 'GET',
    path: '/api/book-source-checks',
    auth: true,
    handler: handleBookSourceCheckOverview,
  },
  {
    method: 'GET',
    path: '/api/book-source-checks/estimate',
    auth: true,
    handler: handleEstimateBookSourceCheck,
  },
  {
    method: 'GET',
    path: '/api/book-source-checks/aggregate-preview',
    auth: true,
    handler: handlePreviewBookSourceHealthAggregate,
  },
  {
    method: 'GET',
    path: '/api/book-source-checks/runs',
    auth: true,
    handler: handleListBookSourceCheckRuns,
  },
  {
    method: 'POST',
    path: '/api/book-source-checks/runs',
    auth: true,
    handler: handleStartBookSourceCheckRun,
  },
  {
    method: 'GET',
    path: /^\/api\/book-source-checks\/runs\/([^/]+)$/,
    auth: true,
    handler: handleGetBookSourceCheckRun,
  },
  {
    method: 'POST',
    path: /^\/api\/book-source-checks\/runs\/([^/]+)\/cancel$/,
    auth: true,
    handler: handleCancelBookSourceCheckRun,
  },
  {
    method: 'POST',
    path: /^\/api\/book-source-checks\/([^/]+)\/check$/,
    auth: true,
    handler: handleRecheckBookSource,
  },
  {
    method: 'GET',
    path: /^\/api\/book-source-checks\/([^/]+)$/,
    auth: true,
    handler: handleBookSourceCheckDetail,
  },
  {
    method: 'GET',
    path: '/api/notification-channels',
    auth: true,
    handler: handleListNotificationChannels,
  },
  {
    method: 'POST',
    path: '/api/notification-channels',
    auth: true,
    handler: handleCreateNotificationChannel,
  },
  {
    method: 'POST',
    path: '/api/notification-channels/test',
    auth: true,
    handler: handleTestNotificationDraft,
  },
  {
    method: 'POST',
    path: /^\/api\/notification-channels\/(\d+)\/test$/,
    auth: true,
    handler: handleTestNotificationChannel,
  },
  {
    method: 'PATCH',
    path: /^\/api\/notification-channels\/(\d+)\/enabled$/,
    auth: true,
    handler: handleSetNotificationChannelEnabled,
  },
  {
    method: 'PUT',
    path: /^\/api\/notification-channels\/(\d+)$/,
    auth: true,
    handler: handleUpdateNotificationChannel,
  },
  {
    method: 'DELETE',
    path: /^\/api\/notification-channels\/(\d+)$/,
    auth: true,
    handler: handleDeleteNotificationChannel,
  },
  {
    method: 'GET',
    path: '/api/notification-deliveries',
    auth: true,
    handler: handleListNotificationDeliveries,
  },
  { method: 'GET', path: '/api/settings', auth: true, handler: handleGetSettings },
  { method: 'GET', path: '/api/settings/ai-key', auth: true, handler: handleRevealAiKey },
  { method: 'PUT', path: '/api/settings', auth: true, handler: handleUpdateSettings },
  {
    method: 'GET',
    path: '/api/settings/ai-holidays',
    auth: true,
    handler: handleGetAiHolidays,
  },
  {
    method: 'PUT',
    path: '/api/settings/ai-holidays',
    auth: true,
    handler: handleSaveAiHolidays,
  },
  {
    method: 'POST',
    path: '/api/settings/ai-holidays/reset',
    auth: true,
    handler: handleResetAiHolidays,
  },
  {
    method: 'POST',
    path: '/api/ai/pricing/preview',
    auth: true,
    handler: handlePreviewAiPricing,
  },
  { method: 'POST', path: '/api/settings/ai/test', auth: true, handler: handleTestAi },
  { method: 'PUT', path: '/api/settings/password', auth: true, handler: handleChangePassword },
  { method: 'POST', path: '/api/ai/chat', auth: true, handler: handleAiChat },
  { method: 'GET', path: '/api/stats/traffic', auth: true, handler: handleTrafficStats },
  { method: 'GET', path: '/api/logs/access', auth: true, handler: handleAccessLogs },
  { method: 'GET', path: '/api/logs/audit', auth: true, handler: handleAuditLogs },
];

async function handleApi(req, res, pathname, query) {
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
        sendError(res, 401, '请先登录', { code: 'unauthorized' });
        return;
      }
    }

    await route.handler(req, res, { params, query });
    return;
  }
  sendError(res, 404, '接口不存在');
}

/* ------------------------------------------------------------------ */
/* 公开订阅端点                                                        */
/* ------------------------------------------------------------------ */

function getPublicAggregate(req, slug, query, kind = null) {
  const aggregate = kind
    ? findAggregateBySlugAndKind(slug, kind)
    : findAggregateBySlug(slug);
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
      'X-SubDeck-Format': format.id,
      'X-SubDeck-Mode': result.passthrough ? 'passthrough' : 'aggregate',
    };
    sendPublicContent(req, res, result.content, format.contentType, headers);
  } catch (err) {
    console.error(`[aggregate] 「${aggregate.name}」格式 ${format.id} 生成失败:`, err.message);
    if (err.status === 503) {
      sendText(res, 503, 'All Subscriptions Disabled');
      return;
    }
    sendText(res, 502, 'Format Unavailable');
  }
}

async function handlePublicAggregate(req, res, slug, query) {
  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'subscription',
    targetType: 'aggregate',
    slug,
    variant: 'mihomo',
  });
  const aggregate = getPublicAggregate(req, slug, query, 'substore');
  if (!aggregate) {
    sendText(res, 404, 'Not Found');
    return;
  }
  setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: 'mihomo',
  });

  const format = resolveAggregateFormat('mihomo');
  await sendAggregateContent(req, res, aggregate, format, query);
}

async function handlePublicAggregateFormat(req, res, slug, query) {
  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'subscription',
    targetType: 'aggregate',
    slug,
    variant: String(query.get('target') || 'mihomo').slice(0, 80),
  });
  const aggregate = getPublicAggregate(req, slug, query, 'substore');
  if (!aggregate) {
    sendText(res, 404, 'Not Found');
    return;
  }

  const format = resolveAggregateFormat(query.get('target'));
  if (!format) {
    setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    sendText(res, 400, 'Unsupported Format');
    return;
  }

  setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: format.id,
  });
  await sendAggregateContent(req, res, aggregate, format, query);
}

async function sendRulesAggregateContent(req, res, aggregate) {
  const ruleType = normalizeRuleType(aggregate.config?.ruleType);
  try {
    const result = buildRulesAggregateContent(aggregate);
    const headers = {
      'X-SubDeck-Mode': ruleType === RULE_TYPE_PROXY ? 'rules-aggregate' : `${ruleType}-rules-aggregate`,
      'X-SubDeck-Rule-Type': ruleType,
      'X-SubDeck-Rules': String(result.stats.rules),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) {
      headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    }
    sendPublicContent(req, res, result.content, result.contentType, headers);
  } catch (err) {
    console.error(`[${ruleType}-rules-aggregate] 「${aggregate.name}」生成失败:`, err.message);
    sendText(res, 502, 'Rules Aggregate Unavailable');
  }
}

async function sendBookSourceAggregateContent(req, res, aggregate) {
  try {
    const result = buildBookSourceAggregateContent(aggregate);
    const headers = {
      'X-SubDeck-Mode': 'book-source-aggregate',
      'X-SubDeck-Book-Sources': String(result.stats.bookSources),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) {
      headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    }
    sendPublicContent(req, res, result.content, result.contentType, headers);
  } catch (err) {
    console.error(`[book-source-aggregate] 「${aggregate.name}」生成失败:`, err.message);
    sendText(res, 502, 'Book Source Aggregate Unavailable');
  }
}

async function sendTvboxAggregateContent(req, res, aggregate, query) {
  const wantSingle = String(query.get('format') || '').toLowerCase() === 'single';
  try {
    if (wantSingle) {
      /*
       * 兼容单仓：部分只识别 sites、lives 的旧客户端不解析多仓 urls。
       */
      const merged = await buildTvboxMergedBody(aggregate);
      const headers = {
        'Last-Modified': new Date(merged.cachedAt || aggregate.updatedAt).toUTCString(),
        'X-SubDeck-Mode': 'tvbox-single',
        'X-SubDeck-Cache': merged.cache || 'fresh',
        'X-SubDeck-Sites': String(merged.stats?.sites ?? 0),
        'X-SubDeck-Lives': String(merged.stats?.lives ?? 0),
      };
      if (merged.stale) headers.Warning = '110 - "Response is Stale"';
      if (merged.sourceErrors && merged.sourceErrors.length) {
        headers['X-SubDeck-Partial'] = '1';
      }
      sendPublicContent(req, res, merged.body, 'application/json; charset=utf-8', headers);
      return;
    }

    const result = await buildTvboxAggregateBody(aggregate, {
      publicBaseUrl: publicBaseFor(req),
    });
    const headers = {
      'Last-Modified': new Date(result.cachedAt || aggregate.updatedAt).toUTCString(),
      'X-SubDeck-Mode': 'tvbox-multi-repo',
      'X-SubDeck-Cache': result.cache || 'fresh',
    };
    if (result.stats?.urls !== undefined) {
      headers['X-SubDeck-Urls'] = String(result.stats.urls);
    } else {
      // 命中缓存时没有构建统计，从体积很小的多仓索引里直接取条目数。
      try {
        const urls = JSON.parse(result.body)?.urls;
        if (Array.isArray(urls)) headers['X-SubDeck-Urls'] = String(urls.length);
      } catch {
        /* 缓存内容损坏时交给正常响应；下次重建会覆盖 */
      }
    }
    if (result.stale) headers.Warning = '110 - "Response is Stale"';
    if (result.sourceErrors && result.sourceErrors.length) {
      headers['X-SubDeck-Partial'] = '1';
    }
    sendPublicContent(req, res, result.body, 'application/json; charset=utf-8', headers);
  } catch (err) {
    console.error(`[tvbox-aggregate] 「${aggregate.name}」生成失败:`, err.message);
    sendText(res, 502, 'TVBox Aggregate Unavailable');
  }
}

/*
 * 同一个 TVBox 聚合的公开入口统一由这里处理，便于 .json 在找不到
 * 同名聚合时回退为 TVBox 源资源。
 */
async function serveTvboxAggregate(req, res, slug, query) {
  const aggregate = findAggregateBySlugAndKind(slug, 'tvbox');
  if (!aggregate) return false;
  const wantSingle = String(query.get('format') || '').toLowerCase() === 'single';
  setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: wantSingle ? 'tvbox-single' : 'tvbox-multi',
  });
  const allowed = getPublicAggregate(req, slug, query, 'tvbox');
  if (!allowed) {
    sendText(res, 404, 'Not Found');
    return true;
  }
  await sendTvboxAggregateContent(req, res, allowed, query);
  return true;
}

/* ------------------------------------------------------------------ */
/* AI 网关（公开，使用聚合自己的访问密钥）                              */
/* ------------------------------------------------------------------ */

const AI_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token',
  'Access-Control-Expose-Headers': 'request-id, x-request-id',
  'Access-Control-Max-Age': '86400',
};

/**
 * 网关失败请求的日志标注：detail.error 三件套（1.13.0）。
 * type 区分错误来源；code 是上游原始状态码（拿不到为 0）；status_code 是网关
 * 回给客户端的状态码。只记状态与分类，不记上游响应体或地址。
 */
function recordGatewayError(res, err) {
  const isUpstream = err instanceof AiUpstreamError;
  setAccessContext(res, {
    detail: {
      error: {
        type: isUpstream
          ? 'upstream_error'
          : err instanceof HttpError
            ? 'http_error'
            : 'internal_error',
        code: isUpstream ? Number(err.upstreamStatus) || 0 : 0,
        status_code: Number(err.status) || 0,
      },
    },
  });
}

/** onUsage 回调：把 ai-gateway 采集的消耗指标写进访问日志上下文。 */
function applyAiUsage(res, usage) {
  setAccessContext(res, {
    model: usage.model || '',
    upstreamModel: usage.upstreamModel || '',
    inputTokens: usage.inputTokens || 0,
    outputTokens: usage.outputTokens || 0,
    isStream: Boolean(usage.isStream),
    firstByteMs: usage.firstByteMs || 0,
    detail: usage.detail || {},
  });
}

/**
 * AI 报错通知的失败字段：只保留来源枚举与数字状态码，绝不携带异常
 * message/detail、上游响应、URL 或请求内容。
 */
function gatewayFailureFields(err) {
  if (err instanceof AiUpstreamError) {
    return {
      errorType: 'upstream',
      clientStatus: Number(err.status) || 0,
      upstreamStatus: Number(err.upstreamStatus) || 0,
    };
  }
  if (err instanceof HttpError) {
    return { errorType: 'http', clientStatus: Number(err.status) || 0, upstreamStatus: 0 };
  }
  return { errorType: 'internal', clientStatus: 500, upstreamStatus: 0 };
}

/**
 * 每个 AI 网关请求一个 one-shot 失败上报器。抛错路径在错误响应写出后调用，
 * 流式中途 error 在 onUsage（响应已结束）里调用；一次客户端请求最多计 1 次，
 * 故障转移/重试不重复计数。所有异常在 recordAiGatewayFailure 内吸收。
 */
function createAiGatewayFailureReporter({ aggregate, body, requestId, res }) {
  let reported = false;
  const model = typeof body?.model === 'string' ? body.model.trim() : '';
  return (failure) => {
    if (reported) return;
    // 客户端中途断开（访问日志记 499）不计入，避免把主动取消当成上游故障。
    if (failure?.streamError && (!res.writableEnded || res.destroyed)) return;
    reported = true;
    try {
      recordAiGatewayFailure({
        aggregateId: aggregate.id,
        aggregateName: aggregate.name,
        model,
        requestId,
        ...failure,
      });
    } catch (err) {
      console.warn(`[ai-gateway] AI 报错通知接入失败：${err.message}`);
    }
  };
}

/**
 * 观测字段：客户端原始请求模型与是否携带 safeguards（1.13.0 协议审查 minor-3，
 * 修订版）。挂在入站 body 解析成功后、调 handler 前——reportUsage 只在成功终点
 * 触发，失败路径（throw / 中断 / handler 内 400 直接返回）会丢字段，而分类器
 * 观测恰恰需要失败路径覆盖；入站 context 随响应生命周期落库，三条路径全覆盖。
 * 都只进 detail 不落列：access_logs.model 存的是映射后模型，靠 client_model
 * 才能定位分类器回退流量。消毒：截断 120，空则不写键；safeguards 只记布尔、
 * 仅 true 时写键，内容（可能含工具描述/计划摘要）绝不落库。
 */
function recordGatewayRequestBody(res, body) {
  const clientModel = typeof body?.model === 'string' ? body.model.trim().slice(0, 120) : '';
  const detail = {};
  if (clientModel) detail.client_model = clientModel;
  if (body && typeof body === 'object' && body.safeguards != null) detail.has_safeguards = true;
  setAccessContext(res, { detail });
}

async function handleAiGateway(req, res, pathname, query) {
  if (pathname !== '/cc' && !pathname.startsWith('/cc/')) return false;

  // 每个网关请求都带可关联的请求 ID，便于客户端错误上报与服务端排障。
  // 同一个 ID 会写进访问日志 detail.request_id，客户端报错时可直接反查日志行；
  // 它与上游返回的 request-id（detail.upstream_request_id）是不同链路的两层 ID。
  const requestId = setGatewayRequestId(res);
  for (const [key, value] of Object.entries(AI_CORS_HEADERS)) res.setHeader(key, value);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }

  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    slug: '',
    variant: 'unknown',
    detail: { request_id: requestId },
  });

  const match = pathname.match(/^\/cc\/([A-Za-z0-9._-]+)(\/.*)?$/);
  if (!match) {
    sendAnthropicError(res, 404, 'Not Found', AI_CORS_HEADERS);
    return true;
  }
  const slug = match[1];
  let rest = match[2] || '';
  if (rest.endsWith('/')) rest = rest.replace(/\/+$/, '');
  setAccessContext(res, { slug, variant: rest || 'info' });
  const openAiInbound =
    rest === '/v1/chat/completions' ||
    rest === '/v1/responses' ||
    rest === '/v1/responses/compact';
  const sendGatewayError = (status, message, headers = {}) => {
    if (openAiInbound) sendOpenAiError(res, status, message, headers);
    else sendAnthropicError(res, status, message, headers);
  };

  const aggregate = findAggregateBySlugAndKind(slug, 'ai');
  if (!aggregate || !aggregate.enabled || !aggregate.accessToken) {
    sendGatewayError(404, 'Not Found', AI_CORS_HEADERS);
    return true;
  }
  setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: rest || 'info',
  });

  // 多个认证头可以同时存在；任意一个匹配聚合访问密钥即视为通过。
  const providedTokens = collectGatewayTokens(req.headers, query.get('token') || '');
  if (!providedTokens.some((token) => safeEqual(aggregate.accessToken, token))) {
    sendGatewayError(401, '无效的网关访问密钥', {
      ...AI_CORS_HEADERS,
      'WWW-Authenticate': 'Bearer',
    });
    return true;
  }

  if (!rest) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendAnthropicError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'GET, HEAD',
      });
      return true;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end();
      return true;
    }
    sendGatewayInfo(res, aggregate);
    return true;
  }

  if (rest === '/v1/models') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendAnthropicError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'GET, HEAD',
      });
      return true;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end();
      return true;
    }
    sendModels(res, aggregate);
    return true;
  }

  if (rest.startsWith('/v1/models/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendAnthropicError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'GET, HEAD',
      });
      return true;
    }
    sendModel(res, aggregate, rest.slice('/v1/models/'.length));
    return true;
  }

  if (rest === '/v1/chat/completions') {
    if (req.method !== 'POST') {
      sendOpenAiError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'POST, OPTIONS',
      });
      return true;
    }
    let body;
    try {
      body = await readJson(req, AI_BODY_LIMIT);
    } catch (err) {
      sendOpenAiError(
        res,
        err instanceof HttpError ? err.status : 400,
        err.message || '请求体不合法',
        AI_CORS_HEADERS
      );
      return true;
    }
    recordGatewayRequestBody(res, body);

    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const notifyFailure = createAiGatewayFailureReporter({ aggregate, body, requestId, res });
    try {
      await handleChatCompletionsRequest({
        res,
        aggregate,
        body,
        clientHeaders: req.headers,
        signal: controller.signal,
        onUpstream: (upstream) => {
          setAccessContext(res, {
            detail: {
              model: upstream.model,
              modelName: upstream.resource?.name || '',
              // 聚合网关的 target_name 是聚合名，上游资源名另存 detail（1.13.0）。
              upstream_resource: upstream.resource?.name || '',
              // 稳定归属键（1.13.2）：资源名称可改，可用性面板优先按 ID/slug 归属。
              resource_id: upstream.resource?.id || null,
              resource_slug: upstream.resource?.slug || '',
              protocol: upstream.protocol,
              endpoint_type: upstream.endpointType || '',
            },
          });
        },
        onUsage: (usage) => {
          applyAiUsage(res, usage);
          if (usage?.detail?.stream_error === true) {
            notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return true;
      recordGatewayError(res, err);
      if (err instanceof AiUpstreamError || err instanceof HttpError) {
        sendOpenAiError(res, err.status, err.message, AI_CORS_HEADERS);
      } else {
        console.error('[ai-gateway] OpenAI 入站请求失败:', err.message);
        sendOpenAiError(res, 500, '网关内部错误', AI_CORS_HEADERS);
      }
      notifyFailure(gatewayFailureFields(err));
    }
    return true;
  }

  if (rest === '/v1/responses' || rest === '/v1/responses/compact') {
    if (req.method !== 'POST') {
      sendOpenAiError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'POST, OPTIONS',
      });
      return true;
    }
    let body;
    try {
      body = await readJson(req, AI_BODY_LIMIT);
    } catch (err) {
      sendOpenAiError(
        res,
        err instanceof HttpError ? err.status : 400,
        err.message || '请求体不合法',
        AI_CORS_HEADERS
      );
      return true;
    }
    recordGatewayRequestBody(res, body);
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const notifyFailure = createAiGatewayFailureReporter({ aggregate, body, requestId, res });
    try {
      await handleResponsesRequest({
        res,
        aggregate,
        body,
        clientHeaders: req.headers,
        signal: controller.signal,
        compact: rest === '/v1/responses/compact',
        onUpstream: (upstream) => {
          setAccessContext(res, {
            detail: {
              model: upstream.model,
              modelName: upstream.resource?.name || '',
              upstream_resource: upstream.resource?.name || '',
              resource_id: upstream.resource?.id || null,
              resource_slug: upstream.resource?.slug || '',
              protocol: upstream.protocol,
              endpoint_type: upstream.endpointType || '',
            },
          });
        },
        onUsage: (usage) => {
          applyAiUsage(res, usage);
          if (usage?.detail?.stream_error === true) {
            notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return true;
      recordGatewayError(res, err);
      if (err instanceof AiUpstreamError || err instanceof HttpError) {
        sendOpenAiError(res, err.status, err.message, AI_CORS_HEADERS);
      } else {
        console.error('[ai-gateway] Responses 入站请求失败:', err.message);
        sendOpenAiError(res, 500, '网关内部错误', AI_CORS_HEADERS);
      }
      notifyFailure(gatewayFailureFields(err));
    }
    return true;
  }

  if (rest === '/v1/messages' || rest === '/v1/messages/count_tokens') {
    if (req.method !== 'POST') {
      sendAnthropicError(res, 405, 'Method Not Allowed', {
        ...AI_CORS_HEADERS,
        Allow: 'POST, OPTIONS',
      });
      return true;
    }
    const versionError = validateAnthropicVersionHeader(req.headers['anthropic-version']);
    if (versionError) {
      sendAnthropicError(res, 400, versionError, AI_CORS_HEADERS);
      return true;
    }
    let body;
    try {
      body = await readJson(req, AI_BODY_LIMIT);
    } catch (err) {
      sendAnthropicError(
        res,
        err instanceof HttpError ? err.status : 400,
        err.message || '请求体不合法',
        AI_CORS_HEADERS
      );
      return true;
    }
    recordGatewayRequestBody(res, body);
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const onUpstream = (upstream) => {
      setAccessContext(res, {
        detail: {
          model: upstream.model,
          modelName: upstream.resource?.name || '',
          // 聚合网关的 target_name 是聚合名，上游资源名另存 detail（1.13.0）。
          upstream_resource: upstream.resource?.name || '',
          // 稳定归属键（1.13.2）：资源名称可改，可用性面板优先按 ID/slug 归属。
          resource_id: upstream.resource?.id || null,
          resource_slug: upstream.resource?.slug || '',
          protocol: upstream.protocol,
        },
      });
    };
    // count_tokens 是辅助计数（失败回退本地估算），不进入 AI 报错通知口径。
    const countTokensOnly = rest.endsWith('/count_tokens');
    const notifyFailure = countTokensOnly
      ? null
      : createAiGatewayFailureReporter({ aggregate, body, requestId, res });
    const onUsage = (usage) => {
      applyAiUsage(res, usage);
      if (notifyFailure && usage?.detail?.stream_error === true) {
        notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
      }
    };
    try {
      if (countTokensOnly) {
        await handleCountTokensRequest({
          res,
          aggregate,
          body,
          clientHeaders: req.headers,
          signal: controller.signal,
          onUpstream,
          onUsage,
        });
      } else {
        await handleMessagesRequest({
          res,
          aggregate,
          body,
          clientHeaders: req.headers,
          signal: controller.signal,
          onUpstream,
          onUsage,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return true;
      recordGatewayError(res, err);
      if (err instanceof AiUpstreamError || err instanceof HttpError) {
        sendAnthropicError(res, err.status, err.message, AI_CORS_HEADERS);
      } else {
        console.error('[ai-gateway] 请求失败:', err.message);
        sendAnthropicError(res, 500, '网关内部错误', AI_CORS_HEADERS);
      }
      if (notifyFailure) notifyFailure(gatewayFailureFields(err));
    }
    return true;
  }

  sendAnthropicError(res, 404, 'Not Found', AI_CORS_HEADERS);
  return true;
}

async function handlePublic(req, res, pathname, query) {
  let match;
  let expectedKind;
  let expectedRuleType = '';
  let tvboxRoute = false;
  if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await handlePublicAggregate(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)$/))) {
    await handlePublicAggregateFormat(req, res, match[1], query);
    return true;
  } else if (
    (match = pathname.match(/^\/rules\/proxy\/([A-Za-z0-9._-]+)\.list$/))
  ) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'rules',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'list',
    });
    const aggregate = findAggregateBySlugAndKind(match[1], 'rules');
    // 代理规则聚合与资源统一使用 /rules/proxy/<slug>.list。
    if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === RULE_TYPE_PROXY) {
      setAccessContext(res, {
        targetType: 'aggregate',
        targetId: aggregate.id,
        targetName: aggregate.name,
        slug: aggregate.slug,
      });
      const allowed = getPublicAggregate(req, match[1], query, 'rules');
      if (!allowed) {
        sendText(res, 404, 'Not Found');
        return true;
      }
      await sendRulesAggregateContent(req, res, allowed);
      return true;
    }
    expectedKind = 'rules';
    expectedRuleType = RULE_TYPE_PROXY;
    setAccessContext(res, { targetType: 'resource' });
  } else if ((match = pathname.match(/^\/rules\/replacerule\/([A-Za-z0-9._-]+)\.json$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'replacerule',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'json',
    });
    const aggregate = findAggregateBySlugAndKind(match[1], 'rules');
    if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === LEGADO_RULE_TYPE_REPLACE) {
      setAccessContext(res, {
        targetType: 'aggregate',
        targetId: aggregate.id,
        targetName: aggregate.name,
        slug: aggregate.slug,
      });
      const allowed = getPublicAggregate(req, match[1], query, 'rules');
      if (!allowed) {
        sendText(res, 404, 'Not Found');
        return true;
      }
      await sendRulesAggregateContent(req, res, allowed);
      return true;
    }
    expectedKind = 'rules';
    expectedRuleType = LEGADO_RULE_TYPE_REPLACE;
    setAccessContext(res, { targetType: 'resource', variant: 'json' });
  } else if ((match = pathname.match(/^\/rules\/tocrule\/([A-Za-z0-9._-]+)\.json$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'tocrule',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'json',
    });
    const aggregate = findAggregateBySlugAndKind(match[1], 'rules');
    if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === LEGADO_RULE_TYPE_TOC) {
      setAccessContext(res, {
        targetType: 'aggregate',
        targetId: aggregate.id,
        targetName: aggregate.name,
        slug: aggregate.slug,
      });
      const allowed = getPublicAggregate(req, match[1], query, 'rules');
      if (!allowed) {
        sendText(res, 404, 'Not Found');
        return true;
      }
      await sendRulesAggregateContent(req, res, allowed);
      return true;
    }
    expectedKind = 'rules';
    expectedRuleType = LEGADO_RULE_TYPE_TOC;
    setAccessContext(res, { targetType: 'resource', variant: 'json' });
  } else if ((match = pathname.match(/^\/tvbox\/([A-Za-z0-9._-]+)\.json$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'tvbox',
      targetType: 'aggregate',
      slug: match[1],
      variant:
        String(query.get('format') || '').toLowerCase() === 'single'
          ? 'tvbox-single'
          : 'tvbox-multi',
    });
    if (await serveTvboxAggregate(req, res, match[1], query)) return true;
    tvboxRoute = true;
    setAccessContext(res, { targetType: 'resource', variant: 'source' });
  } else if ((match = pathname.match(/^\/booksource\/([A-Za-z0-9._-]+)\.json$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'booksource',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'json',
    });
    const aggregate = findAggregateBySlugAndKind(match[1], 'book_source');
    if (aggregate) {
      setAccessContext(res, {
        targetType: 'aggregate',
        targetId: aggregate.id,
        targetName: aggregate.name,
        slug: aggregate.slug,
      });
      const allowed = getPublicAggregate(req, match[1], query, 'book_source');
      if (!allowed) {
        sendText(res, 404, 'Not Found');
        return true;
      }
      await sendBookSourceAggregateContent(req, res, allowed);
      return true;
    }
    expectedKind = 'legado_book_source';
    setAccessContext(res, { targetType: 'resource', variant: 'source' });
  } else if ((match = pathname.match(/^\/raw\/([A-Za-z0-9._-]+)\.txt$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'raw',
      targetType: 'resource',
      slug: match[1],
    });
    expectedKind = 'raw';
  } else {
    return false;
  }

  const resource = findResourceBySlug(match[1]);
  const notFound = () => {
    sendText(res, 404, 'Not Found');
    return true;
  };
  if (resource) {
    setAccessContext(res, {
      targetId: resource.id,
      targetName: resource.name,
      slug: resource.slug,
      variant:
        resource.kind === 'rules'
          ? normalizeRuleType(resource.ruleType) === RULE_TYPE_PROXY
            ? 'list'
            : 'json'
          : resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source'
            ? 'source'
            : resource.format || 'text',
    });
  }
  if (!resource || !resource.enabled) return notFound();
  const allowedKind = tvboxRoute
    ? resource.kind === 'tvbox_json'
    : resource.kind === expectedKind &&
      (!expectedRuleType ||
        (resource.kind === 'rules' &&
          normalizeRuleType(resource.ruleType) === expectedRuleType));
  if (!allowedKind) return notFound();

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
  if (ext === '.html') headers['Content-Security-Policy'] = cspFor();
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */

async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }
  const pathname = url.pathname;

  try {
    // 0. 探活：无需鉴权，供容器编排与反向代理区分「进程存活」和「鉴权失败」。
    if (pathname === '/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
          allow: 'GET, HEAD',
          'content-type': 'text/plain; charset=utf-8',
        });
        res.end('Method Not Allowed');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(
        req.method === 'HEAD'
          ? undefined
          : JSON.stringify({ status: 'ok', version: VERSION })
      );
      return;
    }

    // 1. 工作台固定在同源 /deck 下：登录页、面板静态文件与 API。
    if (isDeckPath(pathname)) {
      const deckPath = pathname === '/deck' ? '/index.html' : pathname.slice('/deck'.length);
      if (deckPath === '/api' || deckPath.startsWith('/api/')) {
        await handleApi(req, res, deckPath, url.searchParams);
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (serveStatic(req, res, deckPath || '/index.html')) return;
      }
      sendText(res, 404, 'Not Found');
      return;
    }

    // 2. AI 模型网关：公开地址，使用聚合自己的访问密钥；支持 POST / OPTIONS。
    if (pathname === '/cc' || pathname.startsWith('/cc/')) {
      if (await handleAiGateway(req, res, pathname, url.searchParams)) return;
    }

    // 3. 已发布的规则集 / TVBox 源 / 聚合订阅始终公开，带 token 的照常校验。
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (await handlePublic(req, res, pathname, url.searchParams)) return;
    }

    // 4. 工作台 API（登录保护）。
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url.searchParams);
      return;
    }

    // 5. 单入口工作台：登录页与全部管理页面都由同一套静态资源提供。
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(req, res, pathname)) return;
    }
    sendText(res, 404, 'Not Found');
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
}

const server = http.createServer(handleRequest);

async function main() {
  await ensureAdminPassword((line) => console.log(line));

  // 解析 TRUST_PROXY 中的主机名（如 iStoreOS.lan），并定期刷新以跟随地址变化。
  // 解析失败不会中断启动，只是暂不信任该主机名指向的地址。
  let lastUnresolved = null;
  const reportTrustHosts = ({ hosts, unresolved }) => {
    const key = unresolved.join(',');
    if (key === lastUnresolved) return;
    lastUnresolved = key;
    if (unresolved.length) {
      console.warn(`[server] TRUST_PROXY 主机名解析失败，暂不信任其地址：${unresolved.join(', ')}`);
    } else if (hosts.length) {
      console.log(`[server] TRUST_PROXY 主机名已解析：${hosts.join(', ')}`);
    }
  };
  const refreshTrustHosts = () =>
    refreshTrustProxyHosts()
      .then(reportTrustHosts)
      .catch((err) => console.error('[server] 刷新 TRUST_PROXY 主机名失败:', err.message));
  await refreshTrustHosts();
  setInterval(refreshTrustHosts, TRUST_PROXY_HOST_REFRESH_MS).unref();

  // 启动容器内的订阅转换核心；失败时仍保留工作台的其他功能。
  try {
    const embeddedUrl = await startEmbeddedSubStore();
    if (embeddedUrl) setSubStoreApiUrl(embeddedUrl);
  } catch (err) {
    console.error(`[substore] 内嵌订阅引擎启动失败：${err.message}`);
  }

  // 独立的 Unix socket 入口，只给反向代理使用。连接上带可信标记后，
  // resolveClientIp() 才会解析 X-Forwarded-For；TCP 端口上的请求（包括
  // nginx 自己发起的直连）一律记录 socket 对端地址。
  let proxySocketServer = null;
  if (PROXY_SOCKET) {
    // Windows 上的本地域套接字是命名管道（\\.\pipe\...），没有文件系统路径。
    const socketIsPipe = process.platform === 'win32';
    try {
      if (!socketIsPipe) {
        fs.mkdirSync(path.dirname(PROXY_SOCKET), { recursive: true });
        // 异常退出可能留下 socket 文件，listen 前先清掉，避免 EADDRINUSE。
        try {
          fs.unlinkSync(PROXY_SOCKET);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
      proxySocketServer = http.createServer(handleRequest);
      proxySocketServer.on('connection', (socket) => {
        socket[TRUSTED_PROXY_SOCKET] = true;
      });
      proxySocketServer.on('error', (err) => {
        console.error(`[server] 代理 socket ${PROXY_SOCKET} 监听失败:`, err.message);
        process.exit(1);
      });
      proxySocketServer.listen(PROXY_SOCKET, () => {
        if (!socketIsPipe) {
          try {
            // nginx worker 与 Sub-Deck 可能不是同一用户，用 0666 让双方都能连接。
            fs.chmodSync(PROXY_SOCKET, 0o666);
          } catch (err) {
            console.warn(`[server] 无法设置代理 socket 权限：${err.message}`);
          }
        }
        console.log(`  代理 socket: ${PROXY_SOCKET}`);
      });
    } catch (err) {
      console.error('[server] 代理 socket 初始化失败:', err);
      process.exit(1);
    }
  }

  server.listen(PORT, HOST, () => {
    const ai = readAiConfig();
    startResourceSync();
    startVersionRetention();
    startSubscriptionChecks();
    startBookSourceChecks();
    startLogRetention();
    console.log('');
    console.log(`  Sub-Deck v${VERSION} 已启动`);
    console.log(`  访问地址: http://localhost:${PORT}`);
    console.log(`  数据目录: ${DATA_DIR}`);
    console.log(`  AI 助手: ${ai.apiKey ? `已配置（${ai.model || '未设置模型'}）` : '未配置'}`);
    if (isSubStoreConfigured()) {
      console.log(`  订阅引擎: ${getEmbeddedSubStoreStatus().running ? '容器内运行' : '外部连接'}`);
    } else {
      console.log('  订阅引擎: 未启动（缺少 sub-store.bundle.cjs，可设置 SUBSTORE_BUNDLE_PATH）');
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
    // 访问日志是异步批量落库的，关闭数据库前先把队列写掉。
    const closeDb = () => {
      try {
        flushAccessLogs();
      } catch (err) {
        console.error('[server] 关闭前写入访问日志失败:', err.message);
      }
      try {
        db.close();
      } catch {
        /* ignore */
      }
    };
    const force = setTimeout(() => {
      closeDb();
      process.exit(0);
    }, 5000);
    force.unref();
    try {
      server.close();
    } catch {
      /* ignore */
    }
    try {
      proxySocketServer?.close();
    } catch {
      /* ignore */
    }
    if (PROXY_SOCKET && process.platform !== 'win32') {
      try {
        fs.unlinkSync(PROXY_SOCKET);
      } catch {
        /* ignore */
      }
    }
    stopEmbeddedSubStore()
      .catch(() => {})
      .finally(() => {
        clearTimeout(force);
        closeDb();
        process.exit(0);
      });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
