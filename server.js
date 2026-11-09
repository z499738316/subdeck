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
  updateResourceAiBudget,
  updateResourceAiKeyStrategy,
  updateResourceTvboxTemplates,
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
  clearHolidayRemoteCache,
  readHolidayRemoteConfig,
  refreshHolidayCalendar,
  saveHolidayRemoteConfig,
  startHolidayRefreshScheduler,
  stopHolidayRefreshScheduler,
} from './src/holiday-fetch.js';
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
  BEHAVIORS,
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
  buildProfileContent,
  ensureProfileSubscriptionLinks,
} from './src/profile.js';
import {
  diffAggregateVersions,
  listAggregateVersions,
  recordAggregateVersionSafe,
  restoreAggregateVersion,
  startAggregateVersionRetention,
} from './src/aggregate-versions.js';
import {
  convertRuleSources,
  normalizeRuleFormat,
  normalizeStrategy,
  parseRuleSource,
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_IDS,
  RULE_FORMAT_MIHOMO_TEXT,
  RULE_FORMAT_MIHOMO_YAML,
  RULE_FORMAT_SING_BOX,
  RULE_FORMAT_INFO,
} from './src/rule-formats.js';
import {
  checkAggregationServer,
  checkAllAggregationServers,
  checkMcpServer,
  createAggregationServer,
  createMcpAggregation,
  createMcpServer,
  deleteAggregationServer,
  deleteMcpAggregation,
  deleteMcpServer,
  exportMcpConfig,
  getAggregationToolsConfig,
  getMcpAggregation,
  getMcpResource,
  getResourceToolsConfig,
  listMcpAggregations,
  listMcpResources,
  saveAggregationToolPrefs,
  saveResourceToolPrefs,
  updateAggregationServer,
  updateMcpAggregation,
  updateMcpServer,
} from './src/mcp.js';
import {
  builtinMcpServerItem,
  ensureMcpProfiles,
  getEffectiveTools,
  getMcpBuiltinEnabled,
  getMcpToolConfigForClient,
  listMcpProfiles,
  resetMcpToolPrefs,
  setMcpBuiltinEnabled,
  updateMcpToolPrefs,
} from './src/mcp-server.js';
import {
  createMcpToken,
  getMcpTokenSummary,
  listMcpTokens,
  revokeMcpToken,
  rotateMcpToken,
} from './src/mcp-tokens.js';
import {
  broadcastToolsChanged,
  closeAllMcpStreams,
  closeMcpStreamsForEndpoint,
  closeMcpStreamsForToken,
  handleMcpEndpoint,
  startMcpBackgroundRefresh,
} from './src/mcp-gateway.js';
import { buildPublicUrl, resolvePublicUrl } from './src/public-url.js';
import {
  checkAllFamilyServices,
  checkFamilyService,
  clearFamilyStatusPageToken,
  createFamilyService,
  deleteFamilyService,
  familyStatusPageData,
  getFamilyService,
  getFamilyStatusPageConfig,
  getFamilyStatusPageLink,
  getPublicFamilyStatusPage,
  isFamilyProbeEnabled,
  listFamilyChecks,
  listFamilyServices,
  setFamilyProbeEnabled,
  startFamilyChecks,
  stopFamilyChecks,
  updateFamilyService,
  updateFamilyStatusPage,
} from './src/family.js';
import {
  buildClientGuide,
  copyClientGuideValue,
  getClientLabels,
  getClientStatus,
  saveClientLabels,
} from './src/client-guide.js';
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
  MAX_ASR_BODY_BYTES,
  acquireAsrCapacity,
  assertNonChatAggregateBudget,
  collectGatewayTokens,
  handleAudioSpeechRequest,
  handleAudioTranscriptionRequest,
  handleChatCompletionsRequest,
  handleCountTokensRequest,
  handleEmbeddingsRequest,
  handleImageGenerationRequest,
  handleMessagesRequest,
  handleModerationRequest,
  handleRerankRequest,
  handleResponsesRequest,
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
  parseMultipartContentType,
  sanitizeUpstreamError,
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
import {
  budgetHasConfig,
  normalizeAiBudget,
} from './src/ai-budget-config.js';
import {
  getAiUsageReport,
  getBudgetUsage,
  pruneAiUsageCounters,
  recordAiUsage,
} from './src/ai-budget.js';
import {
  AI_UPSTREAM_KEY_MAX,
  createUpstreamKey,
  deleteUpstreamKey,
  listUpstreamKeys,
  updateUpstreamKey,
} from './src/ai-upstream-keys.js';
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
  exportBookSourceCheckCsv,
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
  cancelTvboxCheckRun,
  getTvboxCheckDetail,
  getTvboxCheckSummary,
  invalidateTvboxLiveChannels,
  listTvboxCheckRuns,
  previewTvboxTemplates,
  startTvboxCheckRun,
  startTvboxChecks,
} from './src/tvbox-checks.js';
import { normalizeTvboxTemplates } from './src/tvbox-templates.js';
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
import { decryptSecret, encryptSecret, getSecretKey, safeEqual, sha1 } from './src/crypto.js';
import { ifNoneMatchMatches } from './src/http-conditional.js';

const VERSION = '1.34.0';
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const BODY_LIMIT = 8 * 1024 * 1024;
const AI_BODY_LIMIT = 32 * 1024 * 1024;
// ASR 上传读取超时：避免慢速上传长期占用准入名额。
const ASR_BODY_READ_TIMEOUT_MS = 60_000;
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
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'";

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

function mcpPublicInfo(req) {
  const info = req
    ? resolvePublicUrl(req, { configured: getPublicBaseUrl() })
    : resolvePublicUrl(null, { configured: getPublicBaseUrl() });
  return {
    baseUrl: info.baseUrl,
    urlSource: info.urlSource,
    publicUrlAvailable: info.publicUrlAvailable,
    warning: info.warning,
    configuredInvalid: info.configuredInvalid,
  };
}

function publicBaseFor(req) {
  return mcpPublicInfo(req).baseUrl;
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

/**
 * 原始请求体缓冲：ASR multipart 需要原样转发，不能经过 JSON 解析或文本解码。
 * 超过上限立即 413，不落临时文件。
 * 带 Content-Length 时预分配单块缓冲，避免 chunks + concat 的双份拷贝；
 * timeoutMs > 0 时限制整个读取阶段，防止慢速上传长期占用 ASR 准入名额。
 */
async function readRawBody(req, limit, { timeoutMs = 0 } = {}) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, '请求体过大');
  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      const error = new HttpError(408, '上传超时');
      req.destroy(error);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
  try {
    if (Number.isInteger(declared) && declared > 0) {
      const buffer = Buffer.allocUnsafe(declared);
      let offset = 0;
      for await (const chunk of req) {
        if (offset + chunk.length > limit) throw new HttpError(413, '请求体过大');
        chunk.copy(buffer, offset);
        offset += chunk.length;
      }
      return offset === declared ? buffer : buffer.subarray(0, offset);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, '请求体过大');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } finally {
    if (timer) clearTimeout(timer);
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
  // W2-D4：TVBox 内容或来源变化后，旧的直播频道缓存立即失效。
  if (
    existing.kind === 'tvbox_json' &&
    (updated.content !== existing.content || updated.sourceUrl !== existing.sourceUrl)
  ) {
    invalidateTvboxLiveChannels(existing.id);
  }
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
  if (existing.kind === 'tvbox_json') invalidateTvboxLiveChannels(existing.id);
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
  sendJson(res, 200, { settings: getSettingsForClient(), ...mcpPublicInfo(req) });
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

async function handleRefreshAiHolidays(req, res) {
  const body = await readJson(req);
  const year =
    body.year === undefined || body.year === null || body.year === ''
      ? null
      : Number(body.year);
  const result = await refreshHolidayCalendar({ year });
  audit(req, 'holiday.refresh', {
    targetType: 'settings',
    targetName: '节假日数据',
    detail: {
      years: result.years,
      trigger: 'manual',
      results: (result.results || []).map((item) => ({
        year: item.year,
        status: item.status,
        source: item.source,
        httpStatus: item.httpStatus,
        durationMs: item.durationMs,
        entries: item.entries,
        errorCode: item.code || undefined,
      })),
      conflictYears: result.conflictYears,
    },
  });
  sendJson(res, 200, { ...result, remote: describeHolidayCalendar().remote });
}

async function handleUpdateAiHolidaySource(req, res) {
  const body = await readJson(req);
  const before = readHolidayRemoteConfig();
  const config = saveHolidayRemoteConfig(body);
  if (config.enabled) startHolidayRefreshScheduler();
  else stopHolidayRefreshScheduler();
  audit(req, 'holiday.source', {
    targetType: 'settings',
    targetName: '节假日数据源',
    detail: {
      enabled: config.enabled,
      refreshHours: config.refreshHours,
      beforeEnabled: before.enabled,
      beforeRefreshHours: before.refreshHours,
    },
  });
  sendJson(res, 200, { remote: describeHolidayCalendar().remote });
}

async function handleClearAiHolidayCache(req, res) {
  const result = clearHolidayRemoteCache();
  audit(req, 'holiday.cache_clear', {
    targetType: 'settings',
    targetName: '节假日远程缓存',
    detail: { clearedYears: result.clearedYears },
  });
  sendJson(res, 200, { ...result, remote: describeHolidayCalendar().remote });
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

/* ------------------------------------------------------------------ */
/* D8：AI 预算与上游多 key（管理端）                                    */
/* ------------------------------------------------------------------ */

function requireAiModelResource(id) {
  const resource = findResourceById(id);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  return resource;
}

function budgetPayload(budget) {
  const value = normalizeAiBudget(budget || {}, { strict: false }).value;
  return budgetHasConfig(value) ? value : null;
}

function budgetUsagePreview(resource, now = Date.now()) {
  return {
    day: getBudgetUsage('model', resource.id, 'day', now),
    month: getBudgetUsage('model', resource.id, 'month', now),
  };
}

function handleGetResourceAiBudget(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  sendJson(res, 200, {
    budget: budgetPayload(resource.ai?.budget),
    keyStrategy: resource.ai?.keyStrategy === 'first' ? 'first' : 'rotate',
    usage: budgetUsagePreview(resource),
  });
}

async function updateResourceAiBudgetHandler(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  const body = await readJson(req);
  if (!Object.prototype.hasOwnProperty.call(body, 'budget')) {
    throw new HttpError(400, '缺少预算配置');
  }
  const normalized = normalizeAiBudget(body.budget || {});
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      errorDetails: normalized.errorDetails,
      code: 'invalid_ai_budget',
    });
  }
  let updated = resource;
  if (body.budget === null || !budgetHasConfig(normalized.value)) {
    updated = updateResourceAiBudget(resource.id, null);
  } else {
    updated = updateResourceAiBudget(resource.id, normalized.value);
  }
  let strategyChanged = false;
  if (typeof body.keyStrategy === 'string' && body.keyStrategy.trim()) {
    const strategy = body.keyStrategy.trim();
    if (strategy !== 'rotate' && strategy !== 'first') {
      throw new HttpError(400, '上游密钥策略必须是 rotate 或 first', {
        code: 'invalid_ai_key_strategy',
      });
    }
    if (strategy !== (resource.ai?.keyStrategy || 'rotate')) {
      updated = updateResourceAiKeyStrategy(resource.id, strategy);
      strategyChanged = true;
    }
  }
  audit(req, 'resource.ai_budget_update', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: {
      budget: budgetPayload(updated.ai?.budget),
      keyStrategyChanged: strategyChanged,
    },
  });
  sendJson(res, 200, {
    budget: budgetPayload(updated.ai?.budget),
    keyStrategy: updated.ai?.keyStrategy === 'first' ? 'first' : 'rotate',
    usage: budgetUsagePreview(updated),
  });
}

