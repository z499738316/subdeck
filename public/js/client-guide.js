import { api } from './api.js';
import {
  copyText,
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';

/*
 * D7：设备接入向导与客户端状态。
 *
 * 向导只展示掩码地址与步骤；完整链接 / token / 片段由复制接口一次性返回，
 * 直接写入剪贴板后立即清空变量，不写入 DOM、data-*、localStorage 或 console。
 * 客户端状态只读访问日志聚合，不含 IP、完整 UA 与查询串。
 */

const CLIENT_TABS = [
  { id: 'mihomo', label: 'mihomo / Nikki' },
  { id: 'tvbox', label: 'TVBox' },
  { id: 'legado', label: 'Legado' },
  { id: 'claude', label: 'Claude Code / CC Switch' },
  { id: 'opml', label: 'FreshRSS / AntennaPod' },
];

const STATUS_CLASS_UI = {
  ok: { label: '正常', className: 'ok' },
  auth: { label: '需登录', className: 'auth' },
  error: { label: '异常', className: 'error' },
  unknown: { label: '未知', className: 'unknown' },
};

const DAY_OPTIONS = [7, 30];

let sectionSeq = 0;

export function clientGuideTabLabel(kind) {
  const tab = CLIENT_TABS.find((item) => item.id === kind);
  return tab ? tab.label : '';
}

export function clientStatusInfo(statusClass) {
  return STATUS_CLASS_UI[statusClass] || STATUS_CLASS_UI.unknown;
}

export function clientDaysLabel(days) {
  return Number(days) === 30 ? '近 30 天' : '近 7 天';
}

export function normalizeClientDays(value) {
  const days = Number(value);
  return DAY_OPTIONS.includes(days) ? days : 7;
}

/**
 * 最近拉取状态：失败优先，其次按最近时间区分 24h / 7 天 / 超过 7 天；
 * 没有访问记录时显示“从未拉取”。只使用聚合后的时间与状态码。
 */
export function clientFreshnessInfo({ latestAt, lastStatus, requestCount } = {}) {
  const count = Number(requestCount) || 0;
  const code = Number(lastStatus) || 0;
  if (count <= 0 || !latestAt) {
    return { label: '从未拉取', className: 'pending' };
  }
  if (code >= 400) {
    return { label: '最近拉取失败', className: 'bad' };
  }
  const time = new Date(latestAt).getTime();
  if (!Number.isFinite(time)) {
    return { label: '未知', className: 'unknown' };
  }
  const age = Date.now() - time;
  if (age < 24 * 3600 * 1000) {
    return { label: '24h 活跃', className: 'on' };
  }
  if (age <= 7 * 24 * 3600 * 1000) {
    return { label: '7 天内活跃', className: 'fresh' };
  }
  return { label: '超过 7 天未拉取', className: 'stale' };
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

function normalizeGuide(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    entityType: item.entityType === 'aggregate' ? 'aggregate' : 'resource',
    entityId: Number(item.entityId) || 0,
    entityKind: typeof item.entityKind === 'string' ? item.entityKind : '',
    name: typeof item.name === 'string' ? item.name : '',
    enabled: Boolean(item.enabled),
    available: Boolean(item.available),
    notice: typeof item.notice === 'string' ? item.notice : '',
    clientType: typeof item.clientType === 'string' ? item.clientType : '',
    tabLabel: typeof item.tabLabel === 'string' ? item.tabLabel : '',
    scenario: typeof item.scenario === 'string' ? item.scenario : '',
    steps: Array.isArray(item.steps) ? item.steps.filter((step) => typeof step === 'string') : [],
    publicPath: typeof item.publicPath === 'string' ? item.publicPath : '',
    hasAccessToken: Boolean(item.hasAccessToken),
    maskedUrl: typeof item.maskedUrl === 'string' ? item.maskedUrl : '',
    snippetMasked: typeof item.snippetMasked === 'string' ? item.snippetMasked : '',
  };
}

function normalizeStatusEntry(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const targetTypes = Array.isArray(item.targetTypes)
    ? item.targetTypes
        .filter((target) => target && typeof target === 'object')
        .map((target) => ({
          type: typeof target.type === 'string' ? target.type : '',
          label: typeof target.label === 'string' ? target.label : '',
          count: Number(target.count) || 0,
        }))
    : [];
  return {
    family: typeof item.family === 'string' ? item.family : 'unknown',
    displayName: typeof item.displayName === 'string' ? item.displayName : '',
    confirmed: Boolean(item.confirmed),
    requestCount: Number(item.requestCount) || 0,
    latestAt: typeof item.latestAt === 'string' ? item.latestAt : '',
    lastStatus: Number(item.lastStatus) || 0,
    statusClass: typeof item.statusClass === 'string' ? item.statusClass : 'unknown',
    targetTypes,
  };
}

/* ------------------------------------------------------------------ */
/* 接入向导                                                            */
/* ------------------------------------------------------------------ */

function guideTabsHtml(activeId) {
  return `<div class="guide-tabs" role="tablist" aria-label="客户端类型">
    ${CLIENT_TABS.map(
      (tab) => `<button type="button" role="tab" class="guide-tab${
        tab.id === activeId ? ' is-active' : ''
      }" data-guide-tab="${tab.id}" aria-selected="${tab.id === activeId}">${escapeHtml(
        tab.label
      )}</button>`
    ).join('')}
  </div>`;
}

