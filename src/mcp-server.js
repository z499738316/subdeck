/**
 * 内置 MCP 服务器（1.31.0 P0）。
 *
 * - 虚拟服务器 id=0，固定名称 subdeck，不落 mcp_servers 表；
 * - /mcp 使用原生 JSON-RPC 2.0 over HTTP + SSE 通知；
 * - Token 只存 SHA-256 哈希，明文只在创建/轮换时返回一次；
 * - Profile / 工具开关 / 依赖可用性共同决定 tools/list 与 tools/call；
 * - 只暴露只读工具，propose_* / admin 写工具永远不通过 MCP 暴露。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

import { db, getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { recordAuditLog } from './logs.js';
import { executeAiTool, createAiToolContext, AI_TOOL_REGISTRY } from './ai-tools.js';
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from './tool-registry.js';

const packageInfo = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

export const MCP_SERVER_NAME = 'subdeck';
export const MCP_SERVER_VERSION = packageInfo.version || '1.31.0';
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_TOKEN_PREFIX_LENGTH = 12;
export const MCP_TOKEN_DEFAULT_TTL_DAYS = 90;
export const MCP_TOKEN_RATE_DEFAULT = 60;
export const MCP_TOKEN_RATE_MIN = 1;
export const MCP_TOKEN_RATE_MAX = 600;
export const MCP_IP_RATE_PER_MINUTE = 120;
export const MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30;
export const MCP_TOOL_RESULT_DEFAULT_CHARS = 20000;
export const MCP_TOOL_RESULT_FETCH_CHARS = 64000;
export const MCP_TOOLS_PAGE_SIZE = 50;
export const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_CALL_MAX_TIMEOUT_MS = 180_000;

function resolveCallTimeout(args) {
  const requested = Number(args?.timeout_ms);
  if (!Number.isFinite(requested) || requested <= 0) return MCP_TOOL_CALL_TIMEOUT_MS;
  return Math.min(MCP_TOOL_CALL_MAX_TIMEOUT_MS, Math.max(1000, Math.round(requested)));
}

function executeWithTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, error_code: 'timeout', error: `工具执行超过 ${Math.round(timeoutMs / 1000)}s，已中止本次调用` }),
      timeoutMs
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export const MCP_PROFILE_DEFS = [
  {
    key: 'readonly',
    name: '只读',
    description: '只能读取本地数据，不发起外部网络请求。',
    readonly: true,
  },
  {
    key: 'builder',
    name: '构建',
    description: '读取数据，并允许抓取网页、搜索、探测与实测。',
    readonly: true,
  },
  {
    key: 'full',
    name: '完整',
    description: '全部只读工具（P0 与构建档相同，写操作仍走网页确认）。',
    readonly: true,
  },
  {
    key: 'admin',
    name: '管理',
    description: 'P0 与完整档相同；不会获得 propose_* 或任何写工具。',
    readonly: true,
  },
];

const PROFILE_KEYS = new Set(MCP_PROFILE_DEFS.map((item) => item.key));

function nowIso() {
  return new Date().toISOString();
}

function hashToken(plain) {
  return crypto.createHash('sha256').update(String(plain)).digest('hex');
}

function generateToken() {
  const prefix = `sdk_${crypto.randomBytes(4).toString('hex')}`;
  const secret = crypto.randomBytes(24).toString('hex');
  const plain = `${prefix}_${secret}`;
  return { plain, prefix: plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), hash: hashToken(plain) };
}

function hashPrefix(plain) {
  return String(plain).slice(0, MCP_TOKEN_PREFIX_LENGTH);
}

/* ------------------------------ Profile ------------------------------ */

function profileAllows(profileKey, tool) {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  const definition = MCP_PROFILE_DEFS.find((item) => item.key === profileKey);
  if (!definition) return false;
  if (profileKey === 'readonly') return tool.risk === 'read';
  return true;
}

/**
 * 幂等补齐 Profile 与工具授权。新版本新增工具时会在启动时自动加入
 * 已存在的 Profile；不会删除或覆盖后续 P1 的自定义配置。
 */
