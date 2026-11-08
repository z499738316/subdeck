import { api } from './api.js';
import {
  confirmDialog,
  escapeHtml,
  formatBytes,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';
import { cardSkeletonRow } from './card-shell.js';
import { publishBadgeHtml } from './subscription-state.js';

/*
 * 1.25.0 代理订阅合并页
 *
 * 列表与体检看板合并为一个页面：顶部紧凑汇总（计数/筛选/批量操作），
 * 下方单列订阅卡片同时承载订阅元信息、体检状态、流量/到期与全部操作。
 * 详情仍是右侧抽屉；体检设置改为当前页弹窗，保存后摘要就地更新。
 *
 * 数据来源两路合并：/api/subs 的订阅元信息优先，/api/subscription-checks
 * 的体检字段优先。本模块不读取、不渲染任何完整订阅 URL 或 token。
 */

let active = null;

export function unmountSubscriptionPage() {
  if (!active) return;
  active.destroy();
  active = null;
}

export function applySubscriptionPageSearch(keyword) {
  active?.setSearch(keyword || '');
}

export function updateSubscriptionPageSubscriptions(subscriptions, options = {}) {
  active?.setSubscriptions(subscriptions, options);
}

export async function reloadSubscriptionPage() {
  await active?.load({ silent: true });
}

export async function mountSubscriptionPage(grid, context = {}) {
  unmountSubscriptionPage();
  const controller = createController(grid, context);
  active = controller;
  await controller.load();
  return controller;
}

/* ------------------------------ 文案表 ------------------------------ */

/* 前端静态建议表：绝不拼接服务端原始异常文本，也不包含订阅地址。 */
function errorView(latest) {
  if (!latest || !latest.errorKind) return null;
  const kind = latest.errorKind;
  const code = String(latest.errorCode || '').toUpperCase();
  const http = Number(latest.httpStatus) || 0;
  if (kind === 'tls') {
    return {
      label: 'TLS 证书校验失败',
      advice: '证书不受信任或域名不匹配；改用受信任域名/证书，或联系订阅商。',
      detail:
        '可能是自签、证书链不完整、IP 直连 SAN 不匹配或 TLS 协议不兼容；不默认忽略证书错误。',
    };
  }
  if (kind === 'connect') {
    if (code === 'ECONNREFUSED') {
      return {
        label: '连接被拒绝',
        advice: '端口未放行或服务未监听；检查端口、防火墙与订阅商 IP 白名单。',
        detail: '若实际公开链接可用而只有体检失败，可能是探测路径差异；不会自动换 IP/UA 绕过。',
      };
    }
    if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
      return {
        label: '连接被重置',
        advice: '上游中断了连接；可能是出口 IP、UA 或连接数限制，联系订阅商确认。',
        detail: '不会自动更换出口 IP 或轮换 UA；请与订阅商核对来源限制。',
      };
    }
    if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ENETDOWN') {
      return {
        label: '网络不可达',
        advice: '当前网络无法到达该地址；检查地址、端口与上游白名单。',
        detail: '不会自动换 IP/UA 或代理绕过。',
      };
    }
    if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
      return {
        label: '连接超时',
        advice: '建立连接超时；检查网络与端口，稍后重试。',
        detail: '这是 TCP 连接阶段超时，区别于「10 秒内未收到响应头」的体检超时。',
      };
    }
    return {
      label: '连接失败',
      advice: '无法建立连接；检查端口、防火墙、地址与订阅商来源 IP 白名单。',
      detail: '不会自动换 IP/UA 或代理绕过。',
    };
  }
  if (kind === 'timeout') {
    return {
      label: '体检超时',
      advice: '10 秒内未收到响应头；上游可能较慢，稍后重试或联系订阅商。',
      detail: '不会自动连续重试；最近失败不会覆盖上次成功值。',
    };
  }
  if (kind === 'dns') {
    return {
      label: 'DNS 解析失败',
      advice: '域名无法解析；检查域名/DNS 或改用稳定地址。',
      detail: '不会修改生产 DNS/hosts。',
    };
  }
  if (kind === 'http_4xx') {
    if (http === 401) {
      return {
        label: 'HTTP 401 · 未授权',
        advice: 'token 可能失效；检查订阅地址是否完整，或重新获取订阅链接。',
        detail: '地址只显示 host，不显示 token。',
      };
    }
    if (http === 403) {
      return {
        label: 'HTTP 403 · 拒绝访问',
        advice: '可能是 UA、防盗链或 IP 白名单限制；可在编辑订阅中设置 UA，或联系订阅商。',
        detail: '不自动轮换 UA/IP 绕过。',
      };
    }
    if (http === 404) {
      return {
        label: 'HTTP 404 · 地址不存在',
        advice: 'token 或路径可能已重置；检查地址或重新获取订阅链接。',
        detail: '地址只显示 host，不显示 token。',
      };
    }
    if (http === 429) {
      return {
        label: 'HTTP 429 · 上游限频',
        advice: '上游限频；等待一段时间再试，避免反复刷新。',
        detail: '这与本地「5 分钟手动体检一次」的限频是两件事。',
      };
    }
    if (http === 451) {
      return {
        label: 'HTTP 451 · 区域限制',
        advice: '上游限制了当前地区；联系订阅商确认可用地区。',
        detail: '不会自动换 IP 绕过地区限制。',
      };
    }
    return {
      label: http ? `HTTP ${http} · 请求被拒` : 'HTTP 4xx · 请求被拒',
      advice: '上游拒绝了请求；检查地址、权限或联系订阅商。',
      detail: http ? `上游返回 HTTP ${http}。` : '',
    };
  }
  if (kind === 'http_5xx') {
    return {
      label: http ? `HTTP ${http} · 上游异常` : 'HTTP 5xx · 上游异常',
      advice: '订阅商或网关暂时故障；稍后重试或联系订阅商。',
      detail: '不归因为用户配置错误。',
    };
  }
  if (kind === 'redirects') {
    return {
      label: '重定向异常',
      advice: '跳转过多或缺少目标；改用最终地址，或让订阅商修正跳转。',
      detail: '不会绕过 SSRF 校验。',
    };
  }
  if (kind === 'blocked_private') {
    return {
      label: '地址被安全策略阻止',
      advice: '地址指向本机/内网或受保护网段；请改用公网可达地址。',
      detail: '这是本机安全策略，不是订阅商故障。',
    };
  }
  if (kind === 'invalid_url') {
    return {
      label: '订阅地址无效',
      advice: '地址格式不受支持或含账号密码；修正订阅地址后重试。',
      detail: '未发出外联请求。',
    };
  }
  if (kind === 'too_large') {
    return {
      label: '响应过大',
      advice: '上游返回内容超出体检上限；确认地址是否指向订阅文件。',
      detail: '体检只读取响应头，不下载正文。',
    };
  }
  if (kind === 'engine_unavailable') {
    return {
      label: '订阅引擎未就绪',
      advice: '暂时无法发起体检；历史结果仍可查看。',
      detail: '这是运行状态，不是上游错误。',
    };
  }
  if (kind === 'incomplete') {
    return {
      label: '体检未完成',
      advice: '请求被中断；稍后重试或查看最近记录。',
      detail: '未完成不会被当作正常。',
    };
  }
  if (kind === 'secret_unavailable') {
    return {
      label: '配置读取失败',
      advice: '无法读取订阅配置；检查服务状态后重试。',
      detail: '这是运行状态，不是上游错误。',
    };
  }
  return null;
}

function triggerLabel(value) {
  if (value === 'auto') return '自动';
  if (value === 'all') return '全部';
  return '手动';
}