function guideBodyHtml(guide, activeTab) {
  const isPrimary = guide.clientType === activeTab;
  const tabLabel = clientGuideTabLabel(activeTab) || activeTab;
  if (!guide.available) {
    return `<div class="guide-unavailable" role="alert">
      <div class="empty-icon">${icon('info', 24)}</div>
      <h3>暂不可直接接入</h3>
      <p>${escapeHtml(guide.notice || '该对象没有对应的客户端接入方式。')}</p>
    </div>`;
  }
  if (!isPrimary) {
    return `<div class="guide-switch-hint">
      <p>当前对象的主接入方式是「${escapeHtml(
        guide.tabLabel || clientGuideTabLabel(guide.clientType) || guide.clientType
      )}」。</p>
      <p>切换到对应标签可查看步骤并复制链接；其他客户端类型不会使用该对象的地址。</p>
    </div>`;
  }
  return `<div class="guide-panel" role="tabpanel" aria-label="${escapeHtml(tabLabel)}">
    <div class="guide-scenario">${escapeHtml(guide.scenario)}</div>
    ${
      guide.enabled
        ? ''
        : '<div class="guide-disabled-warning" role="alert">该对象已停用，复制链接前请先在原页面启用。</div>'
    }
    <div class="field guide-address-field">
      <span>公开地址${guide.hasAccessToken ? '（已掩码）' : ''}</span>
      <code class="guide-address" data-guide-address>${escapeHtml(guide.maskedUrl || '—')}</code>
      <small>${
        guide.hasAccessToken
          ? '地址中的 token 已隐藏；复制完整链接时会一次性写入剪贴板，不会显示在页面上。'
          : '该对象没有访问密钥，复制后即可使用。'
      }</small>
    </div>
    <ol class="guide-steps">
      ${guide.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}
    </ol>
    <div class="field guide-snippet-field">
      <span>可复制片段</span>
      <pre class="code-block guide-snippet" data-guide-snippet>${escapeHtml(
        guide.snippetMasked || guide.maskedUrl || ''
      )}</pre>
    </div>
    <div class="guide-actions">
      <button type="button" class="btn primary" data-guide-copy="link">${icon('copy', 15)}复制完整链接</button>
      ${
        guide.hasAccessToken
          ? `<button type="button" class="btn ghost" data-guide-copy="token">${icon('key', 15)}复制 token</button>`
          : ''
      }
      <button type="button" class="btn ghost" data-guide-copy="snippet">${icon('code', 15)}复制片段</button>
    </div>
    <p class="guide-privacy">完整链接与 token 只进入系统剪贴板，不会写入页面、浏览器存储或日志。</p>
  </div>`;
}