export function ensureMcpProfiles() {
  const timestamp = nowIso();
  const insertProfile = db.prepare(
    `INSERT OR IGNORE INTO mcp_profiles (key, name, description, readonly, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertTool = db.prepare(
    `INSERT OR IGNORE INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES (?, ?, 1)`
  );
  for (const definition of MCP_PROFILE_DEFS) {
    insertProfile.run(
      definition.key,
      definition.name,
      definition.description,
      definition.readonly ? 1 : 0,
      timestamp,
      timestamp
    );
    for (const tool of AI_TOOL_REGISTRY) {
      if (profileAllows(definition.key, tool)) {
        insertTool.run(definition.key, tool.name);
      }
    }
  }
}

export function listMcpProfiles() {
  const rows = db.prepare('SELECT * FROM mcp_profiles ORDER BY id ASC').all();
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    readonly: Boolean(row.readonly),
    toolCount: profileToolNames(row.key).length,
    scopes: ['read'],
    available: true,
  }));
}

function profileToolNames(profileKey) {
  return db
    .prepare('SELECT tool_name FROM mcp_profile_tools WHERE profile_key = ? AND enabled = 1')
    .all(profileKey)
    .map((row) => row.tool_name);
}

/* ------------------------------- 工具开关 ------------------------------- */

export function getToolPrefs() {
  const map = new Map();
  for (const row of db.prepare('SELECT tool_name, enabled FROM mcp_tool_prefs').all()) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function toolDefaultEnabled(tool) {
  return tool.defaultEnabled !== false;
}

function isToolEnabled(tool, prefs, categories = getCategoryPrefs()) {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  const categoryOn = categoryEnabled(tool.category, categories);
  const selfOn = prefs.has(tool.name) ? prefs.get(tool.name) : toolDefaultEnabled(tool);
  return categoryOn && selfOn;
}

/** web_search 需要已配置 Provider；依赖不可用时不出现在 tools/list。 */
export function toolDependencyStatus(tool) {
  if (tool.name !== 'web_search') return { available: true, reason: '' };
  const provider = String(getSetting('web_search_provider', '') || '').trim();
  if (!provider) {
    return { available: false, reason: '未配置搜索 Provider（P0 仅接口，真实搜索为 P1）' };
  }
  if (provider === 'searxng') {
    return String(getSetting('web_search_endpoint', '') || '').trim()
      ? { available: true, reason: '' }
      : { available: false, reason: '搜索 Provider 未配置端点地址' };
  }
  return { available: false, reason: `搜索 Provider ${provider} 不可用` };
}

export function toolDependencyAvailable(tool) {
  return toolDependencyStatus(tool).available;
}

const CATEGORY_PREF_PREFIX = 'category:';

function getCategoryPrefs() {
  const map = new Map();
  for (const row of db.prepare('SELECT tool_name, enabled FROM mcp_tool_prefs').all()) {
    if (!row.tool_name.startsWith(CATEGORY_PREF_PREFIX)) continue;
    map.set(row.tool_name.slice(CATEGORY_PREF_PREFIX.length), Boolean(row.enabled));
  }
  return map;
}

function categoryEnabled(category, categories) {
  if (categories.has(category)) return categories.get(category);
  return category !== 'admin';
}

function lastToolUseMap() {
  const map = new Map();
  try {
    const rows = db
      .prepare(
        `SELECT json_extract(detail, '$.tool') AS tool, MAX(created_at) AS usedAt
           FROM audit_logs
          WHERE action = 'mcp.call'
          GROUP BY tool`
      )
      .all();
    for (const row of rows) {
      if (row.tool) map.set(row.tool, row.usedAt);
    }
  } catch {
    /* 旧库或 JSON 函数不可用时不影响工具配置 */
  }
  return map;
}

function toolPermission(tool) {
  if (tool.name.startsWith('propose_')) return 'propose';
  if (tool.category === 'admin') return 'admin';
  return 'read';
}

const TOOL_RISK_LEVELS = { read: 'low', network: 'medium', write: 'high' };
const TOOL_RISK_NOTES = {
  low: '只读取本地数据，不访问外部网络。',
  medium: '会访问外部网络；已做 SSRF 拦截、重定向逐跳校验和结果截断。',
  high: '会修改数据；P0 不通过 MCP 暴露，只能在网页 AI 中生成提案。',
};

function toolConfigRow(tool, { prefs, categories, lastUsed }) {
  const exposed = tool.mcpExposed && tool.risk !== 'write';
  const dependency = toolDependencyStatus(tool);
  const permission = toolPermission(tool);
  const available = exposed && dependency.available;
  let unavailableReason = '';
  if (!exposed) unavailableReason = 'P0 不通过 /mcp 暴露，仅网页 AI 可用';
  else if (!dependency.available) unavailableReason = dependency.reason;
  return {
    name: tool.name,
    title: tool.title,
    label: tool.title,
    description: tool.description,
    category: tool.category,
    permission,
    risk: TOOL_RISK_LEVELS[tool.risk] || 'low',
    riskKind: tool.risk,
    riskNotes: TOOL_RISK_NOTES[TOOL_RISK_LEVELS[tool.risk] || 'low'],
    scopes: tool.scopes,
    mcpExposed: exposed,
    defaultEnabled: exposed && toolDefaultEnabled(tool),
    enabled: exposed && isToolEnabled(tool, prefs, categories),
    available,
    dependencyAvailable: dependency.available,
    unavailableReason,
    lastUsedAt: lastUsed.get(tool.name) || '',
    settingsHash: '',
  };
}

export function getEffectiveTools({ profile = 'readonly', tokenId = null } = {}) {
  const prefs = getToolPrefs();
  const categories = getCategoryPrefs();
  const allowed = new Set(profileToolNames(profile));
  return AI_TOOL_REGISTRY.filter(
    (tool) =>
      tool.mcpExposed &&
      tool.risk !== 'write' &&
      allowed.has(tool.name) &&
      isToolEnabled(tool, prefs, categories) &&
      toolDependencyAvailable(tool)
  );
}

export function getMcpToolConfigForClient() {
  const prefs = getToolPrefs();
  const categories = getCategoryPrefs();
  const lastUsed = lastToolUseMap();
  const profiles = listMcpProfiles();
  const tools = AI_TOOL_REGISTRY.map((tool) => toolConfigRow(tool, { prefs, categories, lastUsed }));
  const categoryRows = TOOL_CATEGORIES.map((category) => {
    const list = tools.filter((tool) => tool.category === category);
    const exposed = list.filter((tool) => tool.mcpExposed);
    const enabledCount = exposed.filter((tool) => tool.enabled).length;
    const availableCount = exposed.filter((tool) => tool.available).length;
    const triState =
      !exposed.length || enabledCount === 0
        ? 'off'
        : enabledCount === exposed.length
          ? 'on'
          : 'partial';
    return {
      id: category,
      key: category,
      name: TOOL_CATEGORY_LABELS[category] || category,
      label: TOOL_CATEGORY_LABELS[category] || category,
      description: category === 'admin' ? '管理/提案工具，P0 不通过 MCP 暴露' : '',
      defaultEnabled: category !== 'admin' && list.some((tool) => tool.defaultEnabled),
      toolCount: list.length,
      exposedCount: exposed.length,
      enabledCount,
      availableCount,
      triState,
      state: triState,
      available: category !== 'admin' && availableCount > 0,
      unavailableReason:
        category === 'admin'
          ? '管理工具 P0 不通过 MCP 暴露'
          : availableCount === 0
            ? '该分类下没有依赖可用的工具'
            : '',
    };
  });
  const effective = getEffectiveTools({ profile: 'full' });
  const readonlyToolCount = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk !== 'write'
  ).length;
  return {
    tools,
    categories: categoryRows,
    profiles,
    effectiveCount: effective.length,
    readonlyToolCount,
    toolsVersion: Number(getSetting('mcp_tools_version', '1')) || 1,
    version: Number(getSetting('mcp_tools_version', '1')) || 1,
    notice: 'MCP 只暴露只读工具；propose_* 与管理写工具不会出现在 tools/list。网页 AI 不受此开关影响。',
  };
}

export function updateMcpToolPrefs(input = {}) {
  const prefs = input.prefs && typeof input.prefs === 'object' ? input.prefs : null;
  const category = typeof input.category === 'string' ? input.category : '';
  const categoryToggle = Boolean(input.enabled);
  const toolDraft = input.tools && typeof input.tools === 'object' ? input.tools : null;
  const categoryDraft = input.categories && typeof input.categories === 'object' ? input.categories : null;
  const known = new Map(AI_TOOL_REGISTRY.map((tool) => [tool.name, tool]));
  const changes = [];

  if (prefs) {
    for (const [name, enabled] of Object.entries(prefs)) {
      if (!known.has(name)) throw new HttpError(400, `未知工具：${name}`);
      changes.push([name, Boolean(enabled)]);
    }
  } else if (category) {
    if (!TOOL_CATEGORIES.includes(category)) throw new HttpError(400, '未知工具分类');
    for (const tool of known.values()) {
      if (tool.category === category) changes.push([tool.name, categoryToggle]);
    }
  } else if (toolDraft || categoryDraft) {
    for (const [key, value] of Object.entries(categoryDraft || {})) {
      if (!TOOL_CATEGORIES.includes(key)) throw new HttpError(400, `未知工具分类：${key}`);
      changes.push([`${CATEGORY_PREF_PREFIX}${key}`, Boolean(value)]);
    }
    for (const [name, value] of Object.entries(toolDraft || {})) {
      if (!known.has(name)) throw new HttpError(400, `未知工具：${name}`);
      changes.push([name, Boolean(value)]);
    }
  } else {
    throw new HttpError(400, '缺少工具开关');
  }
  if (!changes.length) throw new HttpError(400, '没有可更新的工具');

  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (tool_name, enabled, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(tool_name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
  );
  const upserted = new Set();
  for (const [key, enabled] of changes) {
    upsert.run(key, enabled ? 1 : 0, timestamp);
    upserted.add(key);
  }
  const changedTools = [...upserted].filter((key) => !key.startsWith(CATEGORY_PREF_PREFIX));
  const changedCategories = [...upserted]
    .filter((key) => key.startsWith(CATEGORY_PREF_PREFIX))
    .map((key) => key.slice(CATEGORY_PREF_PREFIX.length));
  const version = (Number(getSetting('mcp_tools_version', '1')) || 1) + 1;
  setSetting('mcp_tools_version', String(version));

  // 受影响 Token：Profile 允许任一被改动的工具（分类变更展开到分类内工具）。
  const impacted = new Set(changedTools);
  for (const key of changedCategories) {
    for (const tool of AI_TOOL_REGISTRY) {
      if (tool.category === key && tool.mcpExposed && tool.risk !== 'write') impacted.add(tool.name);
    }
  }
  const affectedTokens = listActiveTokenRows().filter((row) => {
    const allowed = new Set(profileToolNames(row.profile));
    return [...impacted].some((name) => allowed.has(name));
  }).length;

  return {
    changed: upserted.size,
    tools: changedTools,
    categories: changedCategories,
    affectedTokens,
    version,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

export function resetMcpToolPrefs() {
  db.prepare('DELETE FROM mcp_tool_prefs').run();
  const version = (Number(getSetting('mcp_tools_version', '1')) || 1) + 1;
  setSetting('mcp_tools_version', String(version));
  return {
    changed: true,
    version,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

/* -------------------------------- Token -------------------------------- */

export function normalizeMcpScope(value) {
  // P0 只支持 read；保留字段便于 P1 扩展。
  if (value === undefined || value === null || value === '' || value === 'read') return 'read';
  throw new HttpError(400, 'P0 只支持 read scope');
}

export function normalizeMcpExpiry(value, permanent = false) {
  if (permanent) return null;
  const days = Number(value ?? MCP_TOKEN_DEFAULT_TTL_DAYS);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new HttpError(400, '有效期必须是 1–3650 天');
  }
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function normalizeMcpRateLimit(value) {
  const number = Number(value ?? MCP_TOKEN_RATE_DEFAULT);
  if (!Number.isInteger(number) || number < MCP_TOKEN_RATE_MIN || number > MCP_TOKEN_RATE_MAX) {
    throw new HttpError(400, `每分钟限流必须在 ${MCP_TOKEN_RATE_MIN}–${MCP_TOKEN_RATE_MAX} 之间`);
  }
  return number;
}

function tokenStatus(row, now = Date.now()) {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return 'expired';
  return 'active';
}

function publicTokenRow(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    profile: row.profile,
    scope: row.scope,
    rateLimit: row.rate_limit,
    expiresAt: row.expires_at,
    permanent: !row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    status: tokenStatus(row),
    visibleToolCount: getEffectiveTools({ profile: row.profile }).length,
  };
}

export function getMcpTokenSummary(items = listMcpTokens()) {
  const summary = { active: 0, expired: 0, revoked: 0 };
  for (const item of items) summary[item.status] = (summary[item.status] || 0) + 1;
  return summary;
}

export function listMcpTokens() {
  return db
    .prepare('SELECT * FROM mcp_tokens ORDER BY id DESC')
    .all()
    .map(publicTokenRow);
}

function listActiveTokenRows(now = Date.now()) {
  return db
    .prepare('SELECT * FROM mcp_tokens')
    .all()
    .filter((row) => tokenStatus(row, now) === 'active');
}

export function createMcpToken(input = {}) {
  const name = String(input.name ?? '').trim();
  if (!name) throw new HttpError(400, 'Token 名称不能为空');
  if (name.length > 60) throw new HttpError(400, 'Token 名称不能超过 60 个字符');
  const profile = String(input.profile ?? 'readonly');
  if (!PROFILE_KEYS.has(profile)) throw new HttpError(400, '未知 Profile');
  const scope = normalizeMcpScope(input.scope);
  const passive =
    input.permanent === true ||
    input.expiryDays === 'permanent' ||
    input.validity === 'permanent' ||
    input.expiresInDays === null;
  const expiryValue = input.expiryDays ?? input.expiresInDays;
  const expiresAt = normalizeMcpExpiry(expiryValue, passive);
  const rateLimit = normalizeMcpRateLimit(input.rateLimit);
  const generated = generateToken();
  const createdAt = nowIso();
  const result = db
    .prepare(
      `INSERT INTO mcp_tokens
        (name, prefix, token_hash, profile, scope, rate_limit, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, generated.prefix, generated.hash, profile, scope, rateLimit, expiresAt, createdAt);
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(result.lastInsertRowid);
  return { token: generated.plain, item: publicTokenRow(row) };
}

export function rotateMcpToken(id) {
  const numeric = Number(id);
  const row = Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(numeric)
    : null;
  if (!row) throw new HttpError(404, 'Token 不存在');
  if (row.revoked_at) throw new HttpError(400, '已撤销的 Token 不能轮换');
  const generated = generateToken();
  db.prepare('UPDATE mcp_tokens SET prefix = ?, token_hash = ?, revoked_at = NULL WHERE id = ?').run(
    generated.prefix,
    generated.hash,
    row.id
  );
  const updated = db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(row.id);
  return { token: generated.plain, item: publicTokenRow(updated), previousPrefix: row.prefix };
}

export function revokeMcpToken(id) {
  const numeric = Number(id);
  const row = Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(numeric)
    : null;
  if (!row) throw new HttpError(404, 'Token 不存在');
  if (!row.revoked_at) {
    db.prepare('UPDATE mcp_tokens SET revoked_at = ? WHERE id = ?').run(nowIso(), row.id);
    closeMcpStreamsForToken(row.id);
  }
  return publicTokenRow(db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(row.id));
}

/** 只接受 Authorization: Bearer；Cookie/查询参数一律拒绝。 */
export function authenticateMcpRequest(req) {
  const header = String(req.headers?.authorization || '');
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, error_code: 'unauthorized' };
  const hash = hashToken(match[1]);
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?').get(hash);
  if (!row) return { ok: false, error_code: 'unauthorized' };
  if (row.revoked_at) return { ok: false, error_code: 'unauthorized' };
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, error_code: 'unauthorized' };
  }
  // 前缀必须匹配，避免哈希碰撞或旧格式误判。
  if (hashPrefix(match[1]) !== row.prefix) return { ok: false, error_code: 'unauthorized' };
  return { ok: true, token: row };
}

