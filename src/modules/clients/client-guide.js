/**
 * D7：设备接入向导与客户端状态。
 *
 * 向导只读取既有资源 / 聚合 / 访问日志：不新增埋点、不生成二维码、
 * 不做设备指纹。完整链接或 token 只在“复制”接口一次性返回给剪贴板，
 * 向导响应只有掩码；客户端状态接口不返回 IP 与完整 User-Agent。
 */
import { db, findResourceById, getSetting, setSetting } from '../../db.js';
import { HttpError } from '../../errors.js';
import { aggregatePublicPath, findAggregateById } from '../../aggregates.js';
import { resourcePublicPath } from '../../resources.js';
import { flushAccessLogs } from '../../logs.js';

export const CLIENT_FAMILIES = [
  { id: 'mihomo', label: 'mihomo / Clash' },
  { id: 'singbox', label: 'sing-box' },
  { id: 'tvbox', label: 'TVBox / FongMi' },
  { id: 'legado', label: 'Legado' },
  { id: 'claude', label: 'Claude Code / CC Switch' },
  { id: 'browser', label: '浏览器' },
  { id: 'unknown', label: '其他客户端' },
];

const CLIENT_FAMILY_IDS = CLIENT_FAMILIES.map((item) => item.id);
const CLIENT_STATUS_DAYS = [7, 30];
const CLIENT_LABEL_MAX = 20;
const CLIENT_LABEL_COUNT_MAX = 20;
const CLIENT_TARGET_TYPE_MAX = 5;
const CLIENT_LABELS_KEY = 'client_labels';

const TARGET_TYPE_LABELS = {
  subscription: '订阅',
  rules: '规则',
  replacerule: '替换规则',
  tocrule: '目录规则',
  tvbox: 'TVBox',
  booksource: '书源',
  opml: '订阅清单',
  raw: '通用文件',
  ai: 'AI 网关',
  family_status: '状态页',
};

/* 客户端类型 → 接入标签页；状态口径与检测 UA 家族分开维护。 */
const GUIDE_TABS = {
  mihomo: {
    id: 'mihomo',
    label: 'mihomo / Nikki',
    scenario: '代理订阅、规则集与整包配置',
    steps: [
      '打开 mihomo / Nikki，进入「配置」或「订阅」页面。',
      '选择「新建订阅」或「添加配置地址」。',
      '粘贴下方复制得到的完整地址。',
      '保存后执行「更新」，等待配置下载完成。',
      '回到首页选择策略组或节点，确认可以正常联网。',
    ],
  },
  tvbox: {
    id: 'tvbox',
    label: 'TVBox',
    scenario: 'TVBox 影视配置',
    steps: [
      '打开 TVBox / FongMi 客户端。',
      '进入「设置」→「配置地址」。',
      '粘贴下方复制得到的完整地址。',
      '点击「确定」保存配置。',
      '返回首页，等待数据加载完成。',
    ],
  },
  legado: {
    id: 'legado',
    label: 'Legado',
    scenario: '书源合集与阅读订阅',
    steps: [
      '打开 Legado，进入「书源管理」。',
      '点击右上角菜单，选择「网络导入」。',
      '粘贴下方复制得到的书源地址或导入链接。',
      '确认导入并等待解析完成。',
      '回到书架，确认书源已启用且可以搜索。',
    ],
  },
  claude: {
    id: 'claude',
    label: 'Claude Code / CC Switch',
    scenario: 'AI 聚合网关',
    steps: [
      '安装 Claude Code 或打开 CC Switch。',
      '把 ANTHROPIC_BASE_URL 设置为下方地址。',
      '把 ANTHROPIC_AUTH_TOKEN 设置为访问密钥。',
      '重启 Claude Code 会话，让环境变量生效。',
      '执行一次对话或 /status，确认网关返回正常。',
    ],
  },
  opml: {
    id: 'opml',
    label: 'FreshRSS / AntennaPod',
    scenario: 'OPML 订阅清单',
    steps: [
      '打开 FreshRSS、AntennaPod 等支持 OPML 的阅读器。',
      '进入「订阅管理」或「导入 OPML」。',
      '粘贴下方复制得到的订阅清单地址。',
      '确认导入并等待订阅列表刷新。',
      '检查分组与条目数量是否正确。',
    ],
  },
};

const RESOURCE_GUIDE_KIND = {
  rules: 'mihomo',
  tvbox_json: 'tvbox',
  legado_book_source: 'legado',
  opml: 'opml',
  ai_model: 'claude',
  raw: '',
};

const AGGREGATE_GUIDE_KIND = {
  substore: 'mihomo',
  rules: 'mihomo',
  profile: 'mihomo',
  tvbox: 'tvbox',
  book_source: 'legado',
  ai: 'claude',
};