/**
 * 打开接入向导。完整值只在点击复制时请求一次，立即写入剪贴板并清空。
 */
export function openClientGuide({ type, id, onSessionExpired } = {}) {
  const modal = mountModal({
    title: '接入向导',
    subtitle: '按客户端类型查看公开地址、步骤与可复制片段。',
    width: 760,
    bodyHtml: `<div class="guide-loading" role="status">正在读取接入信息…</div>`,
  });

  let guide = null;
  let activeTab = '';
  let copying = false;

  function render() {
    if (!guide) return;
    modal.bodyEl.innerHTML = `<div class="guide-shell">
      ${guideTabsHtml(activeTab)}
      <div class="guide-content">${guideBodyHtml(guide, activeTab)}</div>
    </div>`;
  }

  async function copyValue(kind) {
    if (!guide || copying) return;
    copying = true;
    let value = '';
    try {
      const data = await api.copyClientGuide(type, id, kind);
      value = typeof data?.value === 'string' ? data.value : '';
      const copied = await copyText(value, { fallback: false });
      value = '';
      toast(
        copied
          ? kind === 'token'
            ? 'token 已复制到剪贴板'
            : kind === 'snippet'
              ? '片段已复制到剪贴板'
              : '完整链接已复制到剪贴板'
          : '复制失败：请确认使用 HTTPS 后重试',
        copied ? 'success' : 'error'
      );
    } catch (err) {
      value = '';
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '复制失败，请稍后重试'), 'error');
    } finally {
      copying = false;
    }
  }

  modal.bodyEl.addEventListener('click', (event) => {
    const button = event.target?.closest?.('button');
    if (!button) return;
    const tab = button.dataset.guideTab;
    if (tab) {
      activeTab = tab;
      render();
      return;
    }
    if (button.dataset.guideCopy) void copyValue(button.dataset.guideCopy);
  });

  api
    .clientGuide(type, id)
    .then((data) => {
      guide = normalizeGuide(data?.guide);
      activeTab = guide.clientType || '';
      render();
    })
    .catch((err) => {
      if (err && err.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      modal.bodyEl.innerHTML = `<div class="empty guide-error" role="alert">
        <div class="empty-icon">${icon('alert', 24)}</div>
        <h3>接入信息加载失败</h3>
        <p>${escapeHtml(safeErrorMessage(err, '请稍后重试'))}</p>
      </div>`;
    });

  return modal;
}

/* ------------------------------------------------------------------ */
/* 客户端状态                                                          */
/* ------------------------------------------------------------------ */

function resolveHost(page) {
  if (!page || typeof page.querySelector !== 'function') return null;
  if (typeof page.matches === 'function' && page.matches('[data-services-stage]')) return page;
  return page.querySelector('[data-services-stage]') || page;
}