export function touchMcpToken(id) {
  try {
    db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), id);
  } catch {
    /* 最近使用时间不影响请求 */
  }
}

export function getMcpTokenLastUsedSummary() {
  const row = db
    .prepare(
      `SELECT MAX(last_used_at) AS lastUsedAt FROM mcp_tokens
       WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`
    )
    .get(nowIso());
  return row?.lastUsedAt || '';
}

/* ------------------------------- 内置开关 ------------------------------- */

export function getMcpBuiltinEnabled() {
  return String(getSetting('mcp_builtin_enabled', '1')) !== '0';
}

export function setMcpBuiltinEnabled(enabled) {
  setSetting('mcp_builtin_enabled', enabled ? '1' : '0');
  if (!enabled) closeAllMcpStreams();
  return getMcpBuiltinEnabled();
}

export function getPublicBaseUrlSetting() {
  return String(getSetting('public_base_url', '') || '').trim().replace(/\/+$/, '');
}

export function builtinMcpServerItem() {
  const base = getPublicBaseUrlSetting();
  const enabled = getMcpBuiltinEnabled();
  const tokens = listMcpTokens();
  const active = tokens.filter((token) => token.status === 'active');
  const summary = getMcpTokenSummary(tokens);
  const readonlyTools = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk !== 'write'
  );
  const effective = getEffectiveTools({ profile: 'full' });
  return {
    id: 0,
    name: MCP_SERVER_NAME,
    builtin: true,
    transport: 'http',
    command: '',
    args: [],
    url: base ? `${base}/mcp` : '',
    urlConfigured: Boolean(base),
    headers: [],
    env: [],
    allowPrivate: false,
    enabled,
    status: enabled ? 'enabled' : 'disabled',
    effectiveToolCount: effective.length,
    readonlyToolCount: readonlyTools.length,
    tokenCount: tokens.length,
    activeTokenCount: active.length,
    expiredTokenCount: summary.expired || 0,
    revokedTokenCount: summary.revoked || 0,
    toolsVersion: Number(getSetting('mcp_tools_version', '1')) || 1,
    lastUsedAt: getMcpTokenLastUsedSummary(),
    createdAt: '',
    updatedAt: '',
    notice: '内置 MCP 固定置顶，只能启停；名称、地址与传输方式不可修改。',
  };
}