function handleListResourceUpstreamKeys(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  sendJson(res, 200, {
    ...listUpstreamKeys(resource.id),
    max: AI_UPSTREAM_KEY_MAX,
    resource: { id: resource.id, name: resource.name },
  });
}

async function handleCreateResourceUpstreamKey(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  const body = await readJson(req);
  const key = createUpstreamKey(resource.id, body);
  const list = listUpstreamKeys(resource.id);
  audit(req, 'resource.ai_upstream_key_create', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: {
      keyName: key.name,
      enabled: key.enabled,
      count: list?.count || 0,
    },
  });
  sendJson(res, 201, { key });
}

async function handleUpdateResourceUpstreamKey(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  const body = await readJson(req);
  const before = listUpstreamKeys(resource.id)?.items.find(
    (item) => Number(item.id) === Number(params[1])
  );
  if (!before) throw new HttpError(404, '上游密钥不存在');
  const key = updateUpstreamKey(resource.id, params[1], body);
  const list = listUpstreamKeys(resource.id);
  audit(req, 'resource.ai_upstream_key_update', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: {
      keyName: key.name,
      enabled: key.enabled,
      keyChanged: Boolean(
        body.key !== undefined && body.key !== null && String(body.key).trim()
      ),
      count: list?.count || 0,
    },
  });
  sendJson(res, 200, { key });
}

function handleDeleteResourceUpstreamKey(req, res, { params }) {
  const resource = requireAiModelResource(params[0]);
  const before = listUpstreamKeys(resource.id)?.items.find(
    (item) => Number(item.id) === Number(params[1])
  );
  if (!before) throw new HttpError(404, '上游密钥不存在');
  deleteUpstreamKey(resource.id, params[1]);
  const list = listUpstreamKeys(resource.id);
  audit(req, 'resource.ai_upstream_key_delete', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: {
      keyName: before.name,
      enabled: before.enabled,
      count: list?.count || 0,
    },
  });
  sendJson(res, 200, { ok: true });
}

async function handleUpdateSettings(req, res) {
  const body = await readJson(req);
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
  sendJson(res, 200, { settings, ...mcpPublicInfo(req) });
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
    task: body.task,
  });
  audit(req, 'ai.chat', {
    targetType: resource ? 'resource' : 'settings',
    targetId: resource?.id ?? null,
    targetName: resource?.name || 'AI 助手',
    detail: { desiredKind: body.desiredKind || '', task: result.budget?.task || body.task || 'chat' },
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

/* D8：聚合级预算读写；只改 config.budget，不动模型列表与其他配置。 */
function requireAiAggregate(id) {
  const aggregate = findAggregateById(id);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  if (aggregate.kind !== 'ai') throw new HttpError(400, '该聚合不是 AI 聚合');
  return aggregate;
}

function aggregateBudgetUsagePreview(aggregate, now = Date.now()) {
  return {
    day: getBudgetUsage('aggregate', aggregate.id, 'day', now),
    month: getBudgetUsage('aggregate', aggregate.id, 'month', now),
  };
}

function handleGetAggregateAiBudget(req, res, { params }) {
  const aggregate = requireAiAggregate(params[0]);
  sendJson(res, 200, {
    budget: budgetPayload(aggregate.config?.budget),
    usage: aggregateBudgetUsagePreview(aggregate),
  });
}

async function handleUpdateAggregateAiBudget(req, res, { params }) {
  const aggregate = requireAiAggregate(params[0]);
  const body = await readJson(req);
  if (!Object.prototype.hasOwnProperty.call(body, 'budget')) {
    throw new HttpError(400, '缺少预算配置');
  }
  const normalized = normalizeAiBudget(body.budget || {});
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      errorDetails: normalized.errorDetails,
      code: 'invalid_ai_budget',
    });
  }
  const config = { ...(aggregate.config || {}) };
  if (budgetHasConfig(normalized.value)) config.budget = normalized.value;
  else delete config.budget;
  const updated = updateAggregate(aggregate.id, { ...aggregate, config });
  audit(req, 'aggregate.ai_budget_update', {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    detail: { budget: budgetPayload(updated.config?.budget) },
  });
  sendJson(res, 200, {
    budget: budgetPayload(updated.config?.budget),
    usage: aggregateBudgetUsagePreview(updated),
  });
}

async function handleCreateAggregate(req, res) {
  const body = await readJson(req);
  const { errors, warnings, fieldErrors, value } = normalizeAggregateInput(body);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, warnings, fieldErrors });
  }
  assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType);
  const created = insertAggregate(value);
  const subscriptions = aggregateSubscriptionNames(created);
  if (created.kind === 'substore' && subscriptions.length) {
    try {
      await ensureAggregateCollection(aggregateCollectionName(created.id), subscriptions, {
        displayName: created.name,
      });
    } catch (err) {
      deleteAggregate(created.id);
      throw err;
    }
  }
  if (created.kind === 'profile') {
    ensureProfileSubscriptionLinks(created.config);
    const version = recordAggregateVersionSafe(created, {
      source: 'manual',
      actor: getAdminUsername(),
    });
    if (version.warning) warnings.push(version.warning);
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

  const { errors, warnings, fieldErrors, value } = normalizeAggregateInput(body, existing);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, warnings, fieldErrors });
  }

  assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType, existing.id);

  const subscriptions = aggregateSubscriptionNames(value);
  if (value.kind === 'substore' && subscriptions.length) {
    await ensureAggregateCollection(aggregateCollectionName(existing.id), subscriptions, {
      displayName: value.name,
    });
  }

  const updated = updateAggregate(existing.id, value);
  if (updated.kind === 'profile') {
    ensureProfileSubscriptionLinks(updated.config);
    const version = recordAggregateVersionSafe(updated, {
      source: 'manual',
      actor: getAdminUsername(),
      previousConfig: existing.config,
    });
    if (version.warning) warnings.push(version.warning);
  }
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

/* ------------------------------------------------------------------ */
/* D1 整包配置                                                         */
/* ------------------------------------------------------------------ */

function requireProfileAggregate(id) {
  const aggregate = findAggregateById(id);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  if (aggregate.kind !== 'profile') throw new HttpError(400, '该聚合不是整包配置');
  return aggregate;
}

function profileAuditDetail(aggregate, stats = null, extra = {}) {
  const config = aggregate.config || {};
  return {
    slug: aggregate.slug,
    subscriptions: Array.isArray(config.subscriptions) ? config.subscriptions.length : 0,
    rules: Array.isArray(config.rules) ? config.rules.length : 0,
    groups: Array.isArray(config.groups) ? config.groups.length : 0,
    bytes: Number(stats?.bytes) || 0,
    ...extra,
  };
}

async function handleProfilePreview(req, res, { params }) {
  const aggregate = requireProfileAggregate(params[0]);
  ensureProfileSubscriptionLinks(aggregate.config);
  const result = buildProfileContent(aggregate, {
    baseUrl: publicBaseFor(req),
    maskTokens: true,
    createLinks: true,
  });
  sendJson(res, 200, {
    kind: 'profile',
    content: result.content,
    contentType: 'text/yaml; charset=utf-8',
    stats: result.stats,
    skipped: result.skipped,
    warnings: result.warnings,
    tokensMasked: true,
  });
}