function familyLabel(family) {
  const found = CLIENT_FAMILIES.find((item) => item.id === family);
  return found ? found.label : CLIENT_FAMILIES[CLIENT_FAMILIES.length - 1].label;
}

/** UA 家族识别只用于聚合统计，保存时不会落库。 */
export function classifyClientFamily(userAgent) {
  const ua = String(userAgent || '');
  if (!ua.trim()) return 'unknown';
  if (/clash|mihomo|stash|meta\//i.test(ua)) return 'mihomo';
  if (/sing-box|singbox|sfa\b|sfi\b|sfm\b|sft\b/i.test(ua)) return 'singbox';
  if (/tvbox|fongmi|takagen|catvod|影视/i.test(ua)) return 'tvbox';
  if (/legado|阅读/i.test(ua)) return 'legado';
  if (/claude|ccswitch|cc-switch|anthropic/i.test(ua)) return 'claude';
  if (/mozilla|chrome|crios|safari|firefox|edg\//i.test(ua)) return 'browser';
  return 'unknown';
}

function readStoredLabels() {
  const raw = getSetting(CLIENT_LABELS_KEY, '');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function sanitizeStoredLabels(items) {
  const result = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const family = String(item.family || '');
    if (!CLIENT_FAMILY_IDS.includes(family) || seen.has(family)) continue;
    const label = String(item.label || '').trim();
    if (!label || label.length > CLIENT_LABEL_MAX) continue;
    seen.add(family);
    result.push({ family, label, confirmed: Boolean(item.confirmed) });
  }
  return result.slice(0, CLIENT_LABEL_COUNT_MAX);
}

export function getClientLabels() {
  const stored = sanitizeStoredLabels(readStoredLabels());
  const map = new Map(stored.map((item) => [item.family, item]));
  return CLIENT_FAMILIES.map((family) => {
    const custom = map.get(family.id);
    return {
      family: family.id,
      defaultLabel: family.label,
      label: custom ? custom.label : family.label,
      confirmed: custom ? custom.confirmed : false,
      customized: Boolean(custom),
    };
  });
}

/**
 * 保存客户端显示名。只接受已知家族、1–20 字符标签；最多 20 条。
 * 返回完整列表，审计日志由调用方记录“改了哪些家族”，不记录访问日志内容。
 */
export function saveClientLabels(input) {
  const source = Array.isArray(input) ? input : input?.labels;
  if (!Array.isArray(source)) {
    throw new HttpError(400, 'labels 必须是数组', { field: 'labels' });
  }
  if (source.length > CLIENT_LABEL_COUNT_MAX) {
    throw new HttpError(400, `最多保存 ${CLIENT_LABEL_COUNT_MAX} 条客户端名称`, {
      field: 'labels',
    });
  }
  const errors = [];
  const errorDetails = [];
  const seen = new Set();
  const normalized = [];
  source.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      errors.push(`第 ${index + 1} 条客户端名称格式不正确`);
      errorDetails.push({ field: `labels[${index}]`, message: '格式不正确' });
      return;
    }
    const family = String(item.family || '').trim();
    if (!CLIENT_FAMILY_IDS.includes(family)) {
      errors.push(`第 ${index + 1} 条客户端类型不受支持`);
      errorDetails.push({ field: `labels[${index}].family`, message: '客户端类型不受支持' });
      return;
    }
    if (seen.has(family)) {
      errors.push(`客户端类型「${family}」重复`);
      errorDetails.push({ field: `labels[${index}].family`, message: '客户端类型重复' });
      return;
    }
    const label = String(item.label || '').trim();
    if (!label) {
      errors.push('客户端名称不能为空');
      errorDetails.push({ field: `labels[${index}].label`, message: '名称不能为空' });
      return;
    }
    if (label.length > CLIENT_LABEL_MAX) {
      errors.push(`客户端名称不能超过 ${CLIENT_LABEL_MAX} 个字符`);
      errorDetails.push({
        field: `labels[${index}].label`,
        message: `名称不能超过 ${CLIENT_LABEL_MAX} 个字符`,
      });
      return;
    }
    seen.add(family);
    normalized.push({ family, label, confirmed: Boolean(item.confirmed) });
  });
  if (errors.length) {
    throw new HttpError(400, errors[0], {
      errors,
      errorDetails,
      field: errorDetails[0]?.field,
    });
  }
  setSetting(CLIENT_LABELS_KEY, JSON.stringify(normalized));
  return getClientLabels();
}

function normalizeDays(value) {
  const days = Number(value);
  if (!CLIENT_STATUS_DAYS.includes(days)) {
    throw new HttpError(400, 'days 只支持 7 或 30', { field: 'days' });
  }
  return days;
}