/* -------------------------------- 限流 -------------------------------- */

const rateBuckets = new Map();

function consumeBucket(key, limit, windowMs = 60000) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfter: 0 };
}

export function consumeMcpRateLimit({ token, ip, tool }) {
  const network = tool?.risk === 'network';
  const checks = [
    { key: `token:${token.id}`, limit: Number(token.rate_limit) || MCP_TOKEN_RATE_DEFAULT, scope: 'token' },
    { key: `ip:${ip || 'unknown'}`, limit: MCP_IP_RATE_PER_MINUTE, scope: 'ip' },
  ];
  if (network) {
    checks.push({
      key: `tool:${tool.name}`,
      limit: MCP_NETWORK_TOOL_RATE_PER_MINUTE,
      scope: 'tool',
    });
  }
  for (const check of checks) {
    const result = consumeBucket(check.key, check.limit);
    if (!result.ok) {
      return { ok: false, retryAfter: result.retryAfter, scope: check.scope };
    }
  }
  return { ok: true };
}

/** 测试用：清空限流桶，避免用例之间互相影响。 */
export function resetMcpRateLimits() {
  rateBuckets.clear();
}

/* ------------------------------ SSE 通知 ------------------------------ */

const streamsByToken = new Map();
const allStreams = new Set();

export function registerMcpStream(tokenId, res) {
  if (!streamsByToken.has(tokenId)) streamsByToken.set(tokenId, new Set());
  streamsByToken.get(tokenId).add(res);
  allStreams.add(res);
  res.on('close', () => {
    streamsByToken.get(tokenId)?.delete(res);
    allStreams.delete(res);
  });
}