function handleProfileDownload(req, res, { params }) {
  const aggregate = requireProfileAggregate(params[0]);
  ensureProfileSubscriptionLinks(aggregate.config);
  const result = buildProfileContent(aggregate, {
    baseUrl: publicBaseFor(req),
    maskTokens: false,
    createLinks: true,
  });
  const body = result.content;
  const filename = `${aggregate.slug}.yaml`;
  res.writeHead(200, {
    'Content-Type': 'text/yaml; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
  audit(req, 'aggregate.profile_download', {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    detail: profileAuditDetail(aggregate, result.stats),
  });
}

function handleProfileVersions(req, res, { params, query }) {
  const result = listAggregateVersions(params[0], {
    page: query.get('page'),
    pageSize: query.get('pageSize'),
  });
  sendJson(res, 200, result);
}

function handleProfileVersionDiff(req, res, { params, query }) {
  const result = diffAggregateVersions(
    params[0],
    query.get('from'),
    query.get('to')
  );
  sendJson(res, 200, result);
}

async function handleProfileRestore(req, res, { params }) {
  const body = await readJson(req);
  const before = requireProfileAggregate(params[0]);
  const restored = restoreAggregateVersion(before.id, params[1], {
    actor: getAdminUsername(),
    revision: body.revision,
    force: Boolean(body.force),
  });
  ensureProfileSubscriptionLinks(restored.aggregate.config);
  audit(req, 'aggregate.profile_restore', {
    targetType: 'aggregate',
    targetId: restored.aggregate.id,
    targetName: restored.aggregate.name,
    detail: profileAuditDetail(
      restored.aggregate,
      { bytes: restored.version?.contentBytes || 0 },
      {
        versionNo: restored.restoredFromVersionNo,
        newVersionNo: restored.version?.versionNo ?? null,
      }
    ),
  });
  sendJson(res, 200, {
    aggregate: serializeAggregate(restored.aggregate),
    version: restored.version,
    restoredFromVersionNo: restored.restoredFromVersionNo,
  });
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

async function handleExportBookSourceCheckRun(req, res, { params, query }) {
  const result = exportBookSourceCheckCsv({
    runId: params[0],
    status: query.get('status') || 'all',
    collectionId: Number(query.get('collectionId') || 0) || 0,
    q: query.get('q') || '',
  });
  // 审计只记录批次、行数与筛选指纹，不写 CSV 内容。
  audit(req, 'book_source.export', {
    targetType: 'book_source',
    targetName: '书源体检导出',
    detail: {
      runId: result.runId,
      rows: result.rowCount,
      filterHash: result.filterHash,
    },
  });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': Buffer.byteLength(result.csv),
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Export-Rows': String(result.rowCount),
  });
  res.end(result.csv);
}

/* ------------------------------------------------------------------ */
/* W2-D4 TVBox / 直播源体检                                            */
/* ------------------------------------------------------------------ */

function templateAuditHost(template) {
  if (!template) return '';
  try {
    const sample = String(template)
      .replace(/\{name\}/g, 'channel')
      .replace(/\{id\}/g, 'channel')
      .replace(/\{group\}/g, 'group')
      .replace(/\{date\}/g, '20260101');
    return new URL(sample).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function tvboxTemplateAudit(templates = {}) {
  return {
    epg: Boolean(templates.epgTemplate),
    logo: Boolean(templates.logoTemplate),
    epgHost: templateAuditHost(templates.epgTemplate),
    logoHost: templateAuditHost(templates.logoTemplate),
    epgLength: String(templates.epgTemplate || '').length,
    logoLength: String(templates.logoTemplate || '').length,
  };
}

async function handleTvboxCheckSummary(req, res) {
  sendJson(res, 200, { summary: getTvboxCheckSummary() });
}

async function handleListTvboxCheckRuns(req, res, { query }) {
  sendJson(res, 200, {
    items: listTvboxCheckRuns(Number(query.get('limit') || 50) || 50),
  });
}

async function handleStartTvboxCheckRun(req, res) {
  const body = await readJson(req);
  const run = await startTvboxCheckRun({
    scope: body.scope || body,
    sampleChannels: Boolean(body.sampleChannels),
  });
  audit(req, 'tvbox.check_run', {
    targetType: 'tvbox',
    targetName: 'TVBox 体检',
    detail: {
      runId: run.runId,
      total: run.total,
      resources: run.resources,
      sampleChannels: Boolean(body.sampleChannels),
    },
  });
  sendJson(res, 202, { run });
}

async function handleGetTvboxCheckDetail(req, res, { params }) {
  sendJson(res, 200, getTvboxCheckDetail(params[0]));
}

async function handleCancelTvboxCheckRun(req, res, { params }) {
  const result = cancelTvboxCheckRun(params[0]);
  audit(req, 'tvbox.check_cancel', {
    targetType: 'tvbox',
    targetName: 'TVBox 体检',
    detail: { runId: result.runId },
  });
  sendJson(res, 200, result);
}

async function handleUpdateTvboxTemplates(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, '资源不存在');
  if (resource.kind !== 'tvbox_json') {
    throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板');
  }
  const body = await readJson(req);
  const normalized = normalizeTvboxTemplates({
    epgTemplate: body.epgTemplate,
    logoTemplate: body.logoTemplate,
  });
  if (!normalized.ok) {
    throw new HttpError(400, normalized.error, { field: normalized.field });
  }
  const updated = updateResourceTvboxTemplates(resource.id, normalized.value);
  audit(req, 'tvbox.template_update', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: tvboxTemplateAudit(normalized.value),
  });
  sendJson(res, 200, { resource: serializeResource(updated) });
}

async function handlePreviewTvboxTemplates(req, res, { params }) {
  const resource = findResourceById(params[0]);
  if (!resource) throw new HttpError(404, '资源不存在');
  const body = await readJson(req);
  const result = await previewTvboxTemplates(resource, {
    epgTemplate: body.epgTemplate,
    logoTemplate: body.logoTemplate,
  });
  audit(req, 'tvbox.template_preview', {
    targetType: 'resource',
    targetId: resource.id,
    targetName: resource.name,
    detail: {
      source: result.source,
      channelCount: result.channelCount,
      previewCount: result.channels.length,
    },
  });
  sendJson(res, 200, result);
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

let lastAiUsagePruneAt = 0;

async function handleAiUsage(req, res, { query }) {
  // 13 个月保留：查询时懒清理，每小时最多一次，避免每次统计都扫表。
  if (Date.now() - lastAiUsagePruneAt > 60 * 60 * 1000) {
    lastAiUsagePruneAt = Date.now();
    try {
      pruneAiUsageCounters();
    } catch {
      /* 清理失败不影响用量查询 */
    }
  }
  sendJson(
    res,
    200,
    getAiUsageReport({
      scope: query?.get('scope') || 'aggregate',
      period: query?.get('period') || 'day',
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
/* D9 MCP 配置中心 API（1.32.0 资源层 / 聚合层 / Token）                */
/* ------------------------------------------------------------------ */

function parseMcpId(raw, label = 'MCP 服务器') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `${label} ID 无效`);
  return id;
}

function parseEndpointId(raw, label = '端点') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 0) throw new HttpError(400, `${label} ID 无效`);
  return id;
}

function mcpListPayload(req, items, extra = {}) {
  return {
    items,
    ...mcpPublicInfo(req),
    ...extra,
  };
}

function builtinCheckPayload(req) {
  const server = builtinMcpServerItem(mcpPublicInfo(req));
  return {
    server,
    result: {
      status: server.enabled ? 'on' : 'off',
      httpStatus: 200,
      toolCount: server.availableToolCount,
      error: '',
      errorCode: '',
      durationMs: 0,
      checkedAt: new Date().toISOString(),
    },
  };
}

async function handleListMcpServers(req, res) {
  const external = listMcpResources(mcpPublicInfo(req));
  const builtin = builtinMcpServerItem(mcpPublicInfo(req));
  sendJson(
    res,
    200,
    mcpListPayload(req, [builtin, ...external], {
      builtin,
      builtinCount: 1,
      serverCount: external.length + 1,
    })
  );
}

async function handleGetMcpServer(req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    sendJson(res, 200, { server: builtinMcpServerItem(mcpPublicInfo(req)) });
    return;
  }
  const id = parseMcpId(params[0]);
  const server = getMcpResource(id, mcpPublicInfo(req));
  if (!server) throw new HttpError(404, 'MCP 服务器不存在');
  sendJson(res, 200, { server });
}

async function handleCreateMcpServer(req, res) {
  const body = await readJson(req);
  const server = createMcpServer(body);
  const item = getMcpResource(server.id, mcpPublicInfo(req));
  audit(req, 'mcp.create', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: { transport: server.transport, host: server.host, directEnabled: server.directEnabled },
  });
  sendJson(res, 201, { server: item });
}

async function handleUpdateMcpServer(req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    const body = await readJson(req);
    const keys = Object.keys(body || {});
    if (!keys.length || keys.some((key) => key !== 'enabled')) {
      throw new HttpError(400, '内置 MCP 只允许修改 enabled', { code: 'builtin_locked' });
    }
    const enabled = Boolean(body.enabled);
    setMcpBuiltinEnabled(enabled);
    if (enabled) {
      broadcastToolsChanged('resource', 0);
    } else {
      closeMcpStreamsForEndpoint('resource', 0, 'server_disabled');
    }
    recordAuditLog({
      action: 'mcp.builtin_toggle',
      targetType: 'mcp',
      targetId: 0,
      targetName: 'subdeck',
      detail: { enabled },
    });
    sendJson(res, 200, { server: builtinMcpServerItem(mcpPublicInfo(req)) });
    return;
  }
  const id = parseMcpId(params[0]);
  const body = await readJson(req);
  const server = updateMcpServer(id, body);
  if (server.enabled && server.directEnabled) {
    broadcastToolsChanged('resource', id);
  } else {
    closeMcpStreamsForEndpoint('resource', id, 'endpoint_disabled');
  }
  audit(req, 'mcp.update', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: {
      transport: server.transport,
      host: server.host,
      enabled: server.enabled,
      directEnabled: server.directEnabled,
      envCount: server.envCount,
      headerCount: server.headerCount,
    },
  });
  sendJson(res, 200, { server: getMcpResource(id, mcpPublicInfo(req)) });
}