function statusClass(statusCode) {
  const code = Number(statusCode) || 0;
  if (code >= 200 && code < 400) return 'ok';
  if (code === 401 || code === 403) return 'auth';
  if (code > 0) return 'error';
  return 'unknown';
}

function queryClientStatusRows(cutoff) {
  const counts = db
    .prepare(
      `SELECT user_agent, COUNT(*) AS request_count, MAX(created_at) AS latest_at
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY user_agent`
    )
    .all(cutoff);
  const latest = db
    .prepare(
      `SELECT user_agent, status, created_at
         FROM (
           SELECT user_agent, status, created_at,
                  ROW_NUMBER() OVER (
                    PARTITION BY user_agent
                    ORDER BY created_at DESC, id DESC
                  ) AS rn
             FROM access_logs
            WHERE created_at >= ?
         )
        WHERE rn = 1`
    )
    .all(cutoff);
  const targets = db
    .prepare(
      `SELECT user_agent, target_type, COUNT(*) AS target_count
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY user_agent, target_type`
    )
    .all(cutoff);
  return { counts, latest, targets };
}

function indexUaLatestAndTargets(latest, targets) {
  const latestByUa = new Map(latest.map((item) => [item.user_agent, item]));
  const targetsByUa = new Map();
  for (const item of targets) {
    if (!targetsByUa.has(item.user_agent)) targetsByUa.set(item.user_agent, []);
    targetsByUa.get(item.user_agent).push(item);
  }
  return { latestByUa, targetsByUa };
}

function aggregateClientFamilies(counts, latestByUa, targetsByUa) {
  const aggregated = new Map();
  for (const row of counts) {
    const family = classifyClientFamily(row.user_agent);
    if (!aggregated.has(family)) {
      aggregated.set(family, {
        family,
        requestCount: 0,
        latestAt: '',
        lastStatus: 0,
        targetTypes: new Map(),
      });
    }
    const entry = aggregated.get(family);
    entry.requestCount += Number(row.request_count) || 0;
    const latestRow = latestByUa.get(row.user_agent);
    const latestAt = latestRow?.created_at || row.latest_at || '';
    if (latestAt > entry.latestAt) {
      entry.latestAt = latestAt;
      entry.lastStatus = Number(latestRow?.status) || 0;
    }
    for (const target of targetsByUa.get(row.user_agent) || []) {
      const type = String(target.target_type || '');
      if (!type) continue;
      entry.targetTypes.set(type, (entry.targetTypes.get(type) || 0) + Number(target.target_count));
    }
  }
  return aggregated;
}

function buildClientStatusEntries(aggregated) {
  const labels = new Map(getClientLabels().map((item) => [item.family, item]));
  return [...aggregated.values()]
    .map((item) => {
      const label = labels.get(item.family);
      const targetTypes = [...item.targetTypes.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, CLIENT_TARGET_TYPE_MAX)
        .map(([type, count]) => ({
          type,
          label: TARGET_TYPE_LABELS[type] || type,
          count,
        }));
      return {
        family: item.family,
        displayName: label?.label || familyLabel(item.family),
        confirmed: Boolean(label?.confirmed),
        requestCount: item.requestCount,
        latestAt: item.latestAt,
        lastStatus: item.lastStatus,
        statusClass: statusClass(item.lastStatus),
        targetTypes,
      };
    })
    .sort(
      (a, b) =>
        (b.latestAt || '').localeCompare(a.latestAt || '') ||
        b.requestCount - a.requestCount
    );
}

/**
 * 只读聚合访问日志：按 UA 家族汇总请求数、最近时间、最近状态与
 * 最多 5 个目标类型。返回值不含 IP、完整 UA 与查询串。
 */
export function getClientStatus({ days: rawDays = 7 } = {}) {
  const days = normalizeDays(rawDays);
  flushAccessLogs();
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  const { counts, latest, targets } = queryClientStatusRows(cutoff);
  const { latestByUa, targetsByUa } = indexUaLatestAndTargets(latest, targets);
  const aggregated = aggregateClientFamilies(counts, latestByUa, targetsByUa);
  const entries = buildClientStatusEntries(aggregated);

  return {
    days,
    updatedAt: new Date().toISOString(),
    totalRequests: entries.reduce((sum, item) => sum + item.requestCount, 0),
    entries,
  };
}

/* ------------------------------------------------------------------ */
/* 接入向导                                                            */
/* ------------------------------------------------------------------ */

function resolveEntity(type, id) {
  if (type === 'aggregate') {
    const aggregate = findAggregateById(id);
    if (!aggregate) throw new HttpError(404, '聚合配置不存在');
    return { entityType: 'aggregate', entity: aggregate };
  }
  if (type === 'resource') {
    const resource = findResourceById(id);
    if (!resource) throw new HttpError(404, '资源不存在');
    return { entityType: 'resource', entity: resource };
  }
  throw new HttpError(400, 'type 只支持 resource 或 aggregate', { field: 'type' });
}