export function unregisterMcpStream(tokenId, res) {
  streamsByToken.get(tokenId)?.delete(res);
  allStreams.delete(res);
}

function writeSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* 连接已断开 */
  }
}

export function broadcastMcpToolsChanged() {
  const payload = { jsonrpc: '2.0', method: 'notifications/tools/list_changed' };
  let sent = 0;
  for (const res of allStreams) {
    writeSse(res, 'message', payload);
    sent += 1;
  }
  return sent;
}

export function closeMcpStreamsForToken(tokenId) {
  const set = streamsByToken.get(tokenId);
  if (!set) return;
  for (const res of set) {
    writeSse(res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason: 'token_revoked' },
    });
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  set.clear();
}

export function closeAllMcpStreams() {
  for (const res of allStreams) {
    writeSse(res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { reason: 'server_disabled' },
    });
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  allStreams.clear();
  streamsByToken.clear();
}

/* ----------------------------- JSON-RPC ------------------------------ */

function rpcError(code, message, data = undefined) {
  const payload = { jsonrpc: '2.0', error: { code, message } };
  if (data !== undefined) payload.error.data = data;
  return payload;
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function validateToolArguments(tool, args) {
  const schema = tool.inputSchema || {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return 'arguments 必须是对象';
  }
  const properties = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      return `缺少参数 ${key}`;
    }
  }
  for (const key of Object.keys(args)) {
    if (!(key in properties)) return `未知参数 ${key}`;
  }
  for (const [key, definition] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (definition.type === 'string' && typeof value !== 'string') return `参数 ${key} 必须是字符串`;
    if (definition.type === 'integer' && !Number.isInteger(value)) return `参数 ${key} 必须是整数`;
    if (definition.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
      return `参数 ${key} 必须是对象`;
    }
    if (definition.type === 'array' && !Array.isArray(value)) return `参数 ${key} 必须是数组`;
    if (definition.enum && !definition.enum.includes(value)) return `参数 ${key} 不在允许范围`;
    if (definition.type === 'integer') {
      if (definition.minimum !== undefined && value < definition.minimum) return `参数 ${key} 小于最小值`;
      if (definition.maximum !== undefined && value > definition.maximum) return `参数 ${key} 大于最大值`;
    }
  }
  return '';
}