async function handleDeleteMcpServer(req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) throw new HttpError(400, '内置 MCP 不能删除', { code: 'builtin_locked' });
  const id = parseMcpId(params[0]);
  const existing = getMcpResource(id);
  if (!existing) throw new HttpError(404, 'MCP 服务器不存在');
  const result = deleteMcpServer(id);
  closeMcpStreamsForEndpoint('resource', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) closeMcpStreamsForToken(tokenId, 'token_revoked');
  audit(req, 'mcp.delete', {
    targetType: 'mcp',
    targetId: id,
    targetName: existing.name,
    detail: { transport: existing.transport, revokedTokens: (result.tokenIds || []).length },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCheckMcpServer(req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    const result = builtinCheckPayload(req);
    audit(req, 'mcp.check', {
      targetType: 'mcp',
      targetId: 0,
      targetName: 'subdeck',
      detail: { status: result.result.status, toolCount: result.result.toolCount },
    });
    sendJson(res, 200, result);
    return;
  }
  const id = parseMcpId(params[0]);
  const result = await checkMcpServer(id);
  result.server = getMcpResource(id, mcpPublicInfo(req));
  broadcastToolsChanged('resource', id);
  audit(req, 'mcp.check', {
    targetType: 'mcp',
    targetId: id,
    targetName: result.server?.name || '',
    detail: {
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  sendJson(res, 200, result);
}

async function handleGetMcpServerTools(req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    const config = getMcpToolConfigForClient();
    const server = builtinMcpServerItem(mcpPublicInfo(req));
    sendJson(res, 200, {
      ...config,
      server,
      toolCount: config.totalToolCount,
      enabledCount: config.tools.filter((tool) => tool.enabled).length,
      cachedAt: '',
      lastError: '',
    });
    return;
  }
  const id = parseMcpId(params[0]);
  const config = await getResourceToolsConfig(id);
  config.server = getMcpResource(id, mcpPublicInfo(req));
  sendJson(res, 200, config);
}

async function handleUpdateMcpServerTools(req, res, { params }) {
  const rawId = Number(params[0]);
  const body = await readJson(req);
  let result;
  if (rawId === 0) {
    result = updateMcpToolPrefs(body);
    result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
    result.config = getMcpToolConfigForClient();
    audit(req, 'mcp.tools_update', {
      targetType: 'mcp',
      targetId: 0,
      targetName: 'subdeck',
      detail: {
        changed: result.changed,
        categories: result.categories,
        tools: result.tools,
        affectedTokens: result.affectedTokens,
        version: result.version,
        listChangedSent: result.listChangedSent,
      },
    });
  } else {
    const id = parseMcpId(params[0]);
    await getResourceToolsConfig(id);
    result = saveResourceToolPrefs(id, body);
    result.listChangedSent = broadcastToolsChanged('resource', id) > 0;
    result.config = await getResourceToolsConfig(id);
    result.config.server = getMcpResource(id, mcpPublicInfo(req));
    audit(req, 'mcp.tools_update', {
      targetType: 'mcp',
      targetId: id,
      targetName: result.config.server?.name || '',
      detail: {
        changed: result.changed,
        tools: result.tools,
        listChangedSent: result.listChangedSent,
      },
    });
  }
  sendJson(res, 200, result);
}

async function handleListMcpServerTokens(req, res, { params }) {
  const id = parseEndpointId(params[0]);
  const items = listMcpTokens({ endpointType: 'resource', endpointId: id });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'resource',
    endpointId: id,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpServerToken(req, res, { params }) {
  const id = parseEndpointId(params[0]);
  if (id !== 0 && !getMcpResource(id)) throw new HttpError(404, 'MCP 服务器不存在');
  const body = await readJson(req);
  const result = createMcpToken(body, { endpointType: 'resource', endpointId: id });
  audit(req, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'resource',
      endpointId: id,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  sendJson(res, 201, result);
}

async function handleListMcpAggregations(req, res) {
  sendJson(
    res,
    200,
    mcpListPayload(req, listMcpAggregations(mcpPublicInfo(req)), {
      aggregationCount: listMcpAggregations().length,
    })
  );
}

async function handleGetMcpAggregation(req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  if (!aggregation) throw new HttpError(404, '聚合不存在');
  sendJson(res, 200, { aggregation });
}

async function handleCreateMcpAggregation(req, res) {
  const body = await readJson(req);
  const aggregation = createMcpAggregation(body);
  audit(req, 'mcp.aggregation_create', {
    targetType: 'mcp_aggregation',
    targetId: aggregation.id,
    targetName: aggregation.name,
    detail: { slug: aggregation.slug },
  });
  sendJson(res, 201, { aggregation: getMcpAggregation(aggregation.id, mcpPublicInfo(req)) });
}

async function handleUpdateMcpAggregation(req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const before = getMcpAggregation(id);
  if (!before) throw new HttpError(404, '聚合不存在');
  const aggregation = updateMcpAggregation(id, body);
  if (aggregation.enabled) {
    broadcastToolsChanged('aggregation', id);
  } else {
    closeMcpStreamsForEndpoint('aggregation', id, 'endpoint_disabled');
  }
  audit(req, 'mcp.aggregation_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: aggregation.name,
    detail: {
      slug: aggregation.slug,
      slugChanged: before.slug !== aggregation.slug,
      enabled: aggregation.enabled,
    },
  });
  sendJson(res, 200, { aggregation: getMcpAggregation(id, mcpPublicInfo(req)) });
}

async function handleDeleteMcpAggregation(req, res, { params, query }) {
  const id = parseMcpId(params[0], '聚合');
  const existing = getMcpAggregation(id);
  if (!existing) throw new HttpError(404, '聚合不存在');
  const result = deleteMcpAggregation(id, { confirm: queryFlag(query, 'confirm') || queryFlag(query, 'confirmDelete') });
  closeMcpStreamsForEndpoint('aggregation', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) closeMcpStreamsForToken(tokenId, 'token_revoked');
  audit(req, 'mcp.aggregation_delete', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: existing.name,
    detail: {
      members: (result.memberIds || []).length,
      revokedTokens: (result.tokenIds || []).length,
    },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCreateAggregationServer(req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const member = createAggregationServer(aggregationId, body);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_create', {
    targetType: 'mcp_aggregation_member',
    targetId: member.id,
    targetName: member.name,
    detail: {
      aggregationId,
      slug: member.slug,
      transport: member.transport,
      host: member.host,
    },
  });
  sendJson(res, 201, { server: member });
}

async function handleUpdateAggregationServer(req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const body = await readJson(req);
  const member = updateAggregationServer(aggregationId, serverId, body);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_update', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: member.name,
    detail: {
      aggregationId,
      slug: member.slug,
      transport: member.transport,
      enabled: member.enabled,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  sendJson(res, 200, { server: member });
}

async function handleDeleteAggregationServer(req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const result = deleteAggregationServer(aggregationId, serverId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_delete', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: result.server.name,
    detail: { aggregationId, slug: result.server.slug },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCheckAggregationServer(req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const result = await checkAggregationServer(aggregationId, serverId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_check', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: result.member?.name || '',
    detail: {
      aggregationId,
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  sendJson(res, 200, result);
}

async function handleCheckMcpAggregation(req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const result = await checkAllAggregationServers(aggregationId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.aggregation_check', {
    targetType: 'mcp_aggregation',
    targetId: aggregationId,
    targetName: result.aggregation?.name || '',
    detail: { checked: result.results.length },
  });
  sendJson(res, 200, {
    ...result,
    aggregation: getMcpAggregation(aggregationId, mcpPublicInfo(req)),
  });
}

async function handleGetMcpAggregationTools(req, res, { params, query }) {
  const id = parseMcpId(params[0], '聚合');
  const config = await getAggregationToolsConfig(id, { refresh: queryFlag(query, 'refresh') });
  config.aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  sendJson(res, 200, config);
}

async function handleUpdateMcpAggregationTools(req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const result = saveAggregationToolPrefs(id, body);
  result.listChangedSent = broadcastToolsChanged('aggregation', id) > 0;
  result.config = await getAggregationToolsConfig(id);
  result.config.aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.config.aggregation?.name || '',
    detail: { changed: result.changed, listChangedSent: result.listChangedSent },
  });
  sendJson(res, 200, result);
}

async function handleListMcpAggregationTokens(req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const items = listMcpTokens({ endpointType: 'aggregation', endpointId: id });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'aggregation',
    endpointId: id,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpAggregationToken(req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  if (!getMcpAggregation(id)) throw new HttpError(404, '聚合不存在');
  const body = await readJson(req);
  const result = createMcpToken(body, { endpointType: 'aggregation', endpointId: id });
  audit(req, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'aggregation',
      endpointId: id,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  sendJson(res, 201, result);
}

function auditExportTarget(query) {
  if (!query) return {};
  return {
    target: query.get('target') || '',
    id: query.get('id') || '',
  };
}

async function handleExportMcpConfig(req, res, { query }) {
  let target = String(query?.get('target') || '');
  let rawId = query?.get('id');
  if (!target && queryFlag(query, 'builtinOnly')) {
    target = 'resource';
    rawId = '0';
  }
  let id;
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    id = Number(rawId);
    if (!Number.isInteger(id) || id < 0) throw new HttpError(400, 'id 无效');
  }
  const result = exportMcpConfig({
    target,
    id,
    format: query?.get('format') || 'claude',
    plaintext: queryFlag(query, 'plaintext'),
    confirm: queryFlag(query, 'confirm'),
    publicInfo: mcpPublicInfo(req),
  });
  // 明文导出不落缓存、不进日志；sendJson 默认已是 no-store。
  audit(req, 'mcp.export', {
    targetType: 'mcp',
    targetId: result.id,
    targetName: result.target,
    detail: {
      ...auditExportTarget(query),
      format: result.format,
      plaintext: result.plaintext,
      servers: result.serverCount,
      baseUrlSource: result.urlSource,
    },
  });
  sendJson(res, 200, result, result.plaintext ? { Pragma: 'no-cache', Expires: '0' } : {});
}

/* ------------------ 1.31.0 内置 MCP 兼容别名 ------------------ */

async function handleGetMcpTools(req, res) {
  const config = getMcpToolConfigForClient();
  sendJson(res, 200, {
    ...config,
    ...mcpPublicInfo(req),
    server: builtinMcpServerItem(mcpPublicInfo(req)),
  });
}

async function handleUpdateMcpTools(req, res) {
  const body = await readJson(req);
  const result = updateMcpToolPrefs(body);
  result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: {
      changed: result.changed,
      categories: result.categories,
      tools: result.tools,
      affectedTokens: result.affectedTokens,
      version: result.version,
      listChangedSent: result.listChangedSent,
    },
  });
  sendJson(res, 200, result);
}

async function handleResetMcpTools(req, res) {
  const result = resetMcpToolPrefs();
  result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: { reset: true, version: result.version, listChangedSent: result.listChangedSent },
  });
  sendJson(res, 200, { ...result, config: getMcpToolConfigForClient() });
}

async function handleListMcpProfiles(req, res) {
  sendJson(res, 200, { profiles: listMcpProfiles() });
}

async function handleListMcpTokens(req, res) {
  const items = listMcpTokens({ endpointType: 'resource', endpointId: 0 });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'resource',
    endpointId: 0,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpToken(req, res) {
  const body = await readJson(req);
  const result = createMcpToken(body, { endpointType: 'resource', endpointId: 0 });
  audit(req, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'resource',
      endpointId: 0,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  // 明文只在本次响应出现一次，不写入审计/日志。
  sendJson(res, 201, result);
}

async function handleRotateMcpToken(req, res, { params }) {
  const id = Number(params[0]);
  const result = rotateMcpToken(id);
  closeMcpStreamsForToken(id, 'token_rotated');
  audit(req, 'mcp.token_rotate', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      oldPrefix: result.previousPrefix,
      prefix: result.item.tokenPrefix,
      endpointType: result.item.endpointType,
      endpointId: result.item.endpointId,
    },
  });
  sendJson(res, 200, result);
}

async function handleRevokeMcpToken(req, res, { params }) {
  const item = revokeMcpToken(Number(params[0]));
  closeMcpStreamsForToken(item.id, 'token_revoked');
  audit(req, 'mcp.token_revoke', {
    targetType: 'mcp_token',
    targetId: item.id,
    targetName: item.name,
    detail: {
      prefix: item.tokenPrefix,
      status: item.status,
      endpointType: item.endpointType,
      endpointId: item.endpointId,
    },
  });
  sendJson(res, 200, { item });
}

function toolPreviewPayload(profile) {
  const tools = getEffectiveTools({ profile });
  return {
    profile,
    scope: 'read',
    count: tools.length,
    toolCount: tools.length,
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      label: tool.title,
      category: tool.category,
      permission: 'read',
      risk: tool.risk,
    })),
    notice: '实际可见工具 = 全局分类开 AND 全局工具开 AND Profile 允许 AND Scope 允许 AND 依赖可用。',
  };
}

async function handleMcpPreview(req, res, { query }) {
  const profile = String(query?.get('profile') || 'readonly');
  const profiles = new Set(listMcpProfiles().map((item) => item.key));
  if (!profiles.has(profile)) throw new HttpError(400, '未知 Profile');
  sendJson(res, 200, toolPreviewPayload(profile));
}