function publicPathFor(entityType, entity) {
  if (entityType === 'aggregate') return aggregatePublicPath(entity);
  return resourcePublicPath(entity);
}

function guideKindFor(entityType, entity) {
  if (entityType === 'aggregate') return AGGREGATE_GUIDE_KIND[entity.kind] || '';
  return RESOURCE_GUIDE_KIND[entity.kind] || '';
}

function joinPublicUrl(baseUrl, path) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return `${base}${path || ''}`;
}

function withToken(url, token) {
  if (!token) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

function maskedPublicUrl(baseUrl, path, hasToken) {
  const url = joinPublicUrl(baseUrl, path);
  if (!hasToken) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=****`;
}

function legadoImportUrl(url) {
  return `legado://import/bookSource?src=${encodeURIComponent(url)}`;
}

/**
 * 可复制片段。传入的 url 不含 token，片段内部按需追加，避免调用方
 * 重复拼接；claude 走 ANTHROPIC_AUTH_TOKEN，不在 base URL 上带密钥。
 */
function buildSnippet(kind, url, token) {
  if (kind === 'legado') return legadoImportUrl(withToken(url, token));
  if (kind === 'claude') {
    const tokenLine = token ? `ANTHROPIC_AUTH_TOKEN=${token}` : 'ANTHROPIC_AUTH_TOKEN=<访问密钥>';
    return `ANTHROPIC_BASE_URL=${url}\n${tokenLine}`;
  }
  return withToken(url, token);
}

/**
 * 向导元数据：公开地址只做掩码，绝不下发 token；复制动作走独立接口。
 */
export function buildClientGuide({ type, id, baseUrl }) {
  const { entityType, entity } = resolveEntity(type, id);
  const kind = guideKindFor(entityType, entity);
  if (!kind) {
    throw new HttpError(400, '该对象没有可用的客户端接入方式');
  }
  const path = publicPathFor(entityType, entity);
  const tab = GUIDE_TABS[kind];
  const hasAccessToken = Boolean(entity.accessToken);
  const unavailableReason =
    entity.kind === 'ai_model'
      ? 'AI 模型资源不直接对外，请先创建 AI 聚合后再接入 Claude Code / CC Switch。'
      : entity.kind === 'raw'
        ? '通用文件没有对应的客户端接入方式。'
        : '';
  const available = Boolean(path) && !unavailableReason;
  const maskedUrl = available
    ? maskedPublicUrl(baseUrl, path, hasAccessToken)
    : '';
  return {
    entityType,
    entityId: Number(entity.id),
    entityKind: entity.kind,
    name: entity.name,
    enabled: Boolean(entity.enabled),
    available,
    notice: unavailableReason,
    clientType: kind,
    tabLabel: tab.label,
    scenario: tab.scenario,
    steps: tab.steps,
    publicPath: path,
    hasAccessToken,
    maskedUrl,
    snippetMasked: available
      ? buildSnippet(kind, joinPublicUrl(baseUrl, path), hasAccessToken ? '****' : '')
      : '',
  };
}

/**
 * 一次性复制：返回完整的公开链接 / token / 片段。调用方负责 no-store
 * 响应头且不得把返回值写入审计、日志或页面 DOM。
 */
export function copyClientGuideValue({ type, id, kind: copyKind, baseUrl }) {
  const { entityType, entity } = resolveEntity(type, id);
  const kind = guideKindFor(entityType, entity);
  if (!kind) throw new HttpError(400, '该对象没有可用的客户端接入方式');
  if (entity.kind === 'ai_model') {
    throw new HttpError(400, 'AI 模型资源请先聚合后再接入');
  }
  const path = publicPathFor(entityType, entity);
  if (!path) throw new HttpError(400, '该对象没有公开地址');
  if (!entity.enabled) throw new HttpError(400, '对象已停用，请先启用');
  const token = entity.accessToken || '';
  const fullUrl = joinPublicUrl(baseUrl, path);
  const value = String(copyKind || 'link');
  if (value === 'token') {
    if (!token) throw new HttpError(400, '该对象没有访问密钥');
    return { kind: 'token', value: token };
  }
  if (value === 'snippet') {
    return { kind: 'snippet', value: buildSnippet(kind, fullUrl, token) };
  }
  if (value === 'link' || value === 'url') {
    return { kind: 'link', value: withToken(fullUrl, token) };
  }
  throw new HttpError(400, 'kind 只支持 link / token / snippet', { field: 'kind' });
}

/* 仅测试使用：暴露 UA 家族顺序，避免测试依赖实现细节。 */
export function clientFamilyIds() {
  return [...CLIENT_FAMILY_IDS];
}