export function mountClientsSection(page, { onSessionExpired } = {}) {
  const host = resolveHost(page);
  if (!host) return { refresh: async () => {}, destroy: () => {} };

  const section = document.createElement('section');
  section.className = 'clients-section';
  section.dataset.clientsSection = '';
  const titleId = `clients-section-title-${++sectionSeq}`;
  section.setAttribute('aria-labelledby', titleId);
  section.innerHTML = sectionShellHtml(titleId);

  const previous = host.querySelector('[data-clients-section]');
  if (previous) previous.replaceWith(section);
  else host.appendChild(section);

  const listEl = section.querySelector('[data-clients-list]');
  if (!listEl) return { refresh: async () => {}, destroy: () => {} };

  const state = {
    days: 7,
    items: [],
    labels: [],
    loading: true,
    error: '',
    updatedAt: '',
    totalRequests: 0,
  };
  let destroyed = false;

  function handleApiError(err) {
    if (err && err.status === 401) {
      onSessionExpired?.();
      return true;
    }
    return false;
  }

  function renderRange() {
    const range = section.querySelector('[data-clients-range]');
    if (!range) return;
    range.innerHTML = DAY_OPTIONS.map(
      (days) => `<button type="button" class="range-btn${
        days === state.days ? ' active' : ''
      }" data-clients-days="${days}" aria-pressed="${days === state.days}">${clientDaysLabel(
        days
      )}</button>`
    ).join('');
  }

  function summaryHtml() {
    const totalFamilies = state.items.length;
    const active = state.items.filter((item) => item.requestCount > 0).length;
    return `<div class="clients-summary">
      <div class="clients-summary-item">
        <span class="clients-summary-label">${clientDaysLabel(state.days)}请求</span>
        <strong>${state.totalRequests}</strong>
      </div>
      <div class="clients-summary-item">
        <span class="clients-summary-label">识别到的客户端</span>
        <strong>${active}</strong>
      </div>
      <div class="clients-summary-item">
        <span class="clients-summary-label">状态记录</span>
        <strong>${totalFamilies}</strong>
      </div>
      <div class="clients-summary-note">${
        state.updatedAt
          ? `更新于 ${escapeHtml(timeAgo(state.updatedAt) || formatDateTime(state.updatedAt))}`
          : '尚未更新'
      }</div>
    </div>`;
  }

  function tableHtml() {
    if (!state.items.length) {
      return `<div class="empty clients-empty">
        <div class="empty-icon">${icon('monitor', 26)}</div>
        <h3>还没有客户端访问记录</h3>
        <p>客户端拉取订阅、规则或 AI 网关后会在这里出现。Sub-Deck 只读现有访问日志，不会主动追踪设备。</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-clients-go-resources>${icon('arrowRight', 15)}查看资源列表</button>
        </div>
      </div>`;
    }
    return `<div class="clients-table-wrap">
      <table class="logs-table mobile-cards clients-table">
        <thead>
          <tr>
            <th scope="col">客户端</th>
            <th scope="col">最近访问</th>
            <th scope="col">请求数</th>
            <th scope="col">最近状态</th>
            <th scope="col">目标类型（最多 5 个）</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          ${state.items.map((item) => rowHtml(item)).join('')}
        </tbody>
      </table>
    </div>`;
  }

  function rowHtml(item) {
    const status = clientFreshnessInfo(item);
    const targets = item.targetTypes.length
      ? item.targetTypes
          .map(
            (target) =>
              `<span class="mini-badge clients-target">${escapeHtml(target.label)}${
                target.count ? ` · ${target.count}` : ''
              }</span>`
          )
          .join('')
      : '<span class="clients-target-empty">—</span>';
    return `<tr data-client-row="${escapeHtml(item.family)}">
      <td data-label="客户端">
        <strong class="clients-name">${escapeHtml(item.displayName || item.family)}</strong>
        <span class="clients-family">${escapeHtml(item.family)}${
          item.confirmed ? ' · 已确认' : ''
        }</span>
      </td>
      <td data-label="最近访问">${
        item.latestAt
          ? `<span title="${escapeHtml(formatDateTime(item.latestAt) || '')}">${escapeHtml(
              timeAgo(item.latestAt) || formatDateTime(item.latestAt)
            )}</span>`
          : '—'
      }</td>
      <td data-label="请求数">${item.requestCount}</td>
      <td data-label="最近状态">
        <span class="status-pill clients-status ${status.className}">${status.label}${
          item.lastStatus ? ` · ${item.lastStatus}` : ''
        }</span>
      </td>
      <td data-label="目标类型"><div class="clients-targets">${targets}</div></td>
      <td data-label="操作">
        <button type="button" class="btn small ghost" data-client-label="${escapeHtml(
          item.family
        )}" aria-label="修改 ${escapeHtml(item.displayName || item.family)} 的显示名称">改名</button>
      </td>
    </tr>`;
  }

  function render() {
    if (!listEl.isConnected) return;
    renderRange();
    const head = section.querySelector('[data-clients-summary]');
    if (head) head.innerHTML = summaryHtml();
    if (state.loading) {
      listEl.innerHTML = `<div class="clients-loading" role="status">
        <span class="mcp-spinner" aria-hidden="true"></span>
        <span>正在汇总客户端状态…</span>
      </div>`;
      return;
    }
    if (state.error) {
      listEl.innerHTML = `<div class="empty clients-empty clients-error" role="alert">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h3>客户端状态加载失败</h3>
        <p>${escapeHtml(state.error)}</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-clients-retry>重试</button>
        </div>
      </div>`;
      return;
    }
    listEl.innerHTML = tableHtml();
  }

  async function load() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await api.clientStatus(state.days);
      if (!section.isConnected) return;
      state.items = (Array.isArray(data?.entries) ? data.entries : []).map(normalizeStatusEntry);
      state.items = state.items
        .filter((item) => item.family && item.family !== 'unknown')
        .concat(state.items.filter((item) => item.family === 'unknown'));
      state.totalRequests = Number(data?.totalRequests) || 0;
      state.updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : '';
      state.loading = false;
      render();
      void loadLabels();
    } catch (err) {
      if (!section.isConnected) return;
      state.loading = false;
      state.error =
        err && err.status === 401
          ? '登录已失效，请重新登录后再试。'
          : safeErrorMessage(err, '加载失败，请稍后重试');
      render();
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  async function loadLabels() {
    try {
      const data = await api.clientLabels();
      state.labels = Array.isArray(data?.labels) ? data.labels : [];
    } catch (err) {
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  function openLabelEditor(family) {
    const entry =
      state.labels.find((item) => item.family === family) ||
      state.items.find((item) => item.family === family);
    const displayName = entry?.displayName || entry?.label || family;
    const defaultLabel = entry?.defaultLabel || displayName;
    const currentLabel = entry?.label || displayName;
    const confirmed = Boolean(entry?.confirmed);
    const customized = Boolean(entry?.customized);
    const modal = mountModal({
      title: '修改客户端显示名称',
      subtitle: '仅影响这里和公开统计的展示名称，不采集设备信息。',
      width: 480,
      bodyHtml: `<form class="clients-label-form" data-label-form novalidate>
        <div class="field">
          <span>客户端类型</span>
          <code>${escapeHtml(family)}</code>
          <small>默认名称：${escapeHtml(defaultLabel)}</small>
        </div>
        <label class="field">
          <span>显示名称</span>
          <input data-label-input type="text" maxlength="20" value="${escapeHtml(
            currentLabel
          )}" placeholder="例如：客厅电视" autocomplete="off" data-autofocus>
          <small>1–20 个字符。</small>
        </label>
        <label class="switch-row">
          <input type="checkbox" data-label-confirmed${confirmed ? ' checked' : ''}>
          <span>我已确认这是自己的设备</span>
        </label>
        <p class="form-error" data-label-error role="alert" hidden></p>
      </form>`,
      footerHtml: `
        ${customized ? '<button type="button" class="btn ghost clients-label-reset" data-label-reset>恢复默认</button>' : ''}
        <button type="button" class="btn ghost" data-label-cancel>取消</button>
        <button type="button" class="btn primary" data-label-save>${icon('save', 15)}保存</button>`,
    });
    const input = modal.bodyEl.querySelector('[data-label-input]');
    const confirmedInput = modal.bodyEl.querySelector('[data-label-confirmed]');
    const errorEl = modal.bodyEl.querySelector('[data-label-error]');
    const saveBtn = modal.footerEl.querySelector('[data-label-save]');
    modal.footerEl.querySelector('[data-label-cancel]')?.addEventListener('click', () => modal.close());

    modal.footerEl.querySelector('[data-label-reset]')?.addEventListener('click', async () => {
      const resetBtn = modal.footerEl.querySelector('[data-label-reset]');
      if (!resetBtn || resetBtn.disabled) return;
      resetBtn.disabled = true;
      try {
        const data = await api.clientLabels();
        const base = Array.isArray(data?.labels) ? data.labels : state.labels;
        const payload = base
          .filter((item) => item.family !== family && item.customized)
          .map((item) => ({
            family: item.family,
            label: item.label,
            confirmed: Boolean(item.confirmed),
          }));
        const saved = await api.saveClientLabels(payload);
        state.labels = Array.isArray(saved?.labels) ? saved.labels : state.labels;
        const restored = state.labels.find((item) => item.family === family);
        state.items = state.items.map((item) =>
          item.family === family
            ? {
                ...item,
                displayName: restored?.label || restored?.defaultLabel || family,
                confirmed: Boolean(restored?.confirmed),
              }
            : item
        );
        modal.close();
        render();
        toast('已恢复默认名称', 'success');
      } catch (err) {
        resetBtn.disabled = false;
        if (err && err.status === 401) {
          onSessionExpired?.();
          return;
        }
        toast(safeErrorMessage(err, '恢复失败，请稍后重试'), 'error');
      }
    });

    saveBtn?.addEventListener('click', async () => {
      if (saveBtn.disabled) return;
      if (errorEl) errorEl.hidden = true;
      const label = input ? input.value.trim() : '';
      if (!label) {
        if (errorEl) {
          errorEl.textContent = '显示名称不能为空';
          errorEl.hidden = false;
        }
        return;
      }
      if (label.length > 20) {
        if (errorEl) {
          errorEl.textContent = '显示名称不能超过 20 个字符';
          errorEl.hidden = false;
        }
        return;
      }
      // 读取完整列表后只改目标项，避免覆盖其他自定义名称。
      let base = state.labels;
      try {
        const data = await api.clientLabels();
        base = Array.isArray(data?.labels) ? data.labels : base;
      } catch {
        /* 读取失败时用本地缓存重试 */
      }
      const payload = base
        .filter((item) => item.customized || item.family === family)
        .map((item) => ({
          family: item.family,
          label: item.family === family ? label : item.label,
          confirmed: item.family === family ? Boolean(confirmedInput?.checked) : Boolean(item.confirmed),
        }));
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      try {
        const data = await api.saveClientLabels(payload);
        state.labels = Array.isArray(data?.labels) ? data.labels : state.labels;
        const saved = state.labels.find((item) => item.family === family);
        state.items = state.items.map((item) =>
          item.family === family
            ? {
                ...item,
                displayName: saved?.label || label,
                confirmed: Boolean(saved?.confirmed),
              }
            : item
        );
        modal.close();
        render();
        toast('客户端显示名称已保存', 'success');
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = `${icon('save', 15)}保存`;
        if (handleApiError(err)) return;
        const message = safeErrorMessage(err, '保存失败，请稍后重试');
        if (errorEl) {
          errorEl.textContent = message;
          errorEl.hidden = false;
        }
      }
    });
  }

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || !section.contains(button) || button.disabled) return;
    const days = Number(button.dataset.clientsDays || 0);
    if (days) {
      state.days = normalizeClientDays(days);
      void load();
      return;
    }
    if (button.matches('[data-clients-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-clients-go-resources]')) {
      window.location.hash = '#/resources';
      return;
    }
    const family = button.dataset.clientLabel;
    if (family) openLabelEditor(family);
  }

  section.addEventListener('click', onClick);
  render();
  void load();

  return {
    refresh: () => load(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      section.remove();
    },
  };
}

function sectionShellHtml(titleId) {
  return `<div class="clients-toolbar">
    <div class="clients-toolbar-title">
      <h2 id="${titleId}">客户端状态</h2>
      <p>只读汇总现有访问日志，识别客户端类型与请求量；不记录 IP、完整 UA 或设备指纹。</p>
    </div>
    <div class="clients-toolbar-actions">
      <div class="range-switch clients-range" data-clients-range role="group" aria-label="统计范围"></div>
      <button type="button" class="btn ghost" data-clients-retry>${icon('refresh', 15)}刷新</button>
    </div>
  </div>
  <div class="clients-summary" data-clients-summary></div>
  <div class="clients-list" data-clients-list aria-live="polite"></div>
  <p class="clients-privacy">仅使用 Sub-Deck 已记录的公开访问日志做 UA 家族聚合；不会新增埋点、二维码或设备指纹。</p>`;
}