async function handleMcpTokenTools(req, res, { params }) {
  const id = Number(params[0]);
  const token = listMcpTokens().find((item) => item.id === id);
  if (!token) throw new HttpError(404, 'Token 不存在');
  sendJson(res, 200, {
    ...toolPreviewPayload(token.profile),
    token: {
      id: token.id,
      name: token.name,
      tokenPrefix: token.tokenPrefix,
      prefix: token.tokenPrefix,
      endpointType: token.endpointType,
      endpointId: token.endpointId,
    },
  });
}

async function handleMcpPublicUrl(req, res) {
  sendJson(res, 200, mcpPublicInfo(req));
}

/* ------------------------------------------------------------------ */
/* D11 家庭服务与只读状态页 API                                        */
/* ------------------------------------------------------------------ */

function parseFamilyId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, '家庭服务 ID 无效');
  return id;
}

async function handleListFamilyServices(req, res) {
  sendJson(res, 200, {
    items: listFamilyServices(),
    probeEnabled: isFamilyProbeEnabled(),
    statusPage: getFamilyStatusPageConfig(),
  });
}

async function handleFamilyStatus(req, res) {
  const data = familyStatusPageData();
  const counts = { online: 0, auth: 0, error: 0, offline: 0, unknown: 0, disabled: 0 };
  for (const service of listFamilyServices()) {
    if (!service.enabled) counts.disabled += 1;
    else if (counts[service.lastStatus] !== undefined) counts[service.lastStatus] += 1;
  }
  sendJson(res, 200, {
    probeEnabled: isFamilyProbeEnabled(),
    statusPage: getFamilyStatusPageConfig(),
    overall: data.overall,
    updatedAt: data.updatedAt,
    counts,
    total: data.services.length + counts.disabled,
  });
}

async function handleCreateFamilyService(req, res) {
  const body = await readJson(req);
  const service = await createFamilyService(body);
  audit(req, 'family.service.create', {
    targetType: 'family_service',
    targetId: service.id,
    targetName: service.name,
    detail: {
      host: service.host,
      group: service.group,
      allowPrivate: service.allowPrivate,
      intervalSeconds: service.intervalSeconds,
      enabled: service.enabled,
    },
  });
  sendJson(res, 201, { service });
}

async function handleUpdateFamilyService(req, res, { params }) {
  const id = parseFamilyId(params[0]);
  const body = await readJson(req);
  const service = await updateFamilyService(id, body);
  audit(req, 'family.service.update', {
    targetType: 'family_service',
    targetId: service.id,
    targetName: service.name,
    detail: {
      host: service.host,
      group: service.group,
      allowPrivate: service.allowPrivate,
      intervalSeconds: service.intervalSeconds,
      enabled: service.enabled,
    },
  });
  sendJson(res, 200, { service });
}