function fmtDuration(seconds) {
  const value = Math.max(0, Math.ceil(Number(seconds) || 0));
  const mins = Math.floor(value / 60);
  const secs = value % 60;
  if (mins <= 0) return `${secs} 秒`;
  return `${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
}

function countdownText(iso, fallback) {
  const until = Date.parse(iso);
  if (!Number.isFinite(until)) return fallback;
  const remain = until - Date.now();
  if (remain <= 0) return fallback;
  return `${fmtDuration(remain / 1000)}后可体检`;
}

function formatTraffic(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '—';
  return formatBytes(number);
}

function formatDate(value) {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return '';
  // subscription-userinfo 的 expire 是秒级时间戳；同时兼容毫秒。
  const date = new Date(raw < 1e12 ? raw * 1000 : raw);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function absoluteTime(iso) {
  return formatDateTime(iso) || '—';
}

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') {
    return window.CSS.escape(String(value));
  }
  return String(value).replace(/"/g, '\\"');
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/* ------------------------------ 状态 pill ------------------------------ */

/* 卡片与轮询共用同一渲染函数，保证图标+文字不会因局部刷新丢失。 */
const renderStatusPill = (tone, iconName, text, spin = false) =>
  `<span class="status-pill${tone ? ` ${tone}` : ''}">${icon(iconName, 13, spin ? 'sub-spin' : '')}${escapeHtml(text)}</span>`;

const RUN_STATUS_PILLS = {
  pending: { tone: 'pending', icon: 'clock', text: '排队中' },
  running: { tone: 'pending', icon: 'refresh', text: '体检中', spin: true },
  ok: { tone: 'on', icon: 'check', text: '正常' },
  failed: { tone: 'bad', icon: 'x', text: '失败' },
  incomplete: { tone: 'pending', icon: 'alert', text: '未完成' },
  skipped: { tone: '', icon: 'info', text: '已跳过' },
};

/* 全部体检轮询只拿到运行状态，不能伪造完整 item；这里按状态映射渲染 pill。 */
export function runStatusPillHtml(status) {
  const def = RUN_STATUS_PILLS[status] || { tone: '', icon: 'info', text: '未知' };
  return renderStatusPill(def.tone, def.icon, def.text, Boolean(def.spin));
}

/* ------------------------------ 控制器 ------------------------------ */

function createController(grid, context) {
  let data = null;
  let subscriptions = Array.isArray(context.subscriptions) ? context.subscriptions : [];
  let substoreLoaded = Boolean(context.substoreLoaded);
  let substoreError = String(context.substoreError || '');
  let checksError = '';
  let loading = true;
  let search = String(context.search || '');
  let filter = 'all';
  let destroyed = false;
  let countdownTimer = null;
  let pollTimer = null;
  let detailModal = null;
  let detailName = '';
  let detailData = null;
  let restoreFocusName = '';

  const fail = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const engineReady = () => data?.engineReady !== false;
  const healthReadable = () => !checksError;

  /* ---------------------- 数据合并与筛选 ---------------------- */

  const mergedEntries = () => {
    const metaMap = new Map(subscriptions.map((entry) => [entry.name, entry]));
    const checkMap = new Map(
      (Array.isArray(data?.items) ? data.items : []).map((entry) => [entry.name, entry])
    );
    const names = [...new Set([...metaMap.keys(), ...checkMap.keys()])];
    return names.map((name) => {
      const meta = metaMap.get(name);
      const item = checkMap.get(name) || null;
      return {
        name,
        displayName: meta?.displayName || item?.displayName || name,
        remark: meta?.remark || item?.remark || '',
        host: meta?.host || item?.host || '',
        source: meta?.source || item?.source || 'remote',
        enabled: meta ? meta.enabled !== false : item?.enabled !== false,
        tag: Array.isArray(meta?.tag) ? meta.tag : [],
        processCount: Number(meta?.processCount) || 0,
        multiAddress: Boolean(item?.multiAddress),
        item,
        hasMeta: Boolean(meta),
      };
    });
  };

  const isLocal = (entry) => entry.source === 'local' || entry.item?.status === 'local';

  const canManage = (entry) =>
    entry.hasMeta &&
    engineReady() &&
    !(substoreError && !substoreLoaded);

  const matchesFilter = (entry) => {
    const item = entry.item;
    if (filter === 'all') return true;
    if (!item) return false;
    if (filter === 'ok') return item.status === 'ok' && !item.configChanged;
    if (filter === 'failed') return item.checkState === 'failed';
    if (filter === 'flow') return Boolean(item.attention?.flowHit);
    if (filter === 'expire') return Boolean(item.attention?.expireHit);
    if (filter === 'never') return item.checkState === 'never';
    return true;
  };

  const matchesSearch = (entry) => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return true;
    return [entry.name, entry.displayName, entry.remark, entry.host, ...entry.tag]
      .join(' ')
      .toLowerCase()
      .includes(keyword);
  };

  const visibleEntries = () =>
    mergedEntries().filter((entry) => matchesFilter(entry) && matchesSearch(entry));

  const summaryOf = (entries) => {
    const summary = {
      total: entries.length,
      ok: 0,
      failed: 0,
      flowWarn: 0,
      expireWarn: 0,
      never: 0,
      local: 0,
      configChanged: 0,
      running: 0,
    };
    for (const entry of entries) {
      const item = entry.item;
      if (!item) continue;
      if (isLocal(entry)) summary.local += 1;
      else if (item.status === 'ok' && !item.configChanged) summary.ok += 1;
      if (item.checkState === 'failed') summary.failed += 1;
      if (item.attention?.flowHit) summary.flowWarn += 1;
      if (item.attention?.expireHit) summary.expireWarn += 1;
      if (item.checkState === 'never') summary.never += 1;
      if (item.checkState === 'config_changed') summary.configChanged += 1;
      if (item.running || item.checkState === 'running') summary.running += 1;
    }
    return summary;
  };

  /* ---------------------- 小部件 ---------------------- */

  const healthPill = (item, entry) => {
    if (entry && isLocal(entry)) {
      return renderStatusPill('', 'file', '本地');
    }
    if (!item) {
      return checksError && !isLocal(entry)
        ? renderStatusPill('warn', 'alert', '结果不可读')
        : renderStatusPill('', 'info', '未知');
    }
    if (item.running || item.checkState === 'running') {
      return renderStatusPill('pending', 'refresh', '体检中', true);
    }
    if (item.checkState === 'failed' || item.status === 'failed') {
      return renderStatusPill('bad', 'x', '失败');
    }
    if (item.checkState === 'config_changed') {
      return renderStatusPill('warn', 'alert', '配置已变更');
    }
    if (item.checkState === 'unknown' || item.status === 'unknown') {
      return renderStatusPill('warn', 'alert', '未完成');
    }
    if (entry && isLocal(entry)) {
      return renderStatusPill('', 'file', '本地');
    }
    if (item.checkState === 'never') {
      return renderStatusPill('', 'clock', '未体检');
    }
    if (item.status === 'ok') {
      return renderStatusPill('on', 'check', '正常');
    }
    return renderStatusPill('pending', 'info', '未知');
  };

  const attentionHtml = (item) => {
    const reasons = item?.attention?.reasons || [];
    if (!reasons.length) return '';
    return reasons
      .map((reason) => `<span class="mini-badge warn-badge">${escapeHtml(reason)}</span>`)
      .join('');
  };

  const runButtonHtml = (entry) => {
    const item = entry.item;
    if (isLocal(entry)) return '';
    const disabledBase =
      !item ||
      !healthReadable() ||
      !engineReady() ||
      Boolean(data?.activeRun && !data.activeRun.finished);
    const running = Boolean(item?.running || item?.checkState === 'running');
    const limited = Boolean(item?.rateLimit?.limited);
    let label = '体检';
    let title = '立即体检';
    let attrs = '';
    if (!item) {
      title = '体检结果读取失败，暂时无法发起体检';
    } else if (!healthReadable()) {
      title = '体检结果读取失败，暂时无法发起体检';
    } else if (!engineReady()) {
      title = '订阅引擎未就绪，无法发起体检';
    } else if (running) {
      label = '体检中…';
      title = '正在体检';
    } else if (limited) {
      label = countdownText(item.rateLimit.nextAllowedAt, '稍后可体检');
      title = '5 分钟内只能手动体检一次';
      attrs = ` data-countdown-until="${escapeHtml(item.rateLimit.nextAllowedAt)}" data-countdown-kind="run"`;
    } else if (entry.enabled === false) {
      title = '该订阅已停用，仍可手动体检；不参与全部体检';
    }
    return `<button type="button" class="btn ghost small check-run-btn sub-run-btn" data-check-run="${escapeHtml(entry.name)}"${attrs}
      ${disabledBase || running || limited ? 'disabled' : ''} title="${escapeHtml(title)}">${icon('refresh', 14)}<span data-countdown-label>${escapeHtml(label)}</span></button>`;
  };

  const detailButtonHtml = (entry) => {
    const disabled = !isLocal(entry) && (!entry.item || !healthReadable());
    const title = disabled
      ? '体检结果读取失败，暂时无法查看详情'
      : isLocal(entry)
        ? '查看本地内容说明'
        : '查看体检详情与最近 10 次记录';
    return `<button type="button" class="btn small" data-check-detail="${escapeHtml(entry.name)}" ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}">详情</button>`;
  };

  const healthRetryHtml = (entry) => {
    if (entry.item || !checksError || isLocal(entry)) return '';
    return `<button type="button" class="btn ghost small" data-sub-checks-retry title="重新读取体检结果">${icon('refresh', 14)}重试</button>`;
  };

  const staleSuffix = (item, sourceAt) => {
    if (!sourceAt) return '';
    return `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(sourceAt))}）</small>`;
  };

  const trafficHtml = (entry) => {
    const item = entry.item;
    if (item?.noFlow) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">已关闭流量查询</strong></div>`;
    }
    if (!item) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">—</strong></div>`;
    }
    const traffic = item.traffic || {};
    const staleAt = traffic.stale || item.configChanged ? traffic.sourceAt : '';
    if (!traffic.present && traffic.used === null && traffic.total === null) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">上游未提供</strong>${staleSuffix(item, staleAt)}</div>`;
    }
    const percent = traffic.percent;
    const percentText = percent === null || percent === undefined ? '—' : `${percent.toFixed(1)}%`;
    const usedText = formatTraffic(traffic.used);
    const totalText =
      traffic.total === null || traffic.total === undefined ? '—' : formatTraffic(traffic.total);
    if (percent === null || percent === undefined) {
      return `<div class="check-stat"><span>流量</span><strong>已用 ${usedText} / ${totalText}</strong><small class="check-muted">总量未知，无法计算百分比</small>${staleSuffix(item, staleAt)}</div>`;
    }
    const threshold = Number(data?.settings?.flowThreshold) || 80;
    const tone = percent >= 100 ? 'danger' : percent >= threshold ? 'warn' : 'ok';
    return `
      <div class="check-stat">
        <span>流量 <b class="check-percent">${percentText}</b></span>
        <div class="logs-meter check-flow-meter ${tone}"><i style="width:${Math.min(100, Math.max(0, percent))}%"></i></div>
        <small>${usedText} / ${totalText}</small>
        ${staleSuffix(item, staleAt)}
      </div>`;
  };

  const expireHtml = (entry) => {
    const item = entry.item;
    if (item?.noFlow) {
      return `<div class="check-stat"><span>到期</span><strong class="check-muted">已关闭流量查询</strong></div>`;
    }
    if (!item) {
      return `<div class="check-stat"><span>到期</span><strong class="check-muted">—</strong></div>`;
    }
    const expire = item.expire || {};
    let text = '上游未提供';
    if (expire.known && expire.noExpiry) text = '无到期时间';
    else if (expire.expired) text = '已到期';
    else if (expire.known && expire.daysLeft === 0) text = '今天到期';
    else if (expire.known) text = `${formatDate(expire.value)} · 剩 ${expire.daysLeft} 天`;
    const staleAt = expire.stale || item.configChanged ? expire.sourceAt : '';
    return `<div class="check-stat"><span>到期</span><strong class="${expire.expired ? 'error-text' : ''}">${escapeHtml(text)}</strong>${staleSuffix(item, staleAt)}</div>`;
  };

  const thresholdHtml = (entry) => {
    const item = entry.item;
    const flow = Number(data?.settings?.flowThreshold) || 80;
    const days = Number(data?.settings?.expireDays) || 7;
    if (!item) {
      return `<div class="check-stat sub-threshold"><span>阈值</span><strong class="check-muted">—</strong><small class="check-muted">体检结果不可读</small></div>`;
    }
    if (isLocal(entry) || item.noFlow) {
      return `<div class="check-stat sub-threshold"><span>阈值</span><strong class="check-muted">—</strong></div>`;
    }
    const hint = item?.configChanged
      ? '<small class="check-muted">旧结果不参与阈值判断</small>'
      : item?.attention?.reasons?.length
        ? `<small class="check-muted">${escapeHtml(item.attention.reasons.join('；'))}</small>`
        : '<small class="check-muted">当前未命中</small>';
    return `<div class="check-stat sub-threshold"><span>阈值</span><strong>${flow}% / ${days} 天</strong>${hint}</div>`;
  };

  const compactTrafficHtml = (entry, item, latest, staleMark, staleTitle) => {
    const threshold = Number(data?.settings?.flowThreshold) || 80;
    if (item?.noFlow) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">已关闭查询</strong><small>—</small></div>`;
    }
    if (!item) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">—</strong><small>结果不可读</small></div>`;
    }
    const traffic = item.traffic || {};
    if (!traffic.present && traffic.used === null && traffic.total === null) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">上游未提供</strong><small>${staleMark}</small></div>`;
    }
    const usedText = formatTraffic(traffic.used);
    const totalText =
      traffic.total === null || traffic.total === undefined ? '—' : formatTraffic(traffic.total);
    if (traffic.percent === null || traffic.percent === undefined) {
      return `<div class="check-stat"><span>流量</span><strong title="${escapeHtml(staleTitle)}">${usedText} / ${totalText}${staleMark}</strong><small>总量未知</small></div>`;
    }
    const percent = Number(traffic.percent);
    const tone = percent >= 100 ? 'error-text' : percent >= threshold ? 'is-warn' : '';
    return `<div class="check-stat">
      <span>流量 <b class="check-percent ${tone}" title="${escapeHtml(staleTitle)}">${percent.toFixed(1)}%${staleMark}</b></span>
      <strong>${usedText} / ${totalText}</strong>
      <small>阈值 ${threshold}%</small>
    </div>`;
  };

  const compactExpireHtml = (entry, item, staleMark, staleTitle) => {
    const threshold = Number(data?.settings?.expireDays) || 7;
    if (item?.noFlow) {
      return `<div class="check-stat"><span>到期</span><strong class="check-muted">已关闭查询</strong><small>—</small></div>`;
    }
    if (!item) {
      return `<div class="check-stat"><span>到期</span><strong class="check-muted">—</strong><small>结果不可读</small></div>`;
    }
    const expire = item.expire || {};
    if (expire.known && expire.noExpiry) {
      return `<div class="check-stat"><span>到期</span><strong>无到期时间</strong><small>${staleMark}</small></div>`;
    }
    if (expire.expired) {
      return `<div class="check-stat sub-stat-warn"><span>到期</span><strong class="error-text" title="${escapeHtml(staleTitle)}">已到期${staleMark}</strong><small>${expire.value ? escapeHtml(formatDate(expire.value)) : '阈值 ' + threshold + ' 天'}</small></div>`;
    }
    if (expire.known && Number(expire.daysLeft) === 0) {
      return `<div class="check-stat sub-stat-warn"><span>到期</span><strong class="is-warn" title="${escapeHtml(staleTitle)}">今天到期${staleMark}</strong><small>${expire.value ? escapeHtml(formatDate(expire.value)) : '阈值 ' + threshold + ' 天'}</small></div>`;
    }
    if (expire.known) {
      const hit = Number(expire.daysLeft) <= threshold;
      return `<div class="check-stat ${hit ? 'sub-stat-warn' : ''}"><span>到期</span><strong class="${hit ? 'is-warn' : ''}" title="${escapeHtml(staleTitle)}">剩 ${Number(expire.daysLeft)} 天${staleMark}</strong><small>${expire.value ? escapeHtml(formatDate(expire.value)) : '—'} · 阈值 ${threshold} 天</small></div>`;
    }
    return `<div class="check-stat"><span>到期</span><strong class="check-muted">上游未提供</strong><small>${staleMark}</small></div>`;
  };

  const compactResponseHtml = (item, latest, staleMark, staleTitle) => {
    const ttfb = item?.ttfb?.recent;
    const ttfbText = ttfb === null || ttfb === undefined ? '—' : `${ttfb} ms${staleMark}`;
    const httpText = latest?.httpStatus ? `HTTP ${latest.httpStatus}` : 'HTTP —';
    return `<div class="check-stat"><span>响应</span><strong title="${escapeHtml(staleTitle)}">${escapeHtml(ttfbText)}</strong><small>${escapeHtml(httpText)}</small></div>`;
  };

  const cardHtml = (entry) => {
    const item = entry.item;
    const latest = item?.latest || null;
    const local = isLocal(entry);
    const failed =
      !local && (Boolean(item?.checkState === 'failed') || item?.latest?.status === 'failed');
    const incomplete =
      !local && !failed && (item?.checkState === 'unknown' || item?.latest?.status === 'unknown');
    const busy = Boolean(item?.running || item?.checkState === 'running');
    const err = failed ? errorView(latest) : null;
    const manage = canManage(entry);
    const nameAttr = escapeHtml(entry.name);
    const displayName = entry.displayName || entry.name;
    const tags = entry.tag.slice(0, 2);
    const moreTags = entry.tag.length - tags.length;
    const staleMark = (failed || item?.configChanged) && item?.lastSuccessAt ? '（旧）' : '';
    const staleTitle = staleMark
      ? `上次成功值：${absoluteTime(item.lastSuccessAt)}`
      : latest?.checkedAt
        ? `最近体检：${absoluteTime(latest.checkedAt)}`
        : '尚未体检';

    const metaBits = [];
    if (entry.host) {
      metaBits.push(
        `<span class="sub-host" title="${escapeHtml(entry.host)}">${escapeHtml(entry.host)}</span>`
      );
    }
    if (entry.processCount) metaBits.push(`<span>${entry.processCount} 个处理器</span>`);
    if (entry.noCache) metaBits.push('<span>不缓存</span>');
    if (entry.noFlow) metaBits.push('<span>不查询流量</span>');
    if (!metaBits.length) metaBits.push(`<span>${local ? '本地内容' : '远程订阅'}</span>`);

    const badgeBits = [
      local
        ? `<span class="mini-badge source-badge custom">${icon('edit', 11)}本地</span>`
        : `<span class="mini-badge source-badge remote">${icon('globe', 11)}远程</span>`,
      ...tags.map((tag) => `<span class="mini-badge">${escapeHtml(tag)}</span>`),
      moreTags > 0
        ? `<span class="mini-badge" title="${escapeHtml(entry.tag.join('、'))}">+${moreTags}</span>`
        : '',
    ];

    const lastText = latest?.checkedAt
      ? `${timeAgo(latest.checkedAt)}${staleMark}`
      : local
        ? '本地内容'
        : item
          ? '尚未体检'
          : checksError
            ? '结果不可读'
            : '尚未体检';
    const lastTitle = latest?.checkedAt
      ? `${absoluteTime(latest.checkedAt)}${staleMark ? ' · 非当前配置' : ''}`
      : '尚未体检';

    const flags = attentionHtml(item);

    const toggle = manage
      ? `<button type="button" class="status-btn ${entry.enabled ? '' : 'off'}" data-toggle-subscription="${nameAttr}"
          aria-pressed="${entry.enabled ? 'true' : 'false'}"
          title="${entry.enabled ? '点击停用；停用后不参与聚合，但仍可手动体检' : '点击启用'}"><i></i>${entry.enabled ? '已启用' : '已停用'}</button>`
      : '';
    const linkButton = entry.hasMeta
      ? `<button type="button" class="icon-btn" data-sub-link="${nameAttr}" title="订阅链接" aria-label="打开订阅「${escapeHtml(displayName)}」的订阅链接">${icon('link', 15)}</button>`
      : '';

    const noticeBits = [];
    if (item?.configChanged) noticeBits.push('配置已变更 · 旧值仅参考');
    else if (incomplete) noticeBits.push('最近一次体检未完成，结果仅供参考');
    if (entry.enabled === false) noticeBits.push('已停用 · 不参与全部体检');
    if (local) noticeBits.push('本地内容，无上游可体检');
    if (entry.multiAddress) noticeBits.push('多地址 · 仅检测首个地址');

    const footActions = `${runButtonHtml(entry)}${detailButtonHtml(entry)}${healthRetryHtml(entry)}`;
    const publish = typeof context.publishState === 'function' ? context.publishState(entry) : null;
    const errorId = `sub-error-${encodeURIComponent(entry.name)}`;

    return `
      <article class="resource-card sub-card sub-card-compact ${failed ? 'is-failed' : ''} ${item?.configChanged ? 'is-stale' : ''} ${local ? 'is-local' : ''} ${entry.enabled === false ? 'is-disabled' : ''} ${busy ? 'is-running' : ''} ${manage ? '' : 'is-readonly'}"
        data-sub-card-name="${nameAttr}" data-sub-card-editable="${manage ? '1' : '0'}"
        ${manage ? `role="link" tabindex="0" aria-label="编辑代理订阅：${escapeHtml(displayName)}"` : ''} ${busy ? 'aria-busy="true"' : ''}>
        <div class="card-top">
          <span class="kind-chip kind-mihomo">${icon('globe', 14)}代理订阅</span>
          ${linkButton ? `<div class="card-top-actions sub-head-actions">${linkButton}</div>` : ''}
        </div>
        <h3 class="card-title" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</h3>
        <div class="card-path" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</div>
        <p class="card-desc">${escapeHtml(entry.remark || (local ? '本地维护的节点内容' : '远程订阅地址'))}</p>
        <div class="card-meta sub-meta-line">${metaBits.join('<span class="meta-dot">·</span>')}</div>
        <div class="card-extension">
          <div class="sub-health-line">
            ${healthPill(item, entry)}
            <span class="check-time" title="${escapeHtml(lastTitle)}">${escapeHtml(lastText)}</span>
          </div>
          <div class="sub-flag-line">${flags}</div>
          <div class="check-stats sub-stats">
            ${compactTrafficHtml(entry, item, latest, staleMark, staleTitle)}
            ${compactExpireHtml(entry, item, staleMark, staleTitle)}
            ${compactResponseHtml(item, latest, staleMark, staleTitle)}
          </div>
          ${
            failed
              ? `<p class="sub-error-line" title="${escapeHtml(err?.advice || '体检请求失败；打开详情查看最近记录，或稍后重试。')}">
                  <strong>${icon('alert', 13)}${escapeHtml(err?.label || '请求失败')}</strong> · ${escapeHtml(err?.advice || '体检请求失败；打开详情查看最近记录，或稍后重试。')}
                </p>
                <button type="button" class="link-btn sub-error-toggle" data-sub-error-toggle="${nameAttr}" aria-controls="${errorId}" aria-expanded="false">查看原因</button>
                <p class="sub-error-detail" id="${errorId}" data-sub-error-detail="${nameAttr}" hidden>${escapeHtml(err?.advice || '体检请求失败；打开详情查看最近记录，或稍后重试。')}</p>`
              : ''
          }
          ${noticeBits.length ? `<p class="sub-notice-line">${escapeHtml(noticeBits.join(' · '))}</p>` : ''}
        </div>
        <div class="card-foot sub-card-foot">
          <span class="card-foot-left">${toggle}</span>
          <div class="card-foot-right">
            <span class="card-ops sub-foot-actions">${footActions}</span>
            <span class="card-badges">
              ${publishBadgeHtml(publish)}
              ${badgeBits.join('')}
            </span>
            ${manage ? `<span class="card-edit">编辑 ${icon('arrowRight', 13)}</span>` : ''}
          </div>
        </div>
      </article>`;
  };

  /* ---------------------- 汇总与卡片列表 ---------------------- */

  const summaryChipsHtml = (summary) => {
    const dash = checksError ? '—' : null;
    const total = summary.total;
    const defs = [
      { key: 'all', label: '总数', value: total },
      { key: 'ok', label: '正常', value: dash ?? summary.ok, tone: 'ok' },
      { key: 'failed', label: '失败', value: dash ?? summary.failed, tone: 'bad' },
      { key: 'flow', label: '流量预警', value: dash ?? summary.flowWarn, tone: 'warn' },
      { key: 'expire', label: '即将到期', value: dash ?? summary.expireWarn, tone: 'warn' },
      { key: 'never', label: '未体检', value: dash ?? summary.never },
    ];
    return `<div class="sub-summary-chips" role="group" aria-label="按体检状态筛选">
      ${defs
        .map((chip) => {
          const active = filter === chip.key;
          const disabled = total === 0 || (chip.key !== 'all' && Boolean(checksError));
          const value = chip.value === '—' ? '—' : Number(chip.value) || 0;
          const labelText = `${active && chip.key !== 'all' ? '✓ ' : ''}${chip.label}`;
          return `<button type="button" class="sub-chip ${chip.tone || ''} ${active ? 'active' : ''}"
            data-sub-chip="${chip.key}" aria-pressed="${active}"
            aria-label="${chip.key === 'all' ? `显示全部，共 ${total} 条` : `筛选${chip.label}，${value === '—' ? '结果不可读' : `${value} 条`}`}"
            ${disabled ? 'disabled' : ''}>
            <strong>${value}</strong><small>${escapeHtml(labelText)}</small>
          </button>`;
        })
        .join('')}
    </div>`;
  };

  const failureSummaryHtml = (entries) => {
    if (!healthReadable()) return '';
    const failed = entries.filter((entry) => entry.item?.checkState === 'failed');
    if (!failed.length) return '';
    const groups = new Map();
    for (const entry of failed) {
      const label = errorView(entry.item?.latest)?.label || '请求失败';
      groups.set(label, (groups.get(label) || 0) + 1);
    }
    const pairs = [...groups.entries()];
    const shown = pairs.slice(0, 2).map(([label, count]) => `${label} ${count}`);
    if (pairs.length > 2) shown.push(`等 ${pairs.length} 类`);
    const remote = entries.filter((entry) => !isLocal(entry)).length;
    const allFailed = failed.length === remote && remote > 0;
    const title = allFailed
      ? `全部失败（${failed.length} 条）：${shown.join('、')}。`
      : `当前 ${failed.length} 条失败：${shown.join('、')}。`;
    return `<div class="grid-note ${allFailed ? 'error' : ''}" role="status">
      <span class="grid-note-icon">${icon('alert', 16)}</span>
      <span class="grid-note-text"><strong>${escapeHtml(title)}</strong><small>失败项保留上次成功值；可打开详情查看类别与建议。</small></span>
      <button type="button" class="btn small ghost" data-sub-show-failed>查看失败项</button>
    </div>`;
  };

  const noticesHtml = (entries) => {
    const notes = [];
    if (!engineReady()) {
      notes.push(`<div class="grid-note error" role="status">
        <span class="grid-note-icon">${icon('alert', 17)}</span>
        <span class="grid-note-text"><strong>订阅引擎未就绪，无法发起体检</strong><small>历史体检结果仍可查看；编辑/删除暂不可用。</small></span>
        <button type="button" class="btn small ghost" data-sub-list-retry>重试</button>
      </div>`);
    }
    if (checksError) {
      notes.push(`<div class="grid-note error" role="status">
        <span class="grid-note-icon">${icon('alert', 17)}</span>
        <span class="grid-note-text"><strong>体检结果读取失败，订阅仍可编辑</strong><small>${escapeHtml(checksError)}</small></span>
        <button type="button" class="btn small ghost" data-sub-checks-retry>重试</button>
      </div>`);
    }
    if (substoreError && !substoreLoaded) {
      notes.push(`<div class="grid-note error" role="status">
        <span class="grid-note-icon">${icon('alert', 17)}</span>
        <span class="grid-note-text"><strong>订阅列表读取失败，正在显示历史体检结果</strong><small>${escapeHtml(substoreError)}</small></span>
        <button type="button" class="btn small ghost" data-sub-list-retry>重试</button>
      </div>`);
    }
    notes.push(failureSummaryHtml(entries));
    const remoteChecked = entries.some(
      (entry) => !isLocal(entry) && entry.item?.latest?.checkedAt
    );
    const remotes = entries.filter((entry) => !isLocal(entry)).length;
    if (healthReadable() && remotes > 0 && !remoteChecked) {
      notes.push(`<div class="grid-note" role="status">
        <span class="grid-note-icon">${icon('info', 17)}</span>
        <span class="grid-note-text"><strong>还没有体检记录，点「全部体检」开始</strong><small>也可以打开某条订阅的详情单条体检。</small></span>
      </div>`);
    }
    return notes.filter(Boolean).join('');
  };

  const overviewHtml = (entries, visible) => {
    const summary = summaryOf(entries);
    const filterActive = filter !== 'all' || Boolean(search.trim());
    const lastCheckedAt =
      data?.lastCheckedAt ||
      entries
        .map((entry) => entry.item?.latest?.checkedAt || '')
        .sort()
        .pop() ||
      '';
    const auto = data?.auto;
    const autoText = auto
      ? auto.enabled
        ? `自动体检已开启 · 每 ${auto.intervalHours} 小时${auto.nextRunAt ? ` · 下次 ${formatDateTime(auto.nextRunAt)}` : ''}`
        : '自动体检已关闭'
      : '自动体检 —';
    const eligible = entries.filter(
      (entry) => !isLocal(entry) && entry.enabled !== false
    ).length;
    return `<section class="panel sub-overview" id="sub-overview" aria-labelledby="sub-overview-title">
      <div class="panel-head">
        <div class="panel-icon">${icon('shield', 18)}</div>
        <div class="panel-heading">
          <h2 id="sub-overview-title">代理订阅</h2>
          <p>检查订阅能否拉取、流量与到期；不检测节点可用性。</p>
        </div>
        <div class="sub-overview-actions">
          <button type="button" class="btn primary" data-run-all title="${eligible ? '仅覆盖启用中的远程订阅；本地/停用不参与' : '没有可体检的启用中远程订阅'}"
            ${eligible === 0 || !engineReady() || Boolean(data?.activeRun && !data.activeRun.finished) ? 'disabled' : ''}>
            ${icon('refresh', 15)}<span data-run-all-label>全部体检</span>
          </button>
          <button type="button" class="btn ghost" data-check-settings>${icon('settings', 15)}体检设置</button>
        </div>
      </div>
      <div class="sub-overview-body">
        ${summaryChipsHtml(summary)}
        <div class="sub-meta">
          <span class="check-time">${lastCheckedAt ? `上次体检 <time datetime="${escapeHtml(lastCheckedAt)}" title="${escapeHtml(absoluteTime(lastCheckedAt))}">${escapeHtml(timeAgo(lastCheckedAt))}</time><span class="sub-meta-abs">${escapeHtml(formatDateTime(lastCheckedAt))}</span>` : '上次体检 —'}</span>
          <span class="sub-meta-sep">·</span>
          <span>${escapeHtml(autoText)}</span>
          <span class="sub-secondary-counts">本地 ${summary.local} · 配置已变更 ${summary.configChanged}${summary.running ? ` · 体检中 ${summary.running}` : ''}</span>
          ${
            filterActive
              ? `<span class="sub-filter-count">筛选结果 ${visible.length} 条 / 总 ${summary.total} 条
                  <button type="button" class="sub-clear-filter" data-sub-clear-filter>清除</button></span>`
              : ''
          }
        </div>
        <div class="sub-run-progress" role="status" aria-live="polite"></div>
        ${noticesHtml(entries)}
        <p class="sub-disclaimer check-disclaimer">正常只代表订阅地址可拉取，不代表节点可用；只读取响应头，不下载订阅内容。</p>
      </div>
    </section>`;
  };

  const emptyListHtml = (entries, visible) => {
    if (!entries.length) {
      if (loading && !data) {
        return `<div class="empty"><div class="empty-icon">${icon('refresh', 26)}</div><h2>正在读取代理订阅…</h2><p>首次进入会读取订阅列表与历史体检记录。</p></div>`;
      }
      const canCreate = substoreLoaded && !substoreError && engineReady();
      return `<div class="empty">
        <div class="empty-icon">${icon('globe', 26)}</div>
        <h2>还没有代理订阅</h2>
        <p>添加第一个远程订阅，或直接粘贴本地节点内容。代理订阅可以被聚合配置引用并发布。</p>
        <div class="empty-actions">
          ${canCreate ? `<button type="button" class="btn primary" data-sub-empty-create>${icon('plus', 16)}新建代理订阅</button>` : `<button type="button" class="btn primary" data-sub-list-retry>${icon('refresh', 16)}重试</button>`}
        </div>
      </div>`;
    }
    return `<div class="empty">
      <div class="empty-icon">${icon('search', 26)}</div>
      <h2>没有符合条件的订阅</h2>
      <p>换个关键词或清除筛选试试。</p>
      <div class="empty-actions"><button type="button" class="btn ghost" data-sub-clear-filter>清除搜索和筛选</button></div>
    </div>`;
  };

  const skeletonHtml = () => `
    <section class="panel sub-overview"><div class="check-skeleton"></div></section>
    ${cardSkeletonRow(3, 'sub-card-skeleton')}`;

  const errorEmptyHtml = () => `
    <div class="empty">
      <div class="empty-icon">${icon('alert', 26)}</div>
      <h2>无法读取代理订阅</h2>
      <p>${escapeHtml(checksError || substoreError || '请稍后重试。')}</p>
      <div class="empty-actions"><button type="button" class="btn primary" data-sub-list-retry>${icon('refresh', 16)}重试</button></div>
    </div>`;

  const pageHtml = () => {
    const entries = mergedEntries();
    const visible = visibleEntries();
    return `${overviewHtml(entries, visible)}
      ${visible.length ? visible.map(cardHtml).join('') : emptyListHtml(entries, visible)}`;
  };

  const render = () => {
    if (destroyed || !grid.isConnected) return;
    if (loading && !data) {
      grid.innerHTML = skeletonHtml();
      return;
    }
    if (!data && checksError && !subscriptions.length) {
      grid.innerHTML = errorEmptyHtml();
      return;
    }
    // 订阅元信息未就绪时不渲染「只有体检结果」的半成品卡片：
    // 该中间态缺少启停/编辑/链接，等元信息到达会整体重绘，造成闪烁与误读。
    // 订阅列表读取失败时仍回退展示历史体检结果（顶部已有错误提示）。
    if (!substoreLoaded && !substoreError && !subscriptions.length) {
      grid.innerHTML = skeletonHtml();
      return;
    }
    grid.innerHTML = pageHtml();
    paintRunProgress();
  };

  /* ---------------------- 运行进度与倒计时 ---------------------- */

  const runProgressHtml = () => {
    const run = data?.activeRun;
    if (!run) return '';
    const elapsed = Math.max(0, Math.round((Date.now() - Date.parse(run.startedAt)) / 1000));
    if (!run.finished) {
      const skipped = run.skippedRecent
        ? `；已跳过 ${run.skippedRecent} 条（5 分钟内已体检）`
        : '';
      return `正在体检 ${run.done}/${run.total}，已用 ${elapsed} 秒，最多 90 秒${skipped}`;
    }
    const parts = [];
    if (run.total) {
      parts.push(`本轮完成：正常 ${run.ok} / 失败 ${run.failed} / 未完成 ${run.incomplete}`);
    } else {
      parts.push('本轮没有需要体检的订阅');
    }
    if (run.skippedRecent) parts.push(`跳过 ${run.skippedRecent} 条（5 分钟内已体检）`);
    return parts.join('；');
  };

  const paintRunProgress = () => {
    const el = grid.querySelector('.sub-run-progress');
    if (el) el.textContent = runProgressHtml();
    const label = grid.querySelector('[data-run-all-label]');
    const button = grid.querySelector('[data-run-all]');
    const run = data?.activeRun;
    const running = Boolean(run && !run.finished);
    const limited = Boolean(data?.runAllLimit?.limited);
    if (label) {
      if (running) label.textContent = `体检中 ${run.done}/${run.total}`;
      else if (limited) {
        label.textContent = countdownText(data.runAllLimit.nextAllowedAt, '全部体检');
      } else label.textContent = '全部体检';
    }
    if (button) {
      const eligible = mergedEntries().filter(
        (entry) => !isLocal(entry) && entry.enabled !== false
      ).length;
      button.disabled =
        loading || !engineReady() || !healthReadable() || running || limited || eligible === 0;
      button.title = !engineReady()
        ? '订阅引擎未就绪，无法发起体检'
        : !healthReadable()
          ? '体检结果读取失败，暂时无法发起体检'
          : limited
            ? `全部体检限频中，${countdownText(data.runAllLimit.nextAllowedAt, '稍后')}`
            : eligible === 0
              ? '没有可体检的启用中远程订阅'
              : '仅覆盖启用中的远程订阅；本地/停用不参与';
    }
  };

  const tick = () => {
    if (destroyed) return;
    for (const el of grid.querySelectorAll('[data-countdown-until]')) {
      const until = Date.parse(el.dataset.countdownUntil);
      if (!Number.isFinite(until)) continue;
      const remain = until - Date.now();
      const labelEl = el.querySelector('[data-countdown-label]');
      if (remain <= 0) {
        if (el.dataset.countdownKind === 'run') {
          if (labelEl) labelEl.textContent = '体检';
          const item = data?.items?.find((candidate) => candidate.name === el.dataset.checkRun);
          if (item?.rateLimit) item.rateLimit.limited = false;
          el.disabled = !engineReady() || !healthReadable();
          delete el.dataset.countdownUntil;
          delete el.dataset.countdownKind;
        }
      } else if (labelEl) {
        labelEl.textContent = `${fmtDuration(remain / 1000)}后可体检`;
      }
    }
    const runLabel = grid.querySelector('[data-run-all-label]');
    const runButton = grid.querySelector('[data-run-all]');
    const limit = data?.runAllLimit;
    if (runLabel && limit?.limited && !(data?.activeRun && !data.activeRun.finished)) {
      const remain = Date.parse(limit.nextAllowedAt) - Date.now();
      if (remain > 0) {
        runLabel.textContent = `${fmtDuration(remain / 1000)}后可体检`;
      } else {
        limit.limited = false;
        runLabel.textContent = '全部体检';
        const eligible = mergedEntries().filter(
          (entry) => !isLocal(entry) && entry.enabled !== false
        ).length;
        if (runButton) {
          runButton.disabled = !engineReady() || !healthReadable() || eligible === 0;
        }
      }
    }
    if (data?.activeRun && !data.activeRun.finished) {
      const el = grid.querySelector('.sub-run-progress');
      if (el) el.textContent = runProgressHtml();
    }
    const detailRun = detailModal?.footerEl?.querySelector('[data-detail-run]');
    const detailLabel = detailRun?.querySelector('[data-countdown-label]');
    const until = Date.parse(detailRun?.dataset.countdownUntil || '');
    if (detailRun && detailLabel && Number.isFinite(until)) {
      const remain = until - Date.now();
      if (remain <= 0) {
        detailLabel.textContent = '立即体检';
        detailRun.disabled = !detailData?.engineReady || detailData?.item?.status === 'local';
        delete detailRun.dataset.countdownUntil;
      } else {
        detailLabel.textContent = `${fmtDuration(remain / 1000)}后可体检`;
      }
    }
  };

  /* ---------------------- 数据加载 ---------------------- */

  const applyOverview = (next) => {
    data = next;
    checksError = '';
    loading = false;
    render();
    if (data?.activeRun && !data.activeRun.finished) schedulePoll();
    else {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const load = async ({ silent = false } = {}) => {
    if (!silent) {
      loading = true;
      if (!data) render();
    }
    try {
      const next = await api.subscriptionChecks();
      if (destroyed) return;
      applyOverview(next);
    } catch (err) {
      if (fail(err)) return;
      if (destroyed) return;
      checksError = err.message || '无法读取体检结果';
      loading = false;
      render();
    }
  };

  const schedulePoll = () => {
    clearTimeout(pollTimer);
    const run = data?.activeRun;
    if (!run || run.finished) return;
    pollTimer = setTimeout(async () => {
      if (destroyed) return;
      try {
        const { run: next } = await api.subscriptionCheckRun(run.runId);
        if (destroyed) return;
        patchRun(next);
        if (!next.finished) schedulePoll();
      } catch (err) {
        if (fail(err)) return;
        if (err.status === 404) {
          toast('体检批次已结束或服务已重启，正在刷新列表', 'warn');
          load({ silent: true });
          return;
        }
        schedulePoll();
      }
    }, 1500);
  };

  const patchRun = (run) => {
    if (!data) return;
    data.activeRun = run;
    paintRunProgress();
    const itemsByName = new Map(
      (Array.isArray(data.items) ? data.items : []).map((item) => [item.name, item])
    );
    for (const runItem of run.items || []) {
      const card = grid.querySelector(
        `[data-sub-card-name="${cssEscape(runItem.name)}"]`
      );
      if (!card) continue;
      // 紧凑卡片只有一条健康行：原位替换 pill，关注 badge 单独占一行。
      const line = card.querySelector('.sub-health-line');
      const pill = line?.querySelector('.status-pill');
      if (pill) pill.outerHTML = runStatusPillHtml(runItem.status);
      const flagLine = card.querySelector('.sub-flag-line');
      if (flagLine) flagLine.innerHTML = attentionHtml(itemsByName.get(runItem.name));
    }
    if (run.finished) {
      toast(
        `体检完成：正常 ${run.ok}，失败 ${run.failed}${run.incomplete ? `，未完成 ${run.incomplete}` : ''}`,
        run.failed ? 'warn' : 'success',
        4200
      );
      load({ silent: true });
    }
  };

  const setRunAllLimitFromError = (err) => {
    const retryAfter = Number(err?.data?.error?.retryAfterSeconds);
    const nextAllowedAt = err?.data?.error?.nextAllowedAt;
    if (data && retryAfter > 0) {
      data.runAllLimit = {
        limited: true,
        retryAfterSeconds: retryAfter,
        nextAllowedAt:
          nextAllowedAt || new Date(Date.now() + retryAfter * 1000).toISOString(),
      };
    }
  };

  const startRunAll = async () => {
    const button = grid.querySelector('[data-run-all]');
    if (button?.disabled) return;
    try {
      const { run } = await api.runAllSubscriptionChecks();
      if (destroyed) return;
      data.activeRun = run;
      toast('已开始体检全部启用中的远程订阅', 'info');
      render();
      if (!run.finished) schedulePoll();
      else load({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 429) {
        setRunAllLimitFromError(err);
        render();
        toast(err.message || '全部体检 5 分钟内只能发起一次', 'warn', 4200);
        return;
      }
      toast(err.message || '无法发起全部体检', 'error');
    }
  };

  const patchItemRateLimit = (name, err) => {
    const retryAfter = Number(err?.data?.error?.retryAfterSeconds) || 0;
    const nextAllowedAt = err?.data?.error?.nextAllowedAt;
    const item = data?.items?.find((entry) => entry.name === name);
    if (!item || retryAfter <= 0) return;
    item.rateLimit = {
      limited: true,
      retryAfterSeconds: retryAfter,
      nextAllowedAt:
        nextAllowedAt || new Date(Date.now() + retryAfter * 1000).toISOString(),
    };
  };

  const runOne = async (name, button) => {
    if (!name || button?.disabled) return;
    const original = button ? button.innerHTML : '';
    if (button) {
      button.disabled = true;
      button.innerHTML = `${icon('refresh', 14)}<span>体检中…</span>`;
    }
    const card = grid.querySelector(`[data-sub-card-name="${cssEscape(name)}"]`);
    card?.setAttribute('aria-busy', 'true');
    try {
      const result = await api.runSubscriptionCheck(name);
      if (destroyed) return;
      toast(
        result.ok
          ? `${result.check?.host || name} 可拉取 · ${result.check?.ttfbMs ?? '—'} ms`
          : `体检失败：${errorView(result.check)?.label || result.check?.errorLabel || '请求失败'}`,
        result.ok ? 'success' : 'error',
        4200
      );
      await load({ silent: true });
      if (detailName === name && detailModal) await loadDetail(name);
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 429) {
        patchItemRateLimit(name, err);
        render();
        toast(
          `该订阅 5 分钟内已体检，${fmtDuration(err.data?.error?.retryAfterSeconds || 0)}后可再试`,
          'warn',
          4200
        );
        return;
      }
      if (err.status === 404) await load({ silent: true });
      toast(err.message || '体检失败', 'error');
      if (button?.isConnected) {
        button.disabled = false;
        button.innerHTML = original;
      }
      card?.removeAttribute('aria-busy');
    }
  };

  /* ---------------------- 详情抽屉 ---------------------- */

  const chartHtml = (history, medianValue) => {
    const rows = (history || []).slice(0, 10).reverse();
    const values = rows
      .filter((row) => row.status === 'ok' && Number(row.ttfbMs) > 0)
      .map((row) => Number(row.ttfbMs));
    const max = Math.max(1, ...values);
    const bars = rows.map((row) => {
      if (row.status === 'ok') {
        const height = Math.max(4, Math.round((Number(row.ttfbMs) / max) * 36));
        return `<span class="check-bar ok" style="height:${height}px" title="${escapeHtml(absoluteTime(row.checkedAt))} · ${row.ttfbMs} ms"></span>`;
      }
      if (row.status === 'failed') {
        const label = errorView(row)?.label || '失败';
        return `<span class="check-bar fail" title="${escapeHtml(absoluteTime(row.checkedAt))} · ${escapeHtml(label)}">×</span>`;
      }
      return `<span class="check-bar unknown" title="${escapeHtml(absoluteTime(row.checkedAt))} · 未完成"></span>`;
    });
    const placeholders = Array.from(
      { length: Math.max(0, 10 - bars.length) },
      () => '<span class="check-bar placeholder"></span>'
    );
    const medianLine =
      medianValue !== null && medianValue !== undefined && values.length
        ? `<span class="check-median-line" style="bottom:${Math.min(100, Math.round((medianValue / max) * 100))}%"><em>中位</em></span>`
        : '';
    return `<div class="check-chart" aria-hidden="true"><div class="check-bars">${placeholders.join('')}${bars.join('')}${medianLine}</div></div>`;
  };

  const detailHtml = (detail) => {
    const item = detail.item || {};
    const history = detail.history || [];
    const latest = item.latest || null;
    const ttfb = item.ttfb || {};
    const traffic = item.traffic || {};
    const expire = item.expire || {};
    const attention = item.attention || {};
    const err = latest?.status === 'failed' ? errorView(latest) : null;
    const entry = { name: item.name, source: item.source, item };
    const trafficText = item.noFlow
      ? '已关闭流量查询'
      : traffic.percent === null || traffic.percent === undefined
        ? traffic.used === null
          ? '上游未提供'
          : `已用 ${formatTraffic(traffic.used)} / ${formatTraffic(traffic.total)}`
        : `${traffic.percent.toFixed(1)}% · ${formatTraffic(traffic.used)} / ${formatTraffic(traffic.total)}`;
    let expireText = '上游未提供';
    if (item.noFlow) expireText = '已关闭流量查询';
    else if (expire.known && expire.noExpiry) expireText = '无到期时间';
    else if (expire.expired) expireText = '已到期';
    else if (expire.known && expire.daysLeft === 0) expireText = '今天到期';
    else if (expire.known) expireText = `${formatDate(expire.value)}（剩 ${expire.daysLeft} 天）`;
    const recentTtfb =
      ttfb.recent === null || ttfb.recent === undefined ? '—' : `${ttfb.recent} ms`;
    const medianTtfb =
      ttfb.median === null || ttfb.median === undefined ? '—' : `${ttfb.median} ms`;

    return `
      <div class="check-detail">
        <div class="check-detail-head">
          ${healthPill(item, entry)}
          ${attentionHtml(item)}
          ${item.enabled === false ? '<span class="mini-badge warn-badge">已停用</span>' : ''}
          ${item.multiAddress ? '<span class="mini-badge">多地址</span>' : ''}
          ${latest?.checkedAt ? `<span class="check-muted" title="${escapeHtml(absoluteTime(latest.checkedAt))}">${escapeHtml(timeAgo(latest.checkedAt))}${item.configChanged ? '（旧配置）' : ''} · ${escapeHtml(triggerLabel(latest.trigger))}</span>` : ''}
        </div>
        <p class="check-detail-host">${escapeHtml(item.host || '—')} · ${item.source === 'local' ? '本地内容，无上游' : '远程订阅'} · ${item.enabled === false ? '已停用' : '已启用'}</p>
        ${item.remark ? `<p class="check-detail-remark">备注：${escapeHtml(item.remark)}</p>` : ''}
        <p class="check-disclaimer">正常只代表订阅地址可拉取，不代表节点可用；只读取响应头，不下载订阅内容。</p>
        ${!detail.engineReady ? `<div class="grid-note error" role="status"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>订阅引擎未就绪</strong><small>历史结果照常展示，暂不能发起体检。</small></span></div>` : ''}
        ${item.configChanged ? `<div class="grid-note"><span class="grid-note-icon">${icon('info', 16)}</span><span class="grid-note-text"><strong>配置已变更，需重新体检</strong><small>旧结果仅供参考，不参与阈值判断。</small></span></div>` : ''}
        ${detail.item.htmlWarning ? `<div class="grid-note"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>上游返回网页，可能已失效</strong><small>可用性仍按 HTTP 2xx 记录。</small></span></div>` : ''}
        ${
          err
            ? `<div class="check-detail-block sub-detail-error">
                <div class="sub-card-error-label">${icon('alert', 14)}${escapeHtml(err.label)}</div>
                <p class="sub-card-error-advice">${escapeHtml(err.advice)}</p>
                ${err.detail ? `<p class="sub-card-error-detail">${escapeHtml(err.detail)}</p>` : ''}
                <div class="check-detail-row"><span>HTTP / TTFB</span><strong>${latest.httpStatus ? `HTTP ${latest.httpStatus}` : 'HTTP —'} · ${latest.ttfbMs ? `${latest.ttfbMs} ms` : 'TTFB —'}</strong></div>
                ${latest.errorCode ? `<div class="check-detail-row"><span>错误码</span><strong>${escapeHtml(latest.errorCode)}</strong></div>` : ''}
              </div>`
            : ''
        }
        <div class="check-detail-tiles">
          <div><span>最近 TTFB</span><strong>${escapeHtml(recentTtfb)}</strong></div>
          <div><span>中位数</span><strong>${escapeHtml(medianTtfb)}</strong></div>
          <div><span>样本</span><strong>${Number(ttfb.sampleCount) || 0}/10</strong></div>
        </div>
        <div class="check-detail-block">
          <div class="check-detail-row"><span>最近体检</span><strong>${latest?.checkedAt ? escapeHtml(absoluteTime(latest.checkedAt)) : '尚未体检'}</strong></div>
          <div class="check-detail-row"><span>触发方式</span><strong>${latest ? escapeHtml(triggerLabel(latest.trigger)) : '—'}</strong></div>
        </div>
        <div class="check-detail-block">
          <div class="check-detail-row"><span>流量</span><strong>${escapeHtml(trafficText)}</strong></div>
          ${
            traffic.percent !== null && traffic.percent !== undefined && !item.noFlow
              ? `<div class="logs-meter check-flow-meter ${traffic.percent >= 100 ? 'danger' : traffic.percent >= (detail.settings?.flowThreshold || 80) ? 'warn' : 'ok'}"><i style="width:${Math.min(100, Math.max(0, traffic.percent))}%"></i></div>`
              : ''
          }
          ${(traffic.stale || item.configChanged) && traffic.sourceAt ? `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(traffic.sourceAt))}）</small>` : ''}
        </div>
        <div class="check-detail-block">
          <div class="check-detail-row"><span>到期</span><strong class="${expire.expired ? 'error-text' : ''}">${escapeHtml(expireText)}</strong></div>
          ${(expire.stale || item.configChanged) && expire.sourceAt ? `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(expire.sourceAt))}）</small>` : ''}
        </div>
        ${
          item.configChanged
            ? `<div class="check-detail-block"><div class="check-detail-row"><span>阈值</span><strong>旧结果不参与阈值判断</strong></div><small class="check-muted">重新体检后按新配置计算。</small></div>`
            : (attention.reasons || []).length
              ? `<div class="check-detail-block"><div class="check-detail-row"><span>阈值</span><strong>${escapeHtml(attention.reasons.join('；'))}</strong></div><small class="check-muted">流量阈值 ${detail.settings?.flowThreshold || 80}%；到期阈值 ${detail.settings?.expireDays || 7} 天。条件消失后自动移除。</small></div>`
              : ''
        }
        <h3 class="check-detail-subtitle">最近 10 次体检</h3>
        ${chartHtml(history, ttfb.median)}
        <p class="check-chart-caption">最近 10 次（左旧右新）；柱高 = TTFB，× = 失败；中位数取最近 10 次成功体检，${Number(ttfb.sampleCount) || 0}/10。</p>
        <div class="check-history">
          ${
            history.length
              ? history
                  .map((row) => {
                    const label =
                      row.status === 'ok' ? '正常' : row.status === 'failed' ? '失败' : '未完成';
                    const rowErr = row.status === 'failed' ? errorView(row) : null;
                    const detailText =
                      row.status === 'ok'
                        ? `${row.ttfbMs} ms · HTTP ${row.httpStatus}`
                        : row.status === 'failed'
                          ? `${escapeHtml(rowErr?.label || row.errorLabel || '请求失败')}${row.httpStatus ? ` · HTTP ${row.httpStatus}` : ''}`
                          : '未完成';
                    return `<div class="check-history-row">
                      <span class="check-muted" title="${escapeHtml(absoluteTime(row.checkedAt))}">${escapeHtml(formatDateTime(row.checkedAt))}</span>
                      <span class="status-pill ${row.status === 'ok' ? 'on' : row.status === 'failed' ? 'bad' : ''}">${label}</span>
                      <span>${detailText}</span>
                      <span class="check-muted">${escapeHtml(triggerLabel(row.trigger))}</span>
                      ${row.configChanged ? '<span class="mini-badge warn-badge">配置已变更</span>' : ''}
                    </div>`;
                  })
                  .join('')
              : '<p class="check-muted">还没有体检记录。</p>'
          }
        </div>
        <p class="check-detail-note">说明：只读取响应头，不下载订阅内容。失败只显示 host 与错误类别，不显示完整地址或 token。</p>
      </div>`;
  };

  const syncDetailRunButton = () => {
    const button = detailModal?.footerEl?.querySelector('[data-detail-run]');
    if (!button || !detailData) return;
    const item = detailData.item || {};
    const limited = Boolean(item.rateLimit?.limited);
    const running = Boolean(item.running || item.checkState === 'running');
    const disabled =
      !detailData.engineReady ||
      item.status === 'local' ||
      limited ||
      running ||
      Boolean(data?.activeRun && !data.activeRun.finished);
    button.disabled = disabled;
    if (limited) {
      button.dataset.countdownUntil =
        item.rateLimit.nextAllowedAt || new Date(Date.now() + 5000).toISOString();
      const label = button.querySelector('[data-countdown-label]');
      if (label) {
        label.textContent = countdownText(item.rateLimit.nextAllowedAt, '稍后可体检');
      }
    } else {
      delete button.dataset.countdownUntil;
      const label = button.querySelector('[data-countdown-label]');
      if (label) label.textContent = running ? '体检中…' : '立即体检';
    }
    button.title = !detailData.engineReady
      ? '订阅引擎未就绪，无法发起体检'
      : limited
        ? '5 分钟内只能手动体检一次'
        : '';
  };

  const localDetailHtml = (entry) => `
    <div class="check-detail">
      <div class="check-detail-head">
        ${renderStatusPill('', 'file', '本地')}
        ${entry.enabled === false ? '<span class="mini-badge warn-badge">已停用</span>' : ''}
        ${entry.multiAddress ? '<span class="mini-badge">多地址</span>' : ''}
      </div>
      <p class="check-detail-host">本地内容，无上游地址，无需体检。</p>
      ${entry.remark ? `<p class="check-detail-remark">备注：${escapeHtml(entry.remark)}</p>` : ''}
      <div class="check-detail-block">
        <div class="check-detail-row"><span>名称</span><strong>${escapeHtml(entry.displayName || entry.name)}</strong></div>
        <div class="check-detail-row"><span>来源</span><strong>本地内容</strong></div>
        <div class="check-detail-row"><span>状态</span><strong>${entry.enabled === false ? '已停用' : '已启用'}</strong></div>
        ${entry.tag.length ? `<div class="check-detail-row"><span>标签</span><strong>${escapeHtml(entry.tag.join('、'))}</strong></div>` : ''}
        ${entry.remark ? `<div class="check-detail-row"><span>备注</span><strong>${escapeHtml(entry.remark)}</strong></div>` : ''}
      </div>
      <div class="grid-note"><span class="grid-note-icon">${icon('info', 16)}</span><span class="grid-note-text"><strong>本地内容不发起体检</strong><small>本地节点内容没有远程订阅地址，无法检测拉取、流量或到期。</small></span></div>
      <p class="check-detail-note">说明：本地内容仍可被聚合配置引用；不读取、不展示任何完整订阅地址或 token。</p>
    </div>`;

  const loadDetail = async (name) => {
    detailName = name;
    const entry = mergedEntries().find((candidate) => candidate.name === name);
    if (entry && isLocal(entry)) {
      detailData = {
        local: true,
        engineReady: engineReady(),
        settings: data?.settings || {},
        item: {
          name,
          source: 'local',
          status: 'local',
          checkState: 'local',
          enabled: entry.enabled,
          host: '',
          remark: entry.remark,
          multiAddress: entry.multiAddress,
        },
        history: [],
      };
      if (detailModal) detailModal.bodyEl.innerHTML = localDetailHtml(entry);
      syncDetailRunButton();
      return detailData;
    }
    try {
      const detail = await api.subscriptionCheck(name);
      if (destroyed) return null;
      if (detailName !== name || !detailModal) return null;
      detailData = detail;
      detailModal.bodyEl.innerHTML = detailHtml(detail);
      syncDetailRunButton();
      return detail;
    } catch (err) {
      if (fail(err)) return null;
      if (err.status === 404) {
        detailModal?.close();
        detailModal = null;
        detailName = '';
        detailData = null;
        toast('订阅已不存在，列表已刷新', 'warn');
        load({ silent: true });
        return null;
      }
      if (detailModal) {
        detailModal.bodyEl.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>无法读取体检详情</strong><small>${escapeHtml(err.message || '请求失败')}</small></span><button type="button" class="btn small ghost" data-detail-retry>重试</button></div>`;
      }
      return null;
    }
  };

  const restoreFocus = (name) => {
    if (!name) return;
    requestAnimationFrame(() => {
      const target =
        grid.querySelector(`[data-check-detail="${cssEscape(name)}"]`) ||
        grid.querySelector(`[data-sub-card-name="${cssEscape(name)}"]`);
      target?.focus?.({ preventScroll: true });
    });
  };

  const detailFooterHtml = (entry) => {
    const local = isLocal(entry);
    const manage = canManage(entry);
    return `<div class="sub-detail-actions">
      ${manage ? `<button type="button" class="btn ghost small danger-text" data-detail-delete>${icon('trash', 14)}删除</button>` : ''}
      <span class="sub-detail-spacer"></span>
      ${entry.hasMeta ? `<button type="button" class="btn ghost small" data-detail-link>${icon('link', 14)}订阅链接</button>` : ''}
      ${manage ? `<button type="button" class="btn ghost small" data-detail-edit>${icon('edit', 14)}编辑</button>` : ''}
      ${local ? '' : `<button type="button" class="btn primary" data-detail-run="${escapeHtml(entry.name)}" disabled>${icon('refresh', 15)}<span data-countdown-label>立即体检</span></button>`}
    </div>`;
  };

  const deleteFromDetail = async () => {
    if (!detailName || !detailModal) return;
    const name = detailName;
    const entry = mergedEntries().find((candidate) => candidate.name === name);
    const displayName = entry?.displayName || name;
    const ok = await confirmDialog({
      title: '删除代理订阅',
      message: `删除代理订阅「${displayName}」？删除后公开链接将失效，且不可恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok || !detailModal) return;
    detailModal.bodyEl.querySelector('[data-detail-delete-error]')?.remove();
    try {
      await api.deleteSubscription(name);
      toast(`已删除代理订阅「${displayName}」`, 'success');
      detailModal.close();
      detailModal = null;
      detailName = '';
      detailData = null;
      await context.onRefresh?.();
      if (!destroyed) await load({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 404) {
        toast('订阅已不存在，列表已刷新', 'warn');
        detailModal?.close();
        detailModal = null;
        detailName = '';
        detailData = null;
        await context.onRefresh?.();
        if (!destroyed) await load({ silent: true });
        return;
      }
      if (!detailModal) return;
      detailModal.bodyEl.insertAdjacentHTML(
        'afterbegin',
        `<div class="grid-note error" role="status" data-detail-delete-error>
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>删除失败</strong><small>${escapeHtml(err.message || '请稍后重试')}</small></span>
          <button type="button" class="btn small ghost" data-detail-delete-retry>重试</button>
        </div>`
      );
    }
  };

  const openDetail = async (name) => {
    if (!name) return;
    restoreFocusName = name;
    const entry = mergedEntries().find((candidate) => candidate.name === name);
    const displayName = entry?.displayName || name;
    try {
      const modal = mountModal({
        title: '订阅体检详情',
        subtitle: displayName,
        drawer: true,
        width: 560,
        trapFocus: true,
        bodyHtml: `<div class="empty check-detail-loading"><div class="empty-icon">${icon('refresh', 24)}</div><h2>正在读取体检详情…</h2></div>`,
        footerHtml: entry ? detailFooterHtml(entry) : '',
        onClose: () => {
          if (detailModal === modal) {
            detailModal = null;
            detailName = '';
            detailData = null;
          }
          restoreFocus(restoreFocusName);
          restoreFocusName = '';
        },
      });
      detailModal = modal;
      modal.footerEl.addEventListener('click', (event) => {
        if (event.target.closest('[data-detail-delete]')) {
          event.preventDefault();
          void deleteFromDetail();
          return;
        }
        if (event.target.closest('[data-detail-retry]')) {
          detailModal.bodyEl.innerHTML = `<div class="empty check-detail-loading"><div class="empty-icon">${icon('refresh', 24)}</div><h2>正在读取体检详情…</h2></div>`;
          void loadDetail(name);
          return;
        }
        if (event.target.closest('[data-detail-link]')) {
          event.preventDefault();
          modal.close();
          context.onCopyLink?.(name);
          return;
        }
        if (event.target.closest('[data-detail-edit]')) {
          event.preventDefault();
          modal.close();
          context.onEdit?.(name);
          return;
        }
        const run = event.target.closest('[data-detail-run]');
        if (run) void runDetail(run);
      });
      modal.bodyEl.addEventListener('click', (event) => {
        if (event.target.closest('[data-detail-delete-retry]')) {
          event.preventDefault();
          void deleteFromDetail();
          return;
        }
        if (event.target.closest('[data-detail-retry]')) {
          detailModal.bodyEl.innerHTML = `<div class="empty check-detail-loading"><div class="empty-icon">${icon('refresh', 24)}</div><h2>正在读取体检详情…</h2></div>`;
          void loadDetail(name);
          return;
        }
        const run = event.target.closest('[data-detail-run]');
        if (run) void runDetail(run);
      });
      await loadDetail(name);
    } catch (err) {
      toast(err.message || '无法打开体检详情', 'error');
    }
  };

  const runDetail = async (button) => {
    const name = detailName;
    if (!name || !button || button.disabled) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `${icon('refresh', 15)}<span>体检中…</span>`;
    try {
      const result = await api.runSubscriptionCheck(name);
      if (destroyed) return;
      toast(
        result.ok
          ? '体检完成，已可拉取'
          : `体检失败：${errorView(result.check)?.label || result.check?.errorLabel || '请求失败'}`,
        result.ok ? 'success' : 'error'
      );
      await loadDetail(name);
      await load({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 429) {
        patchItemRateLimit(name, err);
        if (detailData?.item) detailData.item.rateLimit = data?.items?.find((i) => i.name === name)?.rateLimit;
        syncDetailRunButton();
        toast(
          `该订阅限频中，${fmtDuration(err.data?.error?.retryAfterSeconds || 0)}后可再试`,
          'warn'
        );
        return;
      }
      toast(err.message || '体检失败', 'error');
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.innerHTML = original;
        syncDetailRunButton();
      }
    }
  };

  /* ---------------------- 事件 ---------------------- */

  const clearFilters = () => {
    filter = 'all';
    search = '';
    context.onClearSearch?.();
    render();
  };

  // 筛选后卡片区若不在视口内，滚到列表顶部；已在视口内不改变滚动位置。
  const revealCardListIfNeeded = () => {
    const list =
      grid.querySelector('.sub-card-compact') ||
      grid.querySelector('.empty') ||
      grid.querySelector('.sub-card-skeleton');
    if (!list) return;
    const rect = list.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    const inView = rect.top < viewportHeight && rect.bottom > 0;
    if (inView) return;
    list.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  /* ---------------------- 体检设置弹窗 ---------------------- */

  const checkSettingsValues = () => {
    const raw = data?.settings || {};
    const interval = Number(raw.intervalHours);
    const flow = Number(raw.flowThreshold);
    const expire = Number(raw.expireDays);
    return {
      autoEnabled: raw.autoEnabled !== false,
      intervalHours: [6, 12, 24].includes(interval) ? interval : 6,
      flowThreshold: Number.isInteger(flow) ? flow : 80,
      expireDays: Number.isInteger(expire) ? expire : 7,
    };
  };

  const openCheckSettings = () => {
    const initial = checkSettingsValues();
    let dirty = false;
    let saving = false;
    const intervalOptions = [6, 12, 24]
      .map(
        (hours) =>
          `<option value="${hours}" ${initial.intervalHours === hours ? 'selected' : ''}>每 ${hours} 小时</option>`
      )
      .join('');
    const modal = mountModal({
      title: '订阅体检设置',
      subtitle: '自动体检只检查启用中的远程订阅，本地内容不参与。',
      width: 520,
      trapFocus: true,
      bodyHtml: `
        <form id="sub-check-settings-form" novalidate>
          <label class="switch-row">
            <input type="checkbox" id="sub-check-auto" ${initial.autoEnabled ? 'checked' : ''}>
            <span>自动体检</span>
          </label>
          <label class="field">
            <span>体检间隔</span>
            <select id="sub-check-interval" ${initial.autoEnabled ? '' : 'disabled'}>${intervalOptions}</select>
            <small>最短 6 小时；服务启动后至少延迟 60 秒开始。</small>
          </label>
          <div class="form-grid">
            <label class="field">
              <span>流量提醒阈值</span>
              <div class="input-suffix">
                <input id="sub-check-flow" type="number" inputmode="numeric" min="50" max="95" step="1" value="${escapeHtml(initial.flowThreshold)}">
                <span>%</span>
              </div>
              <small>已用 ≥ 该百分比（50–95）。</small>
            </label>
            <label class="field">
              <span>到期提醒阈值</span>
              <div class="input-suffix">
                <input id="sub-check-expire" type="number" inputmode="numeric" min="1" max="30" step="1" value="${escapeHtml(initial.expireDays)}">
                <span>天</span>
              </div>
              <small>剩余 ≤ 该天数（1–30），已到期视为命中。</small>
            </label>
          </div>
          <p class="form-note error-text" id="sub-check-settings-note" role="alert"></p>
        </form>`,
      footerHtml: `
        <button type="button" class="btn ghost" data-cancel>取消</button>
        <button type="button" class="btn primary" data-save>${icon('save', 15)}保存设置</button>`,
      beforeClose: async () => {
        if (saving || !dirty) return true;
        return confirmDialog({
          title: '放弃未保存的修改？',
          message: '关闭后本次修改不会保存。',
          confirmText: '放弃修改',
          cancelText: '继续编辑',
          danger: true,
        });
      },
    });

    const form = modal.bodyEl.querySelector('#sub-check-settings-form');
    const autoInput = modal.bodyEl.querySelector('#sub-check-auto');
    const intervalInput = modal.bodyEl.querySelector('#sub-check-interval');
    const flowInput = modal.bodyEl.querySelector('#sub-check-flow');
    const expireInput = modal.bodyEl.querySelector('#sub-check-expire');
    const note = modal.bodyEl.querySelector('#sub-check-settings-note');
    const saveBtn = modal.footerEl.querySelector('[data-save]');
    const cancelBtn = modal.footerEl.querySelector('[data-cancel]');

    const markDirty = () => {
      dirty = true;
    };
    autoInput.addEventListener('change', () => {
      intervalInput.disabled = !autoInput.checked;
      markDirty();
    });
    for (const input of [intervalInput, flowInput, expireInput]) {
      input.addEventListener('input', markDirty);
      input.addEventListener('change', markDirty);
    }
    const showError = (message) => {
      note.textContent = message;
    };
    const parseInteger = (input) => {
      const value = input.value.trim();
      if (!/^-?\d+$/.test(value)) return null;
      const number = Number(value);
      return Number.isSafeInteger(number) ? number : null;
    };
    const submit = async () => {
      if (saving) return;
      showError('');
      const flow = parseInteger(flowInput);
      if (flow === null || flow < 50 || flow > 95) {
        showError('流量提醒阈值必须是 50–95 的整数');
        flowInput.focus();
        return;
      }
      const expire = parseInteger(expireInput);
      if (expire === null || expire < 1 || expire > 30) {
        showError('到期提醒阈值必须是 1–30 的整数');
        expireInput.focus();
        return;
      }
      const interval = Number(intervalInput.value);
      if (![6, 12, 24].includes(interval)) {
        showError('体检间隔只能是 6、12 或 24 小时');
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      try {
        const autoEnabled = autoInput.checked;
        await api.saveSettings({
          checkAutoEnabled: autoEnabled,
          checkIntervalHours: interval,
          checkFlowThreshold: flow,
          checkExpireDays: expire,
        });
        dirty = false;
        saving = false;
        if (data) {
          data.settings = {
            autoEnabled,
            intervalHours: interval,
            flowThreshold: flow,
            expireDays: expire,
          };
          data.auto = {
            ...(data.auto || {}),
            enabled: autoEnabled,
            intervalHours: interval,
            nextRunAt: '',
          };
        }
        render();
        toast('体检设置已保存', 'success');
        modal.close();
        void load({ silent: true });
      } catch (err) {
        saving = false;
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        saveBtn.innerHTML = `${icon('save', 15)}保存设置`;
        if (err?.status === 401) {
          modal.close();
          context.onSessionExpired?.();
          return;
        }
        showError(err?.message || '保存失败，请稍后重试');
      }
    };

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    saveBtn.addEventListener('click', () => void submit());
    cancelBtn.addEventListener('click', () => modal.close());
  };

  const onGridClick = (event) => {
    const chip = event.target.closest('[data-sub-chip]');
    if (chip) {
      const key = chip.dataset.subChip;
      if (chip.disabled) return;
      filter = key === 'all' || filter === key ? 'all' : key;
      render();
      requestAnimationFrame(() => {
        grid.querySelector(`[data-sub-chip="${cssEscape(key)}"]`)?.focus({ preventScroll: true });
        revealCardListIfNeeded();
      });
      return;
    }
    const clear = event.target.closest('[data-sub-clear-filter]');
    if (clear) {
      clearFilters();
      return;
    }
    const runAll = event.target.closest('[data-run-all]');
    if (runAll) {
      event.preventDefault();
      void startRunAll();
      return;
    }
    const settingsBtn = event.target.closest('[data-check-settings]');
    if (settingsBtn) {
      event.preventDefault();
      openCheckSettings();
      return;
    }
    const checksRetry = event.target.closest('[data-sub-checks-retry]');
    if (checksRetry) {
      event.preventDefault();
      void load();
      return;
    }
    const listRetry = event.target.closest('[data-sub-list-retry]');
    if (listRetry) {
      event.preventDefault();
      void refreshAll();
      return;
    }
    const emptyCreate = event.target.closest('[data-sub-empty-create]');
    if (emptyCreate) {
      event.preventDefault();
      context.onCreate?.();
      return;
    }
    const showFailed = event.target.closest('[data-sub-show-failed]');
    if (showFailed) {
      filter = 'failed';
      render();
      requestAnimationFrame(() => {
        grid.querySelector('[data-sub-chip="failed"]')?.focus({ preventScroll: true });
        revealCardListIfNeeded();
      });
      return;
    }
    const errorToggle = event.target.closest('[data-sub-error-toggle]');
    if (errorToggle) {
      event.preventDefault();
      const card = errorToggle.closest('[data-sub-card-name]');
      const detail = card?.querySelector('[data-sub-error-detail]');
      const expanded = errorToggle.getAttribute('aria-expanded') === 'true';
      errorToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      errorToggle.textContent = expanded ? '查看原因' : '收起原因';
      if (detail) detail.hidden = expanded;
      return;
    }
    const detailBtn = event.target.closest('[data-check-detail]');
    if (detailBtn) {
      event.preventDefault();
      void openDetail(detailBtn.dataset.checkDetail);
      return;
    }
    const runBtn = event.target.closest('[data-check-run]');
    if (runBtn) {
      event.preventDefault();
      void runOne(runBtn.dataset.checkRun, runBtn);
      return;
    }
    // 删除/订阅链接/启停沿用 app.js 现有委托；这里不重复处理。
    if (
      event.target.closest('[data-delete-subscription]') ||
      event.target.closest('[data-sub-link]') ||
      event.target.closest('[data-toggle-subscription]')
    ) {
      return;
    }
    const editBtn = event.target.closest('[data-sub-edit]');
    if (editBtn) {
      event.preventDefault();
      context.onEdit?.(editBtn.dataset.subEdit);
      return;
    }
    const card = event.target.closest('[data-sub-card-name]');
    if (
      card &&
      card.dataset.subCardEditable === '1' &&
      !event.target.closest('button')
    ) {
      context.onEdit?.(card.dataset.subCardName);
    }
  };

  const onGridKey = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target.closest('button') || event.target.closest('a')) return;
    const card = event.target.closest('[data-sub-card-name]');
    if (!card || card.dataset.subCardEditable !== '1') return;
    event.preventDefault();
    context.onEdit?.(card.dataset.subCardName);
  };

  const refreshAll = async () => {
    // 页面头刷新会同时重新拉取订阅列表与体检结果；仅在没有体检数据时兜底重试。
    try {
      await context.onRefresh?.();
    } finally {
      if (!data) await load();
    }
  };

  grid.addEventListener('click', onGridClick);
  grid.addEventListener('keydown', onGridKey);

  /* ---------------------- 对外方法 ---------------------- */

  function setSearch(keyword) {
    search = String(keyword || '');
    if (!data && !subscriptions.length) return;
    render();
  }

  function setSubscriptions(next, options = {}) {
    subscriptions = Array.isArray(next) ? next : [];
    if (typeof options.loaded === 'boolean') substoreLoaded = options.loaded;
    if (typeof options.error === 'string') substoreError = options.error;
    if (detailName && !subscriptions.some((entry) => entry.name === detailName)) {
      detailModal?.close();
      detailModal = null;
      detailName = '';
      detailData = null;
    }
    render();
  }

  const destroy = () => {
    destroyed = true;
    clearInterval(countdownTimer);
    clearTimeout(pollTimer);
    grid.removeEventListener('click', onGridClick);
    grid.removeEventListener('keydown', onGridKey);
    detailModal?.close();
    detailModal = null;
    detailName = '';
    detailData = null;
  };

  countdownTimer = setInterval(tick, 1000);
  render();

  return { load, destroy, setSearch, setSubscriptions, openDetail };
}
