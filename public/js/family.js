import { api } from './api.js';
import {
  confirmDialog,
  copyText,
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';

/*
 * D11：家庭服务入口与只读状态页（接入与状态 → 家庭服务）。
 *
 * 列表只显示 host/****，永远不回显完整 URL；公开状态页 token 只在
 * 启用 / 轮换时由接口返回一次，直接写入剪贴板后立即清空变量，不进入
 * 页面 DOM、data-* 或 localStorage。
 */

const STATUS_UI = {
  online: { label: '在线', className: 'online' },
  auth: { label: '需登录', className: 'auth' },
  error: { label: '异常', className: 'error' },
  offline: { label: '离线', className: 'offline' },
  unknown: { label: '未检查', className: 'unknown' },
};

const ERROR_TEXT = {
  timeout: '连接超时',
  dns: '域名解析失败',
  tls: 'TLS 证书校验失败',
  network: '网络不可达',
  redirect_limit: '重定向次数超过 3 次',
  redirect_blocked: '重定向目标被阻止（内网或云元数据）',
  target_blocked: '目标地址被阻止（内网或云元数据）',
  missing_url: '缺少服务地址',
  probe_failed: '探测失败',
};

const INTERVAL_MIN = 60;
const INTERVAL_MAX = 3600;
const CHECK_ALL_COOLDOWN_SECONDS = 60;

let sectionSeq = 0;

export function familyStatusInfo(status) {
  return STATUS_UI[status] || STATUS_UI.unknown;
}

export function familyStatusLabel(status) {
  return familyStatusInfo(status).label;
}

export function familyHostLabel(host) {
  const value = String(host || '').trim();
  return value ? `${value}/****` : '地址未设置';
}

export function familyElapsedText(ms) {
  const value = Number(ms) || 0;
  if (value <= 0) return '';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)} s`;
}

export function familyIntervalText(seconds) {
  const value = Number(seconds) || 300;
  if (value % 3600 === 0) return `${value / 3600} 小时`;
  if (value % 60 === 0) return `${value / 60} 分钟`;
  return `${value} 秒`;
}

export function familyCheckAllCountdownText(seconds) {
  const value = Math.max(0, Math.ceil(Number(seconds) || 0));
  return value > 0 ? `全部检查（${value}s）` : '全部检查';
}

export function familyCheckErrorMessage(code) {
  return ERROR_TEXT[code] || '';
}

function errorPayload(err) {
  const data = err && typeof err === 'object' ? err.data : null;
  if (!data || typeof data !== 'object') return null;
  if (data.error && typeof data.error === 'object') return data.error;
  return data;
}

function safeErrorMessage(err, fallback) {
  if (!err) return fallback;
  if (err.status === 0) return '网络连接失败，请检查服务是否正常运行';
  const payload = errorPayload(err);
  const message = payload && typeof payload.message === 'string' ? payload.message.trim() : '';
  if (message) return message;
  if (typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

function normalizeItem(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    id: Number(item.id) || 0,
    name: typeof item.name === 'string' ? item.name : '',
    group: typeof item.group === 'string' ? item.group : '',
    host: typeof item.host === 'string' ? item.host : '',
    enabled: Boolean(item.enabled),
    allowPrivate: Boolean(item.allowPrivate),
    intervalSeconds: Number(item.intervalSeconds) || 300,
    lastStatus: STATUS_UI[item.lastStatus] ? item.lastStatus : 'unknown',
    lastElapsedMs: Number(item.lastElapsedMs) || 0,
    lastErrorCode: typeof item.lastErrorCode === 'string' ? item.lastErrorCode : '',
    lastCheckedAt: typeof item.lastCheckedAt === 'string' ? item.lastCheckedAt : '',
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
  };
}

function normalizeStatusPage(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(item.enabled),
    slug: typeof item.slug === 'string' ? item.slug : '',
    hasToken: Boolean(item.hasToken),
    maskedToken: typeof item.maskedToken === 'string' ? item.maskedToken : '',
    publicPath: typeof item.publicPath === 'string' ? item.publicPath : '',
  };
}

function resolveHost(page) {
  if (!page || typeof page.querySelector !== 'function') return null;
  if (typeof page.matches === 'function' && page.matches('[data-services-stage]')) return page;
  return page.querySelector('[data-services-stage]') || page;
}

function groupServices(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.group || '未分组';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()].map(([name, rows]) => ({ name, rows }));
}

export function mountFamilySection(page, { onSessionExpired } = {}) {
  const host = resolveHost(page);
  if (!host) return { refresh: async () => {}, destroy: () => {} };

  const section = document.createElement('section');
  section.className = 'family-section';
  section.dataset.familySection = '';
  const titleId = `family-section-title-${++sectionSeq}`;
  section.setAttribute('aria-labelledby', titleId);
  section.innerHTML = sectionShellHtml(titleId);

  const previous = host.querySelector('[data-family-section]');
  if (previous) previous.replaceWith(section);
  else host.appendChild(section);

  const listEl = section.querySelector('[data-family-list]');
  const pagePanel = section.querySelector('[data-family-status-page]');
  if (!listEl || !pagePanel) return { refresh: async () => {}, destroy: () => {} };

  const state = {
    items: [],
    loading: true,
    error: '',
    probeEnabled: true,
    statusPage: normalizeStatusPage(null),
    statusCounts: null,
    checking: new Set(),
    savingPage: false,
    cooldownUntil: 0,
    cooldownTimer: null,
    destroyed: false,
  };

  function handleApiError(err) {
    if (err && err.status === 401) {
      onSessionExpired?.();
      return true;
    }
    return false;
  }

  function renderList() {
    if (!listEl.isConnected) return;
    if (state.loading) {
      listEl.innerHTML = `<div class="family-loading" role="status">
        <span class="mcp-spinner" aria-hidden="true"></span>
        <span>正在读取家庭服务…</span>
      </div>`;
      return;
    }
    if (state.error) {
      listEl.innerHTML = `<div class="empty family-empty family-error" role="alert">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>家庭服务加载失败</h2>
        <p>${escapeHtml(state.error)}</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-family-retry>重试</button>
        </div>
      </div>`;
      return;
    }
    if (!state.items.length) {
      listEl.innerHTML = `<div class="empty family-empty">
        <div class="empty-icon">${icon('globe', 26)}</div>
        <h2>还没有家庭服务</h2>
        <p>添加 NAS、路由器或自建服务的只读地址，Sub-Deck 会定期发起 GET 探测并保留最近状态。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-family-create>${icon('plus', 15)}新建服务</button>
        </div>
      </div>`;
      return;
    }
    const groups = groupServices(state.items);
    listEl.innerHTML = groups
      .map(
        (group) => `<section class="family-group">
          <div class="family-group-head">
            <h3>${escapeHtml(group.name)}</h3>
            <span>${group.rows.length} 项</span>
          </div>
          <div class="family-rows">${group.rows.map((item) => rowHtml(item)).join('')}</div>
        </section>`
      )
      .join('');
  }

  function rowHtml(item) {
    const status = familyStatusInfo(item.lastStatus);
    const checking = state.checking.has(item.id);
    const errorText = familyCheckErrorMessage(item.lastErrorCode);
    const elapsed = familyElapsedText(item.lastElapsedMs);
    const lastCheck = item.lastCheckedAt
      ? `<span class="family-check-time" title="${escapeHtml(
          formatDateTime(item.lastCheckedAt) || ''
        )}">最近检查 ${escapeHtml(timeAgo(item.lastCheckedAt) || formatDateTime(item.lastCheckedAt))}</span>`
      : '<span class="family-check-time">最近检查 —</span>';
    return `<article class="family-row${item.enabled ? '' : ' is-disabled'}" data-family-row="${item.id}">
      <div class="family-row-main">
        <div class="family-title-row">
          <strong class="family-name">${escapeHtml(item.name)}</strong>
          ${item.group ? `<span class="mini-badge family-group-badge">${escapeHtml(item.group)}</span>` : ''}
          ${item.enabled ? '' : '<span class="mini-badge warn-badge">已停用</span>'}
          <span class="status-pill family-status ${status.className}">${status.label}</span>
        </div>
        <div class="family-meta">
          <code class="family-host">${escapeHtml(familyHostLabel(item.host))}</code>
          ${lastCheck}
          ${elapsed ? `<span class="family-elapsed">耗时 ${escapeHtml(elapsed)}</span>` : ''}
          <span class="family-interval">每 ${escapeHtml(familyIntervalText(item.intervalSeconds))}</span>
          ${
            errorText
              ? `<span class="family-error-code">${escapeHtml(errorText)}</span>`
              : ''
          }
        </div>
      </div>
      <div class="family-row-side">
        <label class="switch-row family-toggle-row">
          <input type="checkbox" data-family-toggle="${item.id}"${
            item.enabled ? ' checked' : ''
          } aria-label="启用 ${escapeHtml(item.name)}">
          <span>${item.enabled ? '已启用' : '已停用'}</span>
        </label>
        <div class="family-row-actions">
          <button type="button" class="btn small ghost" data-family-check="${item.id}"${
            checking ? ' disabled aria-busy="true"' : ''
          } aria-label="检查 ${escapeHtml(item.name)}">${checking ? '检查中…' : '检查'}</button>
          <button type="button" class="btn small ghost" data-family-history="${item.id}" aria-label="查看 ${escapeHtml(
            item.name
          )} 的历史">历史</button>
          <button type="button" class="btn small ghost" data-family-edit="${item.id}" aria-label="编辑 ${escapeHtml(
            item.name
          )}">编辑</button>
          <button type="button" class="btn small ghost family-danger" data-family-delete="${item.id}" aria-label="删除 ${escapeHtml(
            item.name
          )}">删除</button>
        </div>
      </div>
    </article>`;
  }

  function renderStatusPage() {
    if (!pagePanel.isConnected) return;
    const config = state.statusPage;
    pagePanel.innerHTML = `<div class="family-page-panel">
      <div class="family-page-head">
        <div>
          <h3>公开状态页</h3>
          <p>只显示服务名称、分组、状态、最近检查时间与耗时；不含地址、IP、错误详情或响应码。</p>
        </div>
        <label class="switch-row family-page-toggle">
          <input type="checkbox" data-family-page-enabled${config.enabled ? ' checked' : ''}>
          <span>${config.enabled ? '已启用' : '已停用'}</span>
        </label>
      </div>
      <div class="family-page-grid">
        <label class="field family-field">
          <span>访问路径</span>
          <div class="family-slug-row">
            <span class="family-slug-prefix">/status/</span>
            <input data-family-page-slug type="text" maxlength="64" value="${escapeHtml(
              config.slug
            )}" placeholder="family" autocomplete="off" spellcheck="false">
          </div>
          <small>${config.publicPath ? `当前路径 ${escapeHtml(config.publicPath)}` : '启用后生成公开路径。'}</small>
        </label>
        <div class="field family-field family-token-field" data-testid="family-token-field" tabindex="-1">
          <span>访问 token</span>
          <div class="family-token-row">
            <code data-family-page-token data-testid="family-page-token">${config.hasToken ? escapeHtml(config.maskedToken || '已保存') : '尚未生成'}</code>
            <button type="button" class="btn small ghost" data-family-page-rotate data-testid="family-page-rotate"${
              config.hasToken ? '' : ' disabled aria-describedby="family-page-token-empty-hint"'
            }>${icon('refresh', 14)}轮换 token</button>
          </div>
          ${
            config.hasToken
              ? ''
              : '<small class="family-token-empty-hint" id="family-page-token-empty-hint" data-testid="family-page-token-empty-hint">尚未生成；启用状态页时会生成新 token。</small>'
          }
          <small class="family-token-safety" data-testid="family-page-token-safety">token 只在启用或轮换时显示一次，页面不会回显明文。停用只关闭公开访问并保留 token；清除会删除 token 并停用状态页，旧链接无法恢复。</small>
          ${
            config.hasToken
              ? `<div class="family-token-danger">
                  <button type="button" class="btn ghost danger-text" data-family-page-clear-token data-testid="family-page-clear-token">清除访问密钥</button>
                </div>`
              : ''
          }
        </div>
      </div>
      <div class="family-page-actions">
        <button type="button" class="btn ghost" data-family-page-save${state.savingPage ? ' disabled' : ''}>${icon('save', 15)}保存状态页设置</button>
        <button type="button" class="btn ghost" data-family-page-link${config.enabled && config.hasToken ? '' : ' disabled'}>${icon('link', 15)}复制访问链接</button>
        <button type="button" class="btn ghost" data-family-page-preview${config.enabled && config.hasToken ? '' : ' disabled'}>${icon('external', 15)}预览</button>
      </div>
      ${config.enabled ? '' : '<p class="family-page-off">公开状态页未启用，路径与 token 不会对外生效。</p>'}
    </div>`;
  }

  function renderToolbar() {
    const checkAll = section.querySelector('[data-family-check-all]');
    if (checkAll) {
      const remaining = Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
      checkAll.disabled = remaining > 0 || !state.probeEnabled;
      checkAll.textContent = familyCheckAllCountdownText(remaining);
    }
    const probe = section.querySelector('[data-family-probe]');
    if (probe) probe.checked = state.probeEnabled;
    const hint = section.querySelector('[data-family-probe-hint]');
    if (hint) hint.textContent = state.probeEnabled ? '全局探测已开启' : '全局探测已关闭';
  }

  function tickCooldown() {
    if (state.destroyed) return;
    if (Date.now() >= state.cooldownUntil) {
      if (state.cooldownTimer) clearInterval(state.cooldownTimer);
      state.cooldownTimer = null;
    }
    renderToolbar();
  }

  function startCooldown(seconds = CHECK_ALL_COOLDOWN_SECONDS) {
    state.cooldownUntil = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
    if (!state.cooldownTimer) {
      state.cooldownTimer = setInterval(tickCooldown, 1000);
    }
    renderToolbar();
  }

  async function load() {
    state.loading = true;
    state.error = '';
    renderList();
    try {
      const data = await api.familyServices();
      if (!section.isConnected) return;
      const rawItems = Array.isArray(data?.items) ? data.items : [];
      state.items = rawItems.map(normalizeItem).filter((item) => item.id > 0);
      state.probeEnabled = data?.probeEnabled !== false;
      state.statusPage = normalizeStatusPage(data?.statusPage);
      state.loading = false;
      renderList();
      renderStatusPage();
      renderToolbar();
      void loadStatus();
    } catch (err) {
      if (!section.isConnected) return;
      state.items = [];
      state.loading = false;
      state.error =
        err && err.status === 401
          ? '登录已失效，请重新登录后再试。'
          : safeErrorMessage(err, '加载失败，请稍后重试');
      renderList();
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  async function loadStatus() {
    try {
      const data = await api.familyStatus();
      if (!section.isConnected) return;
      state.probeEnabled = data?.probeEnabled !== false;
      state.statusPage = normalizeStatusPage(data?.statusPage);
      state.statusCounts = data?.counts || null;
      renderStatusPage();
      renderToolbar();
    } catch (err) {
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  function findItem(id) {
    return state.items.find((item) => item.id === Number(id)) || null;
  }

  function focusCheckButton(id) {
    const button = section.querySelector(`[data-family-check="${Number(id)}"]`);
    if (button && !button.disabled) button.focus({ preventScroll: true });
  }

  function announceCheckResult(service, result) {
    const name = service?.name || '该服务';
    const status = result?.status || service?.lastStatus || 'unknown';
    if (status === 'online') {
      toast(`「${name}」在线`, 'success');
      return;
    }
    if (status === 'auth') {
      toast(`「${name}」在线，但需要登录`, 'warn');
      return;
    }
    if (status === 'error') {
      toast(`「${name}」响应异常${result?.httpStatus ? `（HTTP ${result.httpStatus}）` : ''}`, 'warn');
      return;
    }
    const reason = familyCheckErrorMessage(result?.errorCode || service?.lastErrorCode);
    toast(`「${name}」离线${reason ? `：${reason}` : ''}`, 'error');
  }

  async function checkService(id, trigger) {
    const item = findItem(id);
    if (!item || state.checking.has(item.id)) return;
    const hadFocus = document.activeElement === trigger;
    state.checking.add(item.id);
    renderList();
    try {
      const data = await api.checkFamilyService(item.id);
      const saved = data?.service ? normalizeItem(data.service) : item;
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) focusCheckButton(item.id);
      announceCheckResult(saved, data?.result || {});
    } catch (err) {
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) focusCheckButton(item.id);
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
    }
  }

  async function checkAll() {
    if (Date.now() < state.cooldownUntil || !state.probeEnabled) return;
    const button = section.querySelector('[data-family-check-all]');
    if (button) button.disabled = true;
    try {
      const result = await api.checkAllFamilyServices();
      toast(
        `全部检查完成：在线 ${result.online || 0}，需登录 ${result.auth || 0}，异常 ${
          result.error || 0
        }，离线 ${result.offline || 0}`,
        'success'
      );
      startCooldown(CHECK_ALL_COOLDOWN_SECONDS);
      state.loading = true;
      renderList();
      const data = await api.familyServices();
      state.items = (Array.isArray(data?.items) ? data.items : []).map(normalizeItem);
      state.loading = false;
      renderList();
      void loadStatus();
    } catch (err) {
      if (button) button.disabled = false;
      if (handleApiError(err)) return;
      const payload = errorPayload(err);
      if (err && err.status === 429) {
        startCooldown(payload?.retryAfterSeconds || CHECK_ALL_COOLDOWN_SECONDS);
      }
      toast(safeErrorMessage(err, '全部检查失败，请稍后重试'), 'error');
    }
  }

  async function toggleService(input) {
    const item = findItem(input.dataset.familyToggle);
    if (!item) return;
    const enabled = Boolean(input.checked);
    input.disabled = true;
    try {
      const data = await api.updateFamilyService(item.id, { enabled });
      const saved = data?.service ? normalizeItem(data.service) : { ...item, enabled };
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      renderList();
      toast(enabled ? `已启用「${saved.name}」` : `已停用「${saved.name}」`, 'success');
    } catch (err) {
      input.checked = !enabled;
      input.disabled = false;
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  async function toggleProbe(input) {
    const enabled = Boolean(input.checked);
    input.disabled = true;
    try {
      const data = await api.updateFamilyProbe(enabled);
      state.probeEnabled = data?.probeEnabled !== false;
      renderToolbar();
      toast(enabled ? '已开启全局探测' : '已关闭全局探测', 'success');
    } catch (err) {
      input.checked = !enabled;
      input.disabled = false;
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '探测开关更新失败'), 'error');
    }
  }

  async function removeService(item) {
    const confirmed = await confirmDialog({
      title: '删除家庭服务？',
      message: `删除「${item.name}」后，其全部检查历史会一并删除，公开状态页也不再显示该服务。`,
      confirmText: '删除',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteFamilyService(item.id);
      state.items = state.items.filter((entry) => entry.id !== item.id);
      state.checking.delete(item.id);
      renderList();
      toast(`已删除「${item.name}」`, 'success');
    } catch (err) {
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  async function saveStatusPage({ rotate = false } = {}) {
    if (state.savingPage) return;
    const enabledInput = section.querySelector('[data-family-page-enabled]');
    const slugInput = section.querySelector('[data-family-page-slug]');
    state.savingPage = true;
    renderStatusPage();
    let token = '';
    try {
      const data = await api.updateFamilyStatusPage({
        enabled: Boolean(enabledInput?.checked),
        slug: slugInput ? slugInput.value.trim() : state.statusPage.slug,
        ...(rotate ? { rotateToken: true } : {}),
      });
      state.statusPage = normalizeStatusPage(data?.statusPage);
      token = typeof data?.token === 'string' ? data.token : '';
      state.savingPage = false;
      renderStatusPage();
      renderToolbar();
      if (token) {
        const copied = await copyText(token, { fallback: false });
        token = '';
        toast(
          copied
            ? '新的访问 token 已复制到剪贴板，仅显示这一次'
            : 'token 已生成，但复制失败：请确认使用 HTTPS 后重新轮换',
          copied ? 'success' : 'error'
        );
      } else {
        toast('公开状态页设置已保存', 'success');
      }
    } catch (err) {
      token = '';
      state.savingPage = false;
      renderStatusPage();
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '状态页设置保存失败'), 'error');
    }
  }

  async function copyStatusPageLink() {
    let url = '';
    try {
      const data = await api.familyStatusPageLink();
      url = typeof data?.url === 'string' ? data.url : '';
      const copied = await copyText(url, { fallback: false });
      url = '';
      toast(
        copied
          ? '访问链接已复制到剪贴板'
          : '复制失败：请确认使用 HTTPS，或先在状态页设置中轮换 token',
        copied ? 'success' : 'error'
      );
    } catch (err) {
      url = '';
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '获取访问链接失败'), 'error');
    }
  }

  async function previewStatusPage() {
    let url = '';
    try {
      const data = await api.familyStatusPageLink();
      url = typeof data?.url === 'string' ? data.url : '';
      if (!url) throw new Error('缺少访问链接');
      window.open(url, '_blank', 'noopener,noreferrer');
      url = '';
    } catch (err) {
      url = '';
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '预览失败，请先启用状态页并轮换 token'), 'error');
    }
  }

  /* ----------------------- 公开状态页 token 清除 ----------------------- */

  function statusSlugDraft() {
    const input = pagePanel.querySelector('[data-family-page-slug]');
    return input ? input.value : null;
  }

  function restoreStatusSlugDraft(value) {
    if (value === null) return;
    const input = pagePanel.querySelector('[data-family-page-slug]');
    if (input) input.value = value;
  }

  /** 只读刷新状态页配置；保留用户尚未保存的路径输入，不整页 load()。 */
  async function refreshStatusPageConfig() {
    const draft = statusSlugDraft();
    try {
      const data = await api.familyStatus();
      if (!section.isConnected) return;
      state.probeEnabled = data?.probeEnabled !== false;
      state.statusPage = normalizeStatusPage(data?.statusPage);
      state.statusCounts = data?.counts || null;
      renderStatusPage();
      restoreStatusSlugDraft(draft);
      renderToolbar();
    } catch (err) {
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  function announceTokenCleared() {
    const live = section.querySelector('[data-testid="family-token-status"]');
    if (live) {
      live.textContent = '访问密钥已清除，公开状态页已停用。重新启用时会生成新 token。';
    }
  }

  async function clearStatusPageToken() {
    if (state.savingPage) return;
    // subtitle / 确认按钮 / toast 都按服务端保存态，而不是未保存的开关。
    const wasEnabled = state.statusPage.enabled;
    const confirmLabel = wasEnabled ? '清除并停用' : '清除';
    let submitting = false;
    let succeeded = false;
    let skipRefresh = false;

    const modal = mountModal({
      title: '清除访问密钥？',
      subtitle: wasEnabled
        ? '公开状态页当前已启用；清除会同时停用并永久删除访问密钥。'
        : '公开状态页当前已停用；清除会永久删除访问密钥。',
      width: 520,
      trapFocus: true,
      closeOnBackdrop: true,
      bodyHtml: `<p>确认后会立即执行，且无法在页面内撤销：</p>
        <ol class="help-list is-danger" data-testid="family-token-clear-consequences">
          <li>将永久删除已保存的访问密钥。</li>
          <li>公开状态页会同时停用。</li>
          <li>旧公开链接立即失效，页面内无法恢复。</li>
          <li>家庭服务、检查历史和其他公开链接不受影响。</li>
          <li>重新启用时会生成新的 token，旧 token 不会恢复。</li>
        </ol>
        <p class="modal-note warn-note">数据库备份中的旧密文不会随本次清除删除。</p>
        <p role="alert" data-testid="family-token-clear-error" hidden></p>`,
      footerHtml: `<button type="button" class="btn ghost" data-testid="family-token-clear-cancel" data-autofocus>取消</button>
        <button type="button" class="btn danger" data-testid="family-token-clear-confirm">${confirmLabel}</button>`,
      // 提交中阻止 Esc / 遮罩关闭；成功后 submitting 已复位，允许关闭。
      beforeClose: () => !submitting,
      onClose: () => {
        if (succeeded || skipRefresh) return;
        // 关闭确认层后只读刷新，展示服务端真实状态；延迟让焦点先回到触发按钮。
        setTimeout(() => {
          if (!succeeded && !skipRefresh) void refreshStatusPageConfig();
        }, 220);
      },
    });
    modal.el.id = 'family-token-clear-dialog';
    modal.el.setAttribute('data-testid', 'family-token-clear-dialog');
    const cancelBtn = modal.footerEl.querySelector('[data-testid="family-token-clear-cancel"]');
    const confirmBtn = modal.footerEl.querySelector('[data-testid="family-token-clear-confirm"]');
    const closeBtn = modal.el.querySelector('[data-modal-close]');
    const errorEl = modal.bodyEl.querySelector('[data-testid="family-token-clear-error"]');

    cancelBtn.addEventListener('click', () => modal.close());
    confirmBtn.addEventListener('click', () => {
      void submit();
    });

    async function submit() {
      if (submitting) return;
      submitting = true;
      cancelBtn.disabled = true;
      closeBtn.disabled = true;
      confirmBtn.disabled = true;
      confirmBtn.setAttribute('aria-busy', 'true');
      confirmBtn.textContent = '正在清除…';
      errorEl.hidden = true;
      errorEl.textContent = '';
      const draft = statusSlugDraft();
      try {
        const data = await api.clearFamilyStatusPageToken();
        succeeded = true;
        submitting = false;
        if (section.isConnected) {
          if (data?.statusPage) {
            state.statusPage = normalizeStatusPage(data.statusPage);
          } else {
            await refreshStatusPageConfig();
          }
          renderStatusPage();
          restoreStatusSlugDraft(draft);
          renderToolbar();
          announceTokenCleared();
        }
        modal.close();
        toast(wasEnabled ? '访问密钥已清除，公开状态页已停用' : '访问密钥已清除', 'success');
        if (section.isConnected) {
          // 触发按钮已随重渲染移除；焦点落到 token 字段容器，避免落回文档开头。
          setTimeout(() => {
            if (!section.isConnected) return;
            const field = pagePanel.querySelector('[data-testid="family-token-field"]');
            if (field && typeof field.focus === 'function') field.focus({ preventScroll: true });
          }, 220);
        }
      } catch (err) {
        submitting = false;
        cancelBtn.disabled = false;
        closeBtn.disabled = false;
        confirmBtn.disabled = false;
        confirmBtn.removeAttribute('aria-busy');
        confirmBtn.textContent = confirmLabel;
        if (err && err.status === 401) {
          skipRefresh = true;
          modal.close();
          onSessionExpired?.();
          return;
        }
        const reason = safeErrorMessage(err, '请稍后重试').replace(/[。！？.!?]+$/, '');
        errorEl.textContent = `清除失败：${reason}。请重试；如仍失败，请刷新页面确认当前状态。`;
        errorEl.hidden = false;
      }
    }
  }

  /* ---------------------------- 编辑器 ---------------------------- */

  function editorHtml(item) {
    const isEdit = Boolean(item);
    return `<form class="family-form" data-family-form novalidate>
      <div class="family-form-grid">
        <label class="field family-field">
          <span>名称</span>
          <input data-family-field="name" type="text" maxlength="60" value="${escapeHtml(
            item?.name || ''
          )}" placeholder="例如：家里 NAS" autocomplete="off" data-autofocus>
          <small>1–60 个字符，仅用于展示。</small>
        </label>
        <label class="field family-field">
          <span>分组</span>
          <input data-family-field="group" type="text" maxlength="40" value="${escapeHtml(
            item?.group || ''
          )}" placeholder="例如：家里、机房" autocomplete="off" spellcheck="false">
          <small>可留空，列表会归入「未分组」。</small>
        </label>
      </div>
      <label class="field family-field">
        <span>服务 URL</span>
        <input data-family-field="url" type="url" maxlength="1000" placeholder="${
          isEdit ? '留空保持当前地址不变' : 'https://192.168.1.10:8080/health'
        }" autocomplete="off" spellcheck="false" inputmode="url">
        <small>${
          isEdit
            ? `已保存地址不显示${item.host ? `（当前主机 ${escapeHtml(item.host)}）` : ''}；留空保持不变。`
            : '只支持 http / https，不能包含账号密码。'
        }</small>
      </label>
      <div class="family-form-grid">
        <label class="field family-field">
          <span>检查间隔（秒）</span>
          <input data-family-field="intervalSeconds" type="number" min="${INTERVAL_MIN}" max="${INTERVAL_MAX}" step="1" value="${
            item?.intervalSeconds || 300
          }">
          <small>${INTERVAL_MIN}–${INTERVAL_MAX} 秒，默认 300 秒。</small>
        </label>
        <div class="field family-field family-switches">
          <label class="switch-row family-switch">
            <input type="checkbox" data-family-field="allowPrivate"${
              item?.allowPrivate ? ' checked' : ''
            }>
            <span>允许访问内网</span>
          </label>
          <label class="switch-row family-switch">
            <input type="checkbox" data-family-field="enabled"${
              item ? (item.enabled ? ' checked' : '') : ' checked'
            }>
            <span>启用服务</span>
          </label>
          <small>169.254.169.254 等云元数据地址始终阻断，开启内网也不放行。</small>
        </div>
      </div>
      <p class="form-error family-form-error" data-family-form-error role="alert" hidden></p>
    </form>`;
  }

  function openEditor(service) {
    const isEdit = Boolean(service);
    const modal = mountModal({
      title: isEdit ? '编辑家庭服务' : '新建家庭服务',
      width: 560,
      bodyHtml: editorHtml(service),
      footerHtml: `
        <button type="button" class="btn ghost" data-family-cancel>取消</button>
        <button type="button" class="btn primary" data-family-save>${icon('save', 15)}保存</button>`,
    });
    const form = modal.bodyEl.querySelector('[data-family-form]');
    if (!form) return;
    const errorEl = form.querySelector('[data-family-form-error]');
    const saveBtn = modal.footerEl.querySelector('[data-family-save]');
    modal.footerEl.querySelector('[data-family-cancel]')?.addEventListener('click', () => modal.close());

    const showError = (message) => {
      if (!errorEl) return;
      errorEl.textContent = message;
      errorEl.hidden = !message;
      if (message) errorEl.scrollIntoView({ block: 'nearest' });
    };

    saveBtn?.addEventListener('click', async () => {
      if (saveBtn.disabled) return;
      showError('');
      const name = form.querySelector('[data-family-field="name"]')?.value.trim() || '';
      const group = form.querySelector('[data-family-field="group"]')?.value.trim() || '';
      const url = form.querySelector('[data-family-field="url"]')?.value.trim() || '';
      const intervalSeconds = Number(
        form.querySelector('[data-family-field="intervalSeconds"]')?.value
      );
      const allowPrivate = Boolean(
        form.querySelector('[data-family-field="allowPrivate"]')?.checked
      );
      const enabled = Boolean(form.querySelector('[data-family-field="enabled"]')?.checked);
      if (!name) {
        showError('名称不能为空');
        return;
      }
      if (!isEdit && !url) {
        showError('服务 URL 不能为空');
        return;
      }
      if (!Number.isInteger(intervalSeconds) || intervalSeconds < INTERVAL_MIN || intervalSeconds > INTERVAL_MAX) {
        showError(`检查间隔需在 ${INTERVAL_MIN}–${INTERVAL_MAX} 秒之间`);
        return;
      }
      const payload = { name, group, intervalSeconds, allowPrivate, enabled };
      if (url) payload.url = url;
      const original = saveBtn.innerHTML;
      saveBtn.disabled = true;
      saveBtn.setAttribute('aria-busy', 'true');
      saveBtn.textContent = '保存中…';
      try {
        const data = isEdit
          ? await api.updateFamilyService(service.id, payload)
          : await api.createFamilyService(payload);
        const saved = normalizeItem(data?.service);
        if (isEdit) {
          state.items = state.items.map((entry) => (entry.id === saved.id ? saved : entry));
        } else {
          state.items = [...state.items, saved];
        }
        modal.close();
        renderList();
        toast(isEdit ? `已保存「${saved.name}」` : `已创建「${saved.name}」`, 'success');
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.removeAttribute('aria-busy');
        saveBtn.innerHTML = original;
        if (handleApiError(err)) return;
        showError(safeErrorMessage(err, '保存失败，请稍后重试'));
      }
    });
  }

  /* ---------------------------- 历史 ----------------------------- */

  function historyRowHtml(entry) {
    const status = familyStatusInfo(entry.status);
    const when = formatDateTime(entry.checkedAt) || entry.checkedAt;
    const elapsed = familyElapsedText(entry.elapsedMs);
    const errorText = familyCheckErrorMessage(entry.errorCode);
    return `<li class="family-history-row">
      <span class="status-pill family-status ${status.className}">${status.label}</span>
      <span class="family-history-time">${escapeHtml(when)}</span>
      <span class="family-history-code">${entry.httpStatus ? `HTTP ${entry.httpStatus}` : '无响应码'}</span>
      <span class="family-history-elapsed">${elapsed ? `耗时 ${escapeHtml(elapsed)}` : '耗时 —'}</span>
      ${errorText ? `<span class="family-history-error">${escapeHtml(errorText)}</span>` : ''}
    </li>`;
  }

  async function openHistory(service) {
    const modal = mountModal({
      title: `「${service.name}」检查历史`,
      subtitle: '最近 100 条 / 30 天，仅记录状态与耗时，不保存地址或响应内容。',
      width: 560,
      drawer: true,
      trapFocus: true,
      bodyHtml: '<div class="family-history-loading" role="status">正在读取历史…</div>',
    });
    try {
      const data = await api.familyChecks(service.id, 100);
      const items = Array.isArray(data?.items) ? data.items : [];
      modal.bodyEl.innerHTML = items.length
        ? `<ul class="family-history-list">${items.map(historyRowHtml).join('')}</ul>`
        : `<div class="empty family-history-empty"><p>这个服务还没有检查记录。</p></div>`;
    } catch (err) {
      if (handleApiError(err)) {
        modal.close();
        return;
      }
      modal.bodyEl.innerHTML = `<div class="empty family-history-empty" role="alert"><p>${escapeHtml(
        safeErrorMessage(err, '历史加载失败，请稍后重试')
      )}</p></div>`;
    }
  }

  /* ---------------------------- 事件 ----------------------------- */

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || !section.contains(button) || button.disabled) return;
    if (button.matches('[data-family-create]')) {
      openEditor(null);
      return;
    }
    if (button.matches('[data-family-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-family-check-all]')) {
      void checkAll();
      return;
    }
    if (button.matches('[data-family-page-save]')) {
      void saveStatusPage();
      return;
    }
    if (button.matches('[data-family-page-rotate]')) {
      void saveStatusPage({ rotate: true });
      return;
    }
    if (button.matches('[data-family-page-clear-token]')) {
      void clearStatusPageToken();
      return;
    }
    if (button.matches('[data-family-page-link]')) {
      void copyStatusPageLink();
      return;
    }
    if (button.matches('[data-family-page-preview]')) {
      void previewStatusPage();
      return;
    }
    const checkId = Number(button.dataset.familyCheck || 0);
    if (checkId) {
      void checkService(checkId, button);
      return;
    }
    const historyId = Number(button.dataset.familyHistory || 0);
    if (historyId) {
      const item = findItem(historyId);
      if (item) void openHistory(item);
      return;
    }
    const editId = Number(button.dataset.familyEdit || 0);
    if (editId) {
      const item = findItem(editId);
      if (item) openEditor(item);
      return;
    }
    const deleteId = Number(button.dataset.familyDelete || 0);
    if (deleteId) {
      const item = findItem(deleteId);
      if (item) void removeService(item);
    }
  }

  function onChange(event) {
    const toggle = event.target?.closest?.('[data-family-toggle]');
    if (toggle) {
      void toggleService(toggle);
      return;
    }
    const probe = event.target?.closest?.('[data-family-probe]');
    if (probe) void toggleProbe(probe);
  }

  section.addEventListener('click', onClick);
  section.addEventListener('change', onChange);
  renderList();
  renderStatusPage();
  renderToolbar();
  void load();

  return {
    refresh: () => load(),
    destroy: () => {
      if (state.destroyed) return;
      state.destroyed = true;
      if (state.cooldownTimer) clearInterval(state.cooldownTimer);
      state.cooldownTimer = null;
      section.remove();
    },
  };
}

function sectionShellHtml(titleId) {
  return `<div class="family-toolbar">
    <div class="family-toolbar-title">
      <h2 id="${titleId}">家庭服务</h2>
      <p>定期对 NAS、路由器与自建服务发起只读 GET 探测，保留最近状态与 30 天历史。</p>
    </div>
    <div class="family-toolbar-actions">
      <label class="switch-row family-probe-switch">
        <input type="checkbox" data-family-probe checked>
        <span data-family-probe-hint>全局探测已开启</span>
      </label>
      <button type="button" class="btn ghost" data-family-check-all>全部检查</button>
      <button type="button" class="btn primary" data-family-create>${icon('plus', 15)}新建服务</button>
    </div>
  </div>
  <div class="family-page" data-family-status-page></div>
  <p class="sr-only" role="status" aria-live="polite" data-testid="family-token-status"></p>
  <div class="family-list" data-family-list aria-live="polite"></div>`;
}