async function handleDeleteFamilyService(req, res, { params }) {
  const id = parseFamilyId(params[0]);
  const existing = getFamilyService(id);
  if (!existing) throw new HttpError(404, '家庭服务不存在');
  deleteFamilyService(id);
  audit(req, 'family.service.delete', {
    targetType: 'family_service',
    targetId: id,
    targetName: existing.name,
    detail: { host: existing.host, group: existing.group },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCheckFamilyService(req, res, { params }) {
  const id = parseFamilyId(params[0]);
  const result = await checkFamilyService(id);
  audit(req, 'family.service.check', {
    targetType: 'family_service',
    targetId: id,
    targetName: result.name,
    detail: {
      status: result.status,
      httpStatus: result.httpStatus,
      elapsedMs: result.elapsedMs,
    },
  });
  sendJson(res, 200, { result, service: getFamilyService(id) });
}

async function handleCheckAllFamilyServices(req, res) {
  const result = await checkAllFamilyServices({ manual: true });
  audit(req, 'family.check_all', {
    targetType: 'family_service',
    detail: {
      checked: result.checked,
      online: result.online,
      auth: result.auth,
      error: result.error,
      offline: result.offline,
    },
  });
  sendJson(res, 200, result);
}

async function handleFamilyChecks(req, res, { params, query }) {
  const id = parseFamilyId(params[0]);
  sendJson(res, 200, {
    items: listFamilyChecks(id, { limit: query?.get('limit') }),
  });
}

async function handleUpdateFamilyProbe(req, res) {
  const body = await readJson(req);
  if (body?.enabled === undefined) {
    throw new HttpError(400, '缺少 enabled 字段', { field: 'enabled' });
  }
  const probeEnabled = setFamilyProbeEnabled(Boolean(body.enabled));
  audit(req, 'family.probe.update', {
    targetType: 'family_service',
    detail: { enabled: probeEnabled },
  });
  sendJson(res, 200, { probeEnabled });
}

async function handleUpdateFamilyStatusPage(req, res) {
  const body = await readJson(req);
  const { config, token } = updateFamilyStatusPage(body);
  audit(req, 'family.status_page.update', {
    targetType: 'family_status',
    targetName: config.slug,
    detail: {
      enabled: config.enabled,
      hasToken: config.hasToken,
      rotated: Boolean(token),
    },
  });
  // token 只在启用/轮换的这次响应里出现一次；前端必须直接写剪贴板。
  sendJson(res, 200, {
    statusPage: config,
    ...(token ? { token } : {}),
  });
}

async function handleFamilyStatusPageLink(req, res) {
  const link = getFamilyStatusPageLink();
  const base = publicBaseFor(req).replace(/\/+$/, '');
  audit(req, 'family.status_page.link', {
    targetType: 'family_status',
    targetName: link.path.replace(/^\/status\//, ''),
    detail: { hasToken: true },
  });
  sendJson(res, 200, { url: `${base}${link.queryPath}` }, { Pragma: 'no-cache', Expires: '0' });
}

async function handleFamilyStatusPageClear(req, res) {
  const result = clearFamilyStatusPageToken();
  if (result.cleared) {
    audit(req, 'family.status_page.clear', {
      targetType: 'family_status',
      targetName: result.previousSlug,
      detail: {
        slug: result.previousSlug,
        enabled: result.previousEnabled,
        hadToken: true,
      },
    });
  }
  // 响应只返回状态摘要与脱敏配置，绝不包含 token 明/密文或掩码。
  sendJson(res, 200, {
    ok: true,
    cleared: result.cleared,
    statusPage: result.config,
  });
}

/* ------------------------------------------------------------------ */
/* D7 设备接入向导与客户端状态 API                                     */
/* ------------------------------------------------------------------ */

function parseGuideTarget(query) {
  const type = String(query?.get('type') || '');
  const id = Number(query?.get('id'));
  if (type !== 'resource' && type !== 'aggregate') {
    throw new HttpError(400, 'type 只支持 resource 或 aggregate', { field: 'type' });
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'id 无效', { field: 'id' });
  }
  return { type, id };
}

async function handleClientGuide(req, res, { query }) {
  const { type, id } = parseGuideTarget(query);
  sendJson(res, 200, {
    guide: buildClientGuide({ type, id, baseUrl: publicBaseFor(req) }),
  });
}

async function handleCopyClientGuide(req, res) {
  const body = await readJson(req);
  const type = String(body?.type || '');
  const id = Number(body?.id);
  if (type !== 'resource' && type !== 'aggregate') {
    throw new HttpError(400, 'type 只支持 resource 或 aggregate', { field: 'type' });
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'id 无效', { field: 'id' });
  }
  const result = copyClientGuideValue({
    type,
    id,
    kind: body?.kind || 'link',
    baseUrl: publicBaseFor(req),
  });
  // 审计只记录对象与复制类别，绝不记录完整链接或 token。
  audit(req, 'client.guide_copy', {
    targetType: type,
    targetId: id,
    detail: { kind: result.kind },
  });
  sendJson(res, 200, result, { Pragma: 'no-cache', Expires: '0' });
}

async function handleClientStatus(req, res, { query }) {
  sendJson(res, 200, getClientStatus({ days: query?.get('days') || 7 }));
}

async function handleClientLabels(req, res) {
  sendJson(res, 200, { labels: getClientLabels() });
}

async function handleUpdateClientLabels(req, res) {
  const body = await readJson(req);
  const labels = saveClientLabels(body);
  audit(req, 'client.labels.update', {
    targetType: 'client',
    detail: {
      families: labels.filter((item) => item.customized).map((item) => item.family),
      count: labels.filter((item) => item.customized).length,
    },
  });
  sendJson(res, 200, { labels });
}

/* ------------------------------------------------------------------ */
/* D12 规则格式预览 API                                                */
/* ------------------------------------------------------------------ */

async function handlePreviewRuleFormat(req, res, { query }) {
  const format = normalizeRuleFormat(query?.get('format'));
  if (!format) {
    throw new HttpError(400, '不支持的规则输出格式', {
      formats: RULE_FORMAT_IDS,
    });
  }
  const resourceId = String(query?.get('resourceId') || '').trim();
  const aggregateId = String(query?.get('aggregateId') || '').trim();
  if (Boolean(resourceId) === Boolean(aggregateId)) {
    throw new HttpError(400, 'resourceId 与 aggregateId 必须且只能提供一个');
  }
  const strategy = normalizeStrategy(query?.get('strategy'));
  const newFormat = format === RULE_FORMAT_SING_BOX || format === RULE_FORMAT_ADGUARD;

  if (resourceId) {
    const resource = findResourceById(resourceId);
    if (!resource) throw new HttpError(404, '资源不存在');
    if (
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      throw new HttpError(400, '该资源不是代理规则');
    }
    const lastModified = resource.updatedAt;
    if (!newFormat) {
      const rendered = renderPublicContent({
        ...resource,
        format: format === RULE_FORMAT_MIHOMO_YAML ? 'yaml' : 'text',
      });
      const parsed = parseRuleSource(resource.content, { behavior: resource.behavior });
      sendJson(res, 200, {
        format,
        contentType: rendered.contentType,
        content: rendered.body,
        stats: {
          format,
          converted: parsed.rules.length,
          skipped: parsed.skipped.length,
          total: parsed.rules.length + parsed.skipped.length,
        },
        skipped: parsed.skipped,
        lastModified,
      });
      return;
    }
    const result = convertRuleSources(
      [{ content: resource.content, behavior: resource.behavior }],
      { format, strategy }
    );
    sendJson(res, 200, {
      format,
      contentType: result.contentType,
      content: result.body,
      stats: result.stats,
      skipped: result.skipped,
      lastModified,
    });
    return;
  }

  const aggregate = findAggregateById(aggregateId);
  if (!aggregate) throw new HttpError(404, '聚合不存在');
  if (
    aggregate.kind !== 'rules' ||
    normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
  ) {
    throw new HttpError(400, '该聚合不是代理规则聚合');
  }
  const collected = collectRuleFormatSourcesForAggregate(aggregate);
  if (!newFormat) {
    let content = '';
    let contentType =
      format === RULE_FORMAT_MIHOMO_YAML
        ? RULE_FORMAT_INFO[RULE_FORMAT_MIHOMO_YAML].contentType
        : RULE_FORMAT_INFO[RULE_FORMAT_MIHOMO_TEXT].contentType;
    let skipped = [];
    if (collected.sources.length) {
      try {
        const rendered = buildRulesAggregateContent({
          ...aggregate,
          config: {
            ...aggregate.config,
            format: format === RULE_FORMAT_MIHOMO_YAML ? 'yaml' : 'text',
          },
        });
        content = rendered.content;
        contentType = rendered.contentType;
        skipped = rendered.skipped || [];
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 502) throw err;
      }
    }
    const parsedRules = collected.sources.reduce((total, source) => {
      const parsed = parseRuleSource(source.content, { behavior: source.behavior });
      return total + parsed.rules.length + parsed.skipped.length;
    }, 0);
    sendJson(res, 200, {
      format,
      contentType,
      content,
      stats: { format, converted: parsedRules, skipped: skipped.length, total: parsedRules },
      skipped,
      lastModified: collected.lastModified,
    });
    return;
  }
  const result = convertRuleSources(collected.sources, { format, strategy });
  sendJson(res, 200, {
    format,
    contentType: result.contentType,
    content: result.body,
    stats: result.stats,
    skipped: result.skipped,
    lastModified: collected.lastModified,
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
  { method: 'GET', path: '/api/resources/validation', auth: true, handler: handleValidateResources },
  { method: 'POST', path: '/api/resources', auth: true, handler: handleCreateResource },
  { method: 'POST', path: '/api/resources/import', auth: true, handler: handleImportResource },
  { method: 'GET', path: '/api/rule-formats/preview', auth: true, handler: handlePreviewRuleFormat },
  { method: 'GET', path: '/api/mcp/servers', auth: true, handler: handleListMcpServers },
  { method: 'POST', path: '/api/mcp/servers', auth: true, handler: handleCreateMcpServer },
  { method: 'GET', path: '/api/mcp/export', auth: true, handler: handleExportMcpConfig },
  { method: 'GET', path: '/api/mcp/public-url', auth: true, handler: handleMcpPublicUrl },
  {
    method: 'GET',
    path: /^\/api\/mcp\/servers\/(\d+)\/tools$/,
    auth: true,
    handler: handleGetMcpServerTools,
  },
  {
    method: 'PUT',
    path: /^\/api\/mcp\/servers\/(\d+)\/tools$/,
    auth: true,
    handler: handleUpdateMcpServerTools,
  },
  {
    method: 'GET',
    path: /^\/api\/mcp\/servers\/(\d+)\/tokens$/,
    auth: true,
    handler: handleListMcpServerTokens,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/servers\/(\d+)\/tokens$/,
    auth: true,
    handler: handleCreateMcpServerToken,
  },
  { method: 'GET', path: /^\/api\/mcp\/servers\/(\d+)$/, auth: true, handler: handleGetMcpServer },
  { method: 'PUT', path: /^\/api\/mcp\/servers\/(\d+)$/, auth: true, handler: handleUpdateMcpServer },
  { method: 'DELETE', path: /^\/api\/mcp\/servers\/(\d+)$/, auth: true, handler: handleDeleteMcpServer },
  {
    method: 'POST',
    path: /^\/api\/mcp\/servers\/(\d+)\/check$/,
    auth: true,
    handler: handleCheckMcpServer,
  },
  { method: 'GET', path: '/api/mcp/aggregations', auth: true, handler: handleListMcpAggregations },
  { method: 'POST', path: '/api/mcp/aggregations', auth: true, handler: handleCreateMcpAggregation },
  {
    method: 'GET',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/tools$/,
    auth: true,
    handler: handleGetMcpAggregationTools,
  },
  {
    method: 'PUT',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/tools$/,
    auth: true,
    handler: handleUpdateMcpAggregationTools,
  },
  {
    method: 'GET',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/tokens$/,
    auth: true,
    handler: handleListMcpAggregationTokens,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/tokens$/,
    auth: true,
    handler: handleCreateMcpAggregationToken,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/check$/,
    auth: true,
    handler: handleCheckMcpAggregation,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/servers$/,
    auth: true,
    handler: handleCreateAggregationServer,
  },
  {
    method: 'PUT',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)$/,
    auth: true,
    handler: handleUpdateAggregationServer,
  },
  {
    method: 'DELETE',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)$/,
    auth: true,
    handler: handleDeleteAggregationServer,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)\/check$/,
    auth: true,
    handler: handleCheckAggregationServer,
  },
  {
    method: 'GET',
    path: /^\/api\/mcp\/aggregations\/(\d+)$/,
    auth: true,
    handler: handleGetMcpAggregation,
  },
  {
    method: 'PUT',
    path: /^\/api\/mcp\/aggregations\/(\d+)$/,
    auth: true,
    handler: handleUpdateMcpAggregation,
  },
  {
    method: 'DELETE',
    path: /^\/api\/mcp\/aggregations\/(\d+)$/,
    auth: true,
    handler: handleDeleteMcpAggregation,
  },
  { method: 'GET', path: '/api/mcp/tools', auth: true, handler: handleGetMcpTools },
  { method: 'PUT', path: '/api/mcp/tools', auth: true, handler: handleUpdateMcpTools },
  { method: 'POST', path: '/api/mcp/tools/reset', auth: true, handler: handleResetMcpTools },
  { method: 'GET', path: '/api/mcp/profiles', auth: true, handler: handleListMcpProfiles },
  { method: 'GET', path: '/api/mcp/tokens', auth: true, handler: handleListMcpTokens },
  { method: 'POST', path: '/api/mcp/tokens', auth: true, handler: handleCreateMcpToken },
  { method: 'GET', path: '/api/mcp/tokens/preview', auth: true, handler: handleMcpPreview },
  {
    method: 'GET',
    path: /^\/api\/mcp\/tokens\/(\d+)\/tools$/,
    auth: true,
    handler: handleMcpTokenTools,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/tokens\/(\d+)\/rotate$/,
    auth: true,
    handler: handleRotateMcpToken,
  },
  {
    method: 'POST',
    path: /^\/api\/mcp\/tokens\/(\d+)\/revoke$/,
    auth: true,
    handler: handleRevokeMcpToken,
  },
  {
    method: 'DELETE',
    path: /^\/api\/mcp\/tokens\/(\d+)$/,
    auth: true,
    handler: handleRevokeMcpToken,
  },
  { method: 'GET', path: '/api/mcp/preview', auth: true, handler: handleMcpPreview },
  { method: 'GET', path: '/api/family/services', auth: true, handler: handleListFamilyServices },
  { method: 'POST', path: '/api/family/services', auth: true, handler: handleCreateFamilyService },
  { method: 'GET', path: '/api/family/status', auth: true, handler: handleFamilyStatus },
  { method: 'POST', path: '/api/family/check-all', auth: true, handler: handleCheckAllFamilyServices },
  { method: 'PUT', path: '/api/family/status-page', auth: true, handler: handleUpdateFamilyStatusPage },
  {
    method: 'POST',
    path: '/api/family/status-page/link',
    auth: true,
    handler: handleFamilyStatusPageLink,
  },
  {
    method: 'POST',
    path: '/api/family/status-page/clear',
    auth: true,
    handler: handleFamilyStatusPageClear,
  },
  { method: 'PUT', path: '/api/family/probe', auth: true, handler: handleUpdateFamilyProbe },
  {
    method: 'GET',
    path: /^\/api\/family\/services\/(\d+)\/checks$/,
    auth: true,
    handler: handleFamilyChecks,
  },
  {
    method: 'POST',
    path: /^\/api\/family\/services\/(\d+)\/check$/,
    auth: true,
    handler: handleCheckFamilyService,
  },
  {
    method: 'PUT',
    path: /^\/api\/family\/services\/(\d+)$/,
    auth: true,
    handler: handleUpdateFamilyService,
  },
  {
    method: 'DELETE',
    path: /^\/api\/family\/services\/(\d+)$/,
    auth: true,
    handler: handleDeleteFamilyService,
  },
  { method: 'GET', path: '/api/clients/status', auth: true, handler: handleClientStatus },
  { method: 'GET', path: '/api/clients/labels', auth: true, handler: handleClientLabels },
  { method: 'PUT', path: '/api/clients/labels', auth: true, handler: handleUpdateClientLabels },
  { method: 'GET', path: '/api/clients/guide', auth: true, handler: handleClientGuide },
  { method: 'POST', path: '/api/clients/guide/copy', auth: true, handler: handleCopyClientGuide },
  { method: 'GET', path: /^\/api\/resources\/([^/]+)\/versions\/diff$/, auth: true, handler: handleDiffResourceVersions },
  { method: 'GET', path: /^\/api\/resources\/([^/]+)\/versions$/, auth: true, handler: handleListResourceVersions },
  { method: 'POST', path: /^\/api\/resources\/([^/]+)\/versions\/([^/]+)\/restore$/, auth: true, handler: handleRestoreResourceVersion },
  { method: 'POST', path: /^\/api\/resources\/(\d+)\/sync$/, auth: true, handler: handleSyncResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)\/ai-key$/, auth: true, handler: handleRevealResourceAiKey },
  {
    method: 'GET',
    path: /^\/api\/resources\/(\d+)\/ai-budget$/,
    auth: true,
    handler: handleGetResourceAiBudget,
  },
  {
    method: 'PUT',
    path: /^\/api\/resources\/(\d+)\/ai-budget$/,
    auth: true,
    handler: updateResourceAiBudgetHandler,
  },
  {
    method: 'GET',
    path: /^\/api\/resources\/(\d+)\/ai-upstream-keys$/,
    auth: true,
    handler: handleListResourceUpstreamKeys,
  },
  {
    method: 'POST',
    path: /^\/api\/resources\/(\d+)\/ai-upstream-keys$/,
    auth: true,
    handler: handleCreateResourceUpstreamKey,
  },
  {
    method: 'PUT',
    path: /^\/api\/resources\/(\d+)\/ai-upstream-keys\/(\d+)$/,
    auth: true,
    handler: handleUpdateResourceUpstreamKey,
  },
  {
    method: 'DELETE',
    path: /^\/api\/resources\/(\d+)\/ai-upstream-keys\/(\d+)$/,
    auth: true,
    handler: handleDeleteResourceUpstreamKey,
  },
  { method: 'GET', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleGetResource },
  { method: 'PUT', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleUpdateResource },
  { method: 'DELETE', path: /^\/api\/resources\/(\d+)$/, auth: true, handler: handleDeleteResource },
  { method: 'POST', path: /^\/api\/resources\/(\d+)\/duplicate$/, auth: true, handler: handleDuplicateResource },
  { method: 'GET', path: /^\/api\/resources\/(\d+)\/availability$/, auth: true, handler: handleResourceAvailability },
  { method: 'POST', path: '/api/tvbox/preview', auth: true, handler: handlePreviewTvbox },
  { method: 'POST', path: '/api/ai/models/test', auth: true, handler: handleTestAiModel },
  { method: 'GET', path: '/api/ai/usage', auth: true, handler: handleAiUsage },
  { method: 'GET', path: '/api/aggregates', auth: true, handler: handleListAggregates },
  { method: 'POST', path: '/api/aggregates', auth: true, handler: handleCreateAggregate },
  { method: 'POST', path: '/api/aggregates/preview', auth: true, handler: handlePreviewAggregate },
  { method: 'GET', path: /^\/api\/aggregates\/(\d+)$/, auth: true, handler: handleGetAggregate },
  {
    method: 'GET',
    path: /^\/api\/aggregates\/(\d+)\/profile\/preview$/,
    auth: true,
    handler: handleProfilePreview,
  },
  {
    method: 'GET',
    path: /^\/api\/aggregates\/(\d+)\/profile\/download$/,
    auth: true,
    handler: handleProfileDownload,
  },
  {
    method: 'GET',
    path: /^\/api\/aggregates\/(\d+)\/profile\/versions$/,
    auth: true,
    handler: handleProfileVersions,
  },
  {
    method: 'GET',
    path: /^\/api\/aggregates\/(\d+)\/profile\/versions\/diff$/,
    auth: true,
    handler: handleProfileVersionDiff,
  },
  {
    method: 'POST',
    path: /^\/api\/aggregates\/(\d+)\/profile\/versions\/(\d+)\/restore$/,
    auth: true,
    handler: handleProfileRestore,
  },
  {
    method: 'GET',
    path: /^\/api\/aggregates\/(\d+)\/ai-budget$/,
    auth: true,
    handler: handleGetAggregateAiBudget,
  },
  {
    method: 'PUT',
    path: /^\/api\/aggregates\/(\d+)\/ai-budget$/,
    auth: true,
    handler: handleUpdateAggregateAiBudget,
  },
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
    path: /^\/api\/book-source-checks\/runs\/([^/]+)\/export$/,
    auth: true,
    handler: handleExportBookSourceCheckRun,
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
    path: '/api/tvbox-checks/summary',
    auth: true,
    handler: handleTvboxCheckSummary,
  },
  {
    method: 'GET',
    path: '/api/tvbox-checks/runs',
    auth: true,
    handler: handleListTvboxCheckRuns,
  },
  {
    method: 'POST',
    path: '/api/tvbox-checks/runs',
    auth: true,
    handler: handleStartTvboxCheckRun,
  },
  {
    method: 'POST',
    path: /^\/api\/tvbox-checks\/runs\/([^/]+)\/cancel$/,
    auth: true,
    handler: handleCancelTvboxCheckRun,
  },
  {
    method: 'GET',
    path: /^\/api\/tvbox-checks\/runs\/([^/]+)$/,
    auth: true,
    handler: handleGetTvboxCheckDetail,
  },
  {
    method: 'PUT',
    path: /^\/api\/resources\/(\d+)\/tvbox-templates$/,
    auth: true,
    handler: handleUpdateTvboxTemplates,
  },
  {
    method: 'POST',
    path: /^\/api\/resources\/(\d+)\/tvbox-templates\/preview$/,
    auth: true,
    handler: handlePreviewTvboxTemplates,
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
    path: '/api/settings/ai-holidays/refresh',
    auth: true,
    handler: handleRefreshAiHolidays,
  },
  {
    method: 'PUT',
    path: '/api/settings/ai-holidays/source',
    auth: true,
    handler: handleUpdateAiHolidaySource,
  },
  {
    method: 'DELETE',
    path: '/api/settings/ai-holidays/cache',
    auth: true,
    handler: handleClearAiHolidayCache,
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
  if (ifNoneMatchMatches(inm, etag)) {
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

async function handlePublicProfile(req, res, slug, query) {
  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'subscription',
    targetType: 'aggregate',
    slug,
    variant: 'profile',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'profile');
  // 整包天然含订阅 token：没有访问密钥、停用或密钥错误一律 404，不提供匿名模式。
  if (!aggregate || !aggregate.enabled || !aggregate.accessToken) {
    sendText(res, 404, 'Not Found');
    return;
  }
  const provided =
    query.get('token') || req.headers['x-access-token'] || req.headers['x-token'] || '';
  if (!safeEqual(aggregate.accessToken, String(provided))) {
    sendText(res, 404, 'Not Found');
    return;
  }
  setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: 'profile',
  });
  try {
    ensureProfileSubscriptionLinks(aggregate.config);
    const result = buildProfileContent(aggregate, {
      baseUrl: publicBaseFor(req),
      maskTokens: false,
      createLinks: true,
    });
    sendPublicContent(req, res, result.content, 'text/yaml; charset=utf-8');
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      sendText(res, 409, 'No Usable Members');
      return;
    }
    throw err;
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