function truncateToolResult(tool, result) {
  const limit =
    tool.name === 'fetch_raw' || tool.name === 'fetch_url'
      ? MCP_TOOL_RESULT_FETCH_CHARS
      : MCP_TOOL_RESULT_DEFAULT_CHARS;
  if (result && typeof result.content === 'string' && result.content.length > limit) {
    return { ...result, content: result.content.slice(0, limit), truncated: true };
  }
  const serialized = JSON.stringify(result);
  if (serialized.length <= limit) return result;
  return {
    ok: result?.ok !== false,
    truncated: true,
    data: serialized.slice(0, limit),
    notice: `结果超过 ${limit} 字符，已截断；请缩小请求范围后重试。`,
  };
}

function redactAuditText(value) {
  return String(value ?? '')
    .replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(
      /((?:api[_-]?key|authorization|cookie|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,
      '$1[REDACTED]'
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
}

function describeArgsForAudit(args) {
  const value = args && typeof args === 'object' ? args : {};
  const summary = {};
  for (const key of ['url', 'query', 'resource_id', 'slug', 'kind', 'type', 'keyword']) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      summary[key] = redactAuditText(value[key]).slice(0, 200);
    }
  }
  const keys = Object.keys(value);
  return { keys: keys.slice(0, 12), summary };
}

/**
 * 处理一条 JSON-RPC 消息。通知返回 null；请求返回响应对象。
 * ctx: { token, ip, userAgent }
 */
export async function processMcpMessage(message, ctx = {}) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(-32600, 'Invalid Request');
  }
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(-32600, 'Invalid Request');
  }
  const isNotification = message.id === undefined;
  const id = message.id ?? null;
  const method = message.method;

  if (isNotification) {
    // notifications/initialized 以及未知通知都静默接受。
    return null;
  }

  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') {
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    let offset = 0;
    if (params.cursor !== undefined) {
      try {
        offset = Number(Buffer.from(String(params.cursor), 'base64url').toString('utf8'));
      } catch {
        offset = -1;
      }
      if (!Number.isInteger(offset) || offset < 0) {
        return rpcError(-32602, 'Invalid cursor', { error_code: 'invalid_cursor' });
      }
    }
    const tools = getEffectiveTools({ profile: ctx.token.profile }).map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: { ...tool.inputSchema, additionalProperties: false },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: tool.risk === 'network',
      },
    }));
    const page = tools.slice(offset, offset + MCP_TOOLS_PAGE_SIZE);
    const next = offset + MCP_TOOLS_PAGE_SIZE < tools.length
      ? Buffer.from(String(offset + MCP_TOOLS_PAGE_SIZE)).toString('base64url')
      : undefined;
    return rpcResult(id, next ? { tools: page, nextCursor: next } : { tools: page });
  }
  if (method === 'tools/call') {
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    const name = String(params.name || '');
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const record = AI_TOOL_REGISTRY.find((tool) => tool.name === name);
    if (!record || !record.mcpExposed || record.risk === 'write') {
      return rpcError(-32602, 'Tool not found', { error_code: 'tool_not_found' });
    }
    const effective = getEffectiveTools({ profile: ctx.token.profile });
    if (!effective.some((tool) => tool.name === name)) {
      recordAuditLog({
        action: 'mcp.denied',
        targetType: 'mcp',
        targetId: 0,
        targetName: MCP_SERVER_NAME,
        detail: {
          token: ctx.token.name,
          tokenId: ctx.token.id,
          tool: name,
          reason: 'tool_disabled',
          ...describeArgsForAudit(args),
        },
        username: `mcp:${ctx.token.name}`,
        ip: ctx.ip || '',
        userAgent: ctx.userAgent || '',
      });
      return rpcError(-32602, 'Tool disabled', { error_code: 'tool_disabled' });
    }
    const validation = validateToolArguments(record, args);
    if (validation) {
      recordAuditLog({
        action: 'mcp.denied',
        targetType: 'mcp',
        targetId: 0,
        targetName: MCP_SERVER_NAME,
        detail: {
          token: ctx.token.name,
          tokenId: ctx.token.id,
          tool: name,
          reason: 'invalid_arguments',
          ...describeArgsForAudit(args),
        },
        username: `mcp:${ctx.token.name}`,
        ip: ctx.ip || '',
        userAgent: ctx.userAgent || '',
      });
      return rpcError(-32602, 'Invalid arguments', {
        error_code: 'invalid_arguments',
        error: validation,
      });
    }
    const rate = consumeMcpRateLimit({ token: ctx.token, ip: ctx.ip, tool: record });
    if (!rate.ok) {
      recordAuditLog({
        action: 'mcp.rate_limited',
        targetType: 'mcp',
        targetId: 0,
        targetName: MCP_SERVER_NAME,
        detail: {
          token: ctx.token.name,
          tokenId: ctx.token.id,
          tool: name,
          scope: rate.scope,
          retryAfter: rate.retryAfter,
        },
        username: `mcp:${ctx.token.name}`,
        ip: ctx.ip || '',
        userAgent: ctx.userAgent || '',
      });
      const error = rpcError(-32000, 'Rate limited', {
        error_code: 'rate_limited',
        retry_after: rate.retryAfter,
      });
      return { ...error, _httpStatus: 429, _retryAfter: rate.retryAfter };
    }

    const started = Date.now();
    let result;
    try {
      result = await executeWithTimeout(
        executeAiTool(name, args, createAiToolContext()),
        resolveCallTimeout(args)
      );
    } catch (err) {
      result = {
        ok: false,
        error_code: 'upstream_error',
        error: err?.message || '工具执行失败',
      };
    }
    const truncated = truncateToolResult(record, result);
    touchMcpToken(ctx.token.id);
    recordAuditLog({
      action: 'mcp.call',
      targetType: 'mcp',
      targetId: 0,
      targetName: MCP_SERVER_NAME,
      detail: {
        token: ctx.token.name,
        tokenId: ctx.token.id,
        tool: name,
        status: truncated.ok === false ? 'error' : 'ok',
        errorCode: truncated.error_code || '',
        durationMs: Date.now() - started,
        truncated: Boolean(truncated.truncated),
        ...describeArgsForAudit(args),
      },
      username: `mcp:${ctx.token.name}`,
      ip: ctx.ip || '',
      userAgent: ctx.userAgent || '',
    });
    return rpcResult(id, {
      content: [{ type: 'text', text: JSON.stringify(truncated) }],
      structuredContent: truncated,
      isError: truncated.ok === false,
    });
  }
  return rpcError(-32601, 'Method not found', { error_code: 'method_not_found' });
}

export function parseRpcBody(raw) {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

// 模块加载时幂等补齐；测试与 server 启动都会得到完整 Profile。
ensureMcpProfiles();