/**
 * D12：聚合的可用规则来源。behavior 不一致、停用、类型不匹配的资源
 * 与旧 .list 聚合口径一致，直接排除（不计入规则级跳过）。
 */
function collectRuleFormatSourcesForAggregate(aggregate) {
  const behavior = BEHAVIORS.includes(aggregate.config?.behavior)
    ? aggregate.config.behavior
    : 'classical';
  const sources = [];
  let lastModified = Date.parse(aggregate.updatedAt || '') || 0;
  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY ||
      !resource.enabled ||
      resource.behavior !== behavior
    ) {
      continue;
    }
    sources.push({
      content: resource.content,
      behavior,
      label: resource.name,
    });
    lastModified = Math.max(lastModified, Date.parse(resource.updatedAt || '') || 0);
  }
  return {
    sources,
    lastModified: lastModified
      ? new Date(lastModified).toISOString()
      : aggregate.updatedAt,
  };
}

function sendRuleFormatContent(req, res, { resource = null, aggregate = null, format, strategy }) {
  const collected = aggregate ? collectRuleFormatSourcesForAggregate(aggregate) : null;
  const sources = aggregate
    ? collected.sources
    : [{ content: resource.content, behavior: resource.behavior }];
  const result = convertRuleSources(sources, { format, strategy });
  const headers = {
    'X-SubDeck-Mode': aggregate ? 'rules-aggregate' : 'resource',
    'X-SubDeck-Format': format,
    'X-SubDeck-Converted': String(result.stats.converted),
    'X-SubDeck-Skipped': String(result.stats.skipped),
  };
  const lastModified = aggregate ? collected.lastModified : resource.updatedAt;
  if (lastModified) headers['Last-Modified'] = new Date(lastModified).toUTCString();
  sendPublicContent(req, res, result.body, result.contentType, headers);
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
 * D8：响应完成后写入聚合/模型、日/月用量计数。
 * 只在确实拿到上游响应时调用；计数或告警失败绝不能影响网关响应。
 */
function recordGatewayUsage({ aggregate, upstreamInfo, usage, path }) {
  if (!aggregate?.id || !upstreamInfo?.resource?.id) return;
  const detail = usage?.detail && typeof usage.detail === 'object' ? usage.detail : {};
  try {
    recordAiUsage({
      aggregate,
      resource: upstreamInfo.resource,
      usage: {
        inputTokens: usage?.inputTokens || 0,
        outputTokens: usage?.outputTokens || 0,
        cacheReadTokens: Number(detail.cache?.read_tokens) || 0,
        cacheWriteTokens: Number(detail.cache?.creation_tokens) || 0,
        units: detail.units && typeof detail.units === 'object' ? detail.units : {},
        estimated: Boolean(detail.usage_estimated),
        costUnknown: Boolean(detail.cost_unknown),
      },
      protocol: upstreamInfo.protocol,
      path,
    });
  } catch {
    /* 计数失败不影响响应 */
  }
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
    rest === '/v1/responses/compact' ||
    rest === '/v1/embeddings' ||
    rest === '/v1/rerank' ||
    rest === '/v1/audio/speech' ||
    rest === '/v1/audio/transcriptions' ||
    rest === '/v1/images/generations' ||
    rest === '/v1/moderations' ||
    rest === '/v1/videos' ||
    rest.startsWith('/v1/videos/');
  const nonChatInbound =
    openAiInbound &&
    rest !== '/v1/chat/completions' &&
    rest !== '/v1/responses' &&
    rest !== '/v1/responses/compact';
  const sendGatewayError = (status, message, headers = {}, errorExtra = null) => {
    if (openAiInbound) sendOpenAiError(res, status, message, headers, errorExtra);
    else sendAnthropicError(res, status, message, headers, errorExtra);
  };
  // D8：429 需要同时带 Retry-After/resetAt；其他错误路径保持 1.29.1 的响应结构。
  const sendGatewayFailure = (err, fallbackMessage = '网关内部错误') => {
    if (err instanceof AiUpstreamError || err instanceof HttpError) {
      const budgetHeaders = err?.extra?.headers || {};
      const errorExtra = err?.extra?.error || null;
      // 非对话入口按 v3 要求让客户端读到脱敏后的上游错误体；上限 2KB。
      // 这里再做一次模式脱敏兜底：不依赖各上游适配器是否正确传入 secrets。
      const detail = nonChatInbound && err instanceof AiUpstreamError && err.detail
        ? sanitizeUpstreamError(String(err.detail), [], [], 2048)
        : '';
      const message = detail ? `${err.message}：${detail}` : err.message;
      sendGatewayError(
        err.status,
        message,
        { ...AI_CORS_HEADERS, ...budgetHeaders },
        errorExtra
      );
      return;
    }
    console.error(`[ai-gateway] ${fallbackMessage}:`, err.message);
    sendGatewayError(500, fallbackMessage, AI_CORS_HEADERS);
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

  /*
   * 非对话入口：OpenAI 风格错误体、POST/GET 方法约束、上游 status 保留。
   * 所有入口复用前面的 slug / accessToken / CORS / 预算检查。
   */
  const runNonChat = async (handler, options = {}) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let upstreamInfo = null;
    const notifyFailure = createAiGatewayFailureReporter({
      aggregate,
      body: options.body || null,
      requestId,
      res,
    });
    try {
      await handler({
        res,
        aggregate,
        clientHeaders: req.headers,
        signal: controller.signal,
        onUpstream: (upstream) => {
          upstreamInfo = upstream;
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
          recordGatewayUsage({ aggregate, upstreamInfo, usage, path: rest });
        },
        ...options,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      recordGatewayError(res, err);
      sendGatewayFailure(err);
      // 纯客户端/路由错误（未触达上游）不进入 AI 报错通知。
      if (upstreamInfo || err instanceof AiUpstreamError) {
        notifyFailure(gatewayFailureFields(err));
      }
    }
  };

  const methodNotAllowed = (allow) => {
    sendOpenAiError(res, 405, 'Method Not Allowed', {
      ...AI_CORS_HEADERS,
      Allow: allow,
    });
  };

  const readJsonOrFail = async () => {
    try {
      const body = await readJson(req, AI_BODY_LIMIT);
      recordGatewayRequestBody(res, body);
      return { body };
    } catch (err) {
      sendOpenAiError(
        res,
        err instanceof HttpError ? err.status : 400,
        err.message || '请求体不合法',
        AI_CORS_HEADERS
      );
      return null;
    }
  };

  if (rest === '/v1/embeddings') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleEmbeddingsRequest, { body: parsed.body });
    return true;
  }

  if (rest === '/v1/rerank') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleRerankRequest, { body: parsed.body });
    return true;
  }

  if (rest === '/v1/audio/speech') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleAudioSpeechRequest, { body: parsed.body });
    return true;
  }

  if (rest === '/v1/audio/transcriptions') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const contentType = String(req.headers['content-type'] || '');
    // 与 handler 复用同一严格解析器；缺 boundary 415，参数歧义 400，均在读 body 前拒绝。
    const parsedContentType = parseMultipartContentType(contentType);
    if (!parsedContentType.ok) {
      req.resume();
      sendOpenAiError(res, parsedContentType.status, parsedContentType.message, AI_CORS_HEADERS);
      return true;
    }
    /*
     * 准入必须在读取 25MB body 之前完成：
     * 1) 聚合预算先查，超预算直接 429，不占内存、不占并发名额；
     * 2) 全局并发/在途字节上限，超限返回可读 503 + Retry-After。
     */
    let releaseAsr = null;
    try {
      try {
        assertNonChatAggregateBudget(aggregate);
      } catch (err) {
        req.resume();
        sendGatewayFailure(err);
        return true;
      }
      releaseAsr = acquireAsrCapacity(Number(req.headers['content-length'] || 0));
      if (!releaseAsr) {
        req.resume();
        sendOpenAiError(
          res,
          503,
          'ASR 并发已满，请稍后重试',
          { ...AI_CORS_HEADERS, 'Retry-After': '2' },
          { code: 'asr_capacity_exceeded' }
        );
        return true;
      }
      let rawBody;
      try {
        rawBody = await readRawBody(req, MAX_ASR_BODY_BYTES, {
          timeoutMs: ASR_BODY_READ_TIMEOUT_MS,
        });
      } catch (err) {
        sendOpenAiError(
          res,
          err instanceof HttpError ? err.status : 400,
          err.message || '请求体不合法',
          AI_CORS_HEADERS
        );
        return true;
      }
      await runNonChat(handleAudioTranscriptionRequest, {
        rawBody,
        contentType: parsedContentType.contentType,
      });
      return true;
    } finally {
      if (releaseAsr) releaseAsr();
    }
  }

  if (rest === '/v1/images/generations') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleImageGenerationRequest, { body: parsed.body });
    return true;
  }

  if (rest === '/v1/moderations') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleModerationRequest, { body: parsed.body });
    return true;
  }

  const videoContentMatch = rest.match(/^\/v1\/videos\/([^/]+)\/content$/);
  if (videoContentMatch) {
    if (req.method !== 'GET') {
      methodNotAllowed('GET, OPTIONS');
      return true;
    }
    let token;
    try {
      token = decodeURIComponent(videoContentMatch[1]);
    } catch {
      token = '';
    }
    await runNonChat(handleVideoContentRequest, { token });
    return true;
  }

  const videoQueryMatch = rest.match(/^\/v1\/videos\/([^/]+)$/);
  if (videoQueryMatch) {
    if (req.method !== 'GET') {
      methodNotAllowed('GET, OPTIONS');
      return true;
    }
    let token;
    try {
      token = decodeURIComponent(videoQueryMatch[1]);
    } catch {
      token = '';
    }
    await runNonChat(handleVideoQueryRequest, { token });
    return true;
  }

  if (rest === '/v1/videos') {
    if (req.method !== 'POST') {
      methodNotAllowed('POST, OPTIONS');
      return true;
    }
    const parsed = await readJsonOrFail();
    if (!parsed) return true;
    await runNonChat(handleVideoCreateRequest, { body: parsed.body });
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
    let upstreamInfo = null;
    try {
      await handleChatCompletionsRequest({
        res,
        aggregate,
        body,
        clientHeaders: req.headers,
        signal: controller.signal,
        onUpstream: (upstream) => {
          upstreamInfo = upstream;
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
          recordGatewayUsage({ aggregate, upstreamInfo, usage, path: rest });
          if (usage?.detail?.stream_error === true) {
            notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return true;
      recordGatewayError(res, err);
      sendGatewayFailure(err);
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
    let upstreamInfo = null;
    try {
      await handleResponsesRequest({
        res,
        aggregate,
        body,
        clientHeaders: req.headers,
        signal: controller.signal,
        compact: rest === '/v1/responses/compact',
        onUpstream: (upstream) => {
          upstreamInfo = upstream;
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
          recordGatewayUsage({ aggregate, upstreamInfo, usage, path: rest });
          if (usage?.detail?.stream_error === true) {
            notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return true;
      recordGatewayError(res, err);
      sendGatewayFailure(err);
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
    let upstreamInfo = null;
    const onUpstream = (upstream) => {
      upstreamInfo = upstream;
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
      if (!countTokensOnly) {
        recordGatewayUsage({ aggregate, upstreamInfo, usage, path: rest });
      }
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
      sendGatewayFailure(err);
      if (notifyFailure) notifyFailure(gatewayFailureFields(err));
    }
    return true;
  }

  sendGatewayError(404, 'Not Found', AI_CORS_HEADERS);
  return true;
}

async function handlePublicFamilyStatus(req, res, slug, query) {
  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'family',
    targetType: 'family_status',
    slug,
  });
  const provided =
    query.get('token') ||
    req.headers['x-access-token'] ||
    req.headers['x-token'] ||
    '';
  const html = getPublicFamilyStatusPage(slug, provided);
  if (!html) {
    sendText(res, 404, 'Not Found');
    return;
  }
  setAccessContext(res, { targetName: slug });
  sendPublicContent(req, res, html, 'text/html; charset=utf-8', {
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
  });
}

async function handlePublic(req, res, pathname, query) {
  let match;
  let expectedKind;
  let expectedRuleType = '';
  let tvboxRoute = false;
  let ruleFormatRoute = '';
  let ruleFormatStrategy = '';
  if ((match = pathname.match(/^\/status\/([A-Za-z0-9._-]+)$/))) {
    await handlePublicFamilyStatus(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/profile\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await handlePublicProfile(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await handlePublicAggregate(req, res, match[1], query);
    return true;
  } else if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)$/))) {
    await handlePublicAggregateFormat(req, res, match[1], query);
    return true;
  } else if (
    (match = pathname.match(
      /^\/rules\/proxy\/([A-Za-z0-9._-]+)\.(sing-box\.json|adguard\.txt)$/
    ))
  ) {
    trackAccess(req, res);
    ruleFormatRoute =
      match[2] === 'sing-box.json' ? RULE_FORMAT_SING_BOX : RULE_FORMAT_ADGUARD;
    ruleFormatStrategy = normalizeStrategy(query.get('strategy'));
    setAccessContext(res, {
      kind: 'rules',
      targetType: 'aggregate',
      slug: match[1],
      variant: ruleFormatRoute,
    });
    const aggregate = findAggregateBySlugAndKind(match[1], 'rules');
    if (
      aggregate &&
      normalizeRuleType(aggregate.config?.ruleType) === RULE_TYPE_PROXY
    ) {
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
      sendRuleFormatContent(req, res, {
        aggregate: allowed,
        format: ruleFormatRoute,
        strategy: ruleFormatStrategy,
      });
      return true;
    }
    expectedKind = 'rules';
    expectedRuleType = RULE_TYPE_PROXY;
    setAccessContext(res, { targetType: 'resource' });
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
  } else if ((match = pathname.match(/^\/opml\/([A-Za-z0-9._-]+)\.xml$/))) {
    trackAccess(req, res);
    setAccessContext(res, {
      kind: 'opml',
      targetType: 'resource',
      slug: match[1],
      variant: 'xml',
    });
    expectedKind = 'opml';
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
        ruleFormatRoute ||
        (resource.kind === 'rules'
          ? normalizeRuleType(resource.ruleType) === RULE_TYPE_PROXY
            ? 'list'
            : 'json'
          : resource.kind === 'opml'
            ? 'xml'
            : resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source'
              ? 'source'
              : resource.format || 'text'),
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

  let body;
  let contentType;
  const formatHeaders = {};
  if (ruleFormatRoute) {
    const result = convertRuleSources(
      [{ content: resource.content, behavior: resource.behavior }],
      { format: ruleFormatRoute, strategy: ruleFormatStrategy }
    );
    body = result.body;
    contentType = result.contentType;
    formatHeaders['X-SubDeck-Mode'] = 'resource';
    formatHeaders['X-SubDeck-Format'] = ruleFormatRoute;
    formatHeaders['X-SubDeck-Converted'] = String(result.stats.converted);
    formatHeaders['X-SubDeck-Skipped'] = String(result.stats.skipped);
  } else {
    ({ body, contentType } = renderPublicContent(resource));
  }
  const etag = `"${sha1(body)}"`;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
    'Last-Modified': new Date(resource.updatedAt).toUTCString(),
    ...formatHeaders,
  };

  const inm = String(req.headers['if-none-match'] || '');
  if (ifNoneMatchMatches(inm, etag)) {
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

    // 2.5 MCP 网关：/mcp、/mcp/s/<slug>、/mcp/g/<slug>。
    // 只接受 Bearer Token，不复用登录 Cookie / 查询参数；未匹配路径返回 JSON-RPC 404。
    if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
      await handleMcpEndpoint(req, res, pathname);
      return;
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
  // 1.31.0：幂等补齐 MCP Profile 与工具授权（只新增行，不覆盖已有配置）。
  ensureMcpProfiles();

  // 本地密钥异常（长度非 32 字节）时启动即失败，避免首次加密/视频签名时才报错。
  try {
    getSecretKey();
  } catch (err) {
    console.error(`[server] 本地密钥校验失败：${err.message}`);
    process.exit(1);
  }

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
    startAggregateVersionRetention();
    startSubscriptionChecks();
    startBookSourceChecks();
    startTvboxChecks();
    startFamilyChecks();
    startMcpBackgroundRefresh();
    if (readHolidayRemoteConfig().enabled) startHolidayRefreshScheduler();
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
    stopFamilyChecks();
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
