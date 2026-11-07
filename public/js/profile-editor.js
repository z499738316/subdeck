import { api } from './api.js';
import {
  icon,
  escapeHtml,
  toast,
  mountModal,
  confirmDialog,
  copyText,
  formatBytes,
} from './ui.js';
import { downloadResponse } from './error-state.js';
import { openProfileVersionHistory } from './aggregate-versions.js';

/*
 * W3-D1 整包 mihomo / Nikki 配置编辑器（#/profile/<id>）。
 *
 * 页面只保存配置结构，真正的 YAML 由服务端生成；预览始终使用掩码 token，
 * 页面 DOM 不出现真实订阅 token。复制/下载完整 YAML 需要二次确认，并从
 * 服务端下载端点读取，拿到文本后立即丢弃，不写入 DOM。
 */

const PROFILE_LIMITS = { subscriptions: 20, rules: 50, groups: 20, membersPerGroup: 50 };
const GROUP_TYPES = [
  ['select', '手动选择'],
  ['url-test', '自动测速'],
  ['fallback', '故障转移'],
  ['load-balance', '负载均衡'],
];
const BUILTIN_POLICIES = ['DIRECT', 'REJECT'];
const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
const INTERVAL_OPTIONS = [300, 600, 1800, 3600, 21600, 43200, 86400];
const SETTINGS_FIELDS = [
  { key: 'mixed-port', label: '混合端口', kind: 'number', hint: '1–65535，默认 7890' },
  { key: 'allow-lan', label: '允许局域网连接', kind: 'bool', hint: '默认关闭' },
  {
    key: 'mode',
    label: '代理模式',
    kind: 'select',
    options: [
      ['rule', '规则模式'],
      ['global', '全局模式'],
      ['direct', '直连模式'],
    ],
  },
  {
    key: 'log-level',
    label: '日志级别',
    kind: 'select',
    options: [
      ['silent', 'silent'],
      ['error', 'error'],
      ['warning', 'warning'],
      ['info', 'info'],
      ['debug', 'debug'],
    ],
  },
  { key: 'ipv6', label: 'IPv6', kind: 'bool', hint: '默认关闭' },
  { key: 'unified-delay', label: '统一延迟', kind: 'bool', hint: '默认开启' },
  { key: 'tcp-concurrent', label: '并发 TCP', kind: 'bool', hint: '默认开启' },
];
const DEFAULT_SETTINGS = {
  'mixed-port': 7890,
  'allow-lan': false,
  mode: 'rule',
  'log-level': 'info',
  ipv6: false,
  'unified-delay': true,
  'tcp-concurrent': true,
};

const TAB_ORDER = ['base', 'subscriptions', 'rules', 'groups', 'settings', 'final'];
const TAB_LABEL = {
  base: '基础',
  subscriptions: '订阅',
  rules: '规则集',
  groups: '策略组',
  settings: '设置',
  final: '最终规则',
  preview: '预览',
};

function clone(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function generateToken() {
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch {
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
}

function uniqueName(base, used) {
  let index = 1;
  let name = base;
  while (used.has(name)) {
    index += 1;
    name = `${base} ${index}`;
  }
  used.add(name);
  return name;
}

function intervalOptions(current) {
  const values = [...new Set([...INTERVAL_OPTIONS, Number(current) || 0])].filter(
    (value) => value >= 60
  );
  values.sort((a, b) => a - b);
  return values
    .map(
      (value) =>
        `<option value="${value}" ${Number(current) === value ? 'selected' : ''}>${intervalLabel(value)}</option>`
    )
    .join('');
}

function intervalLabel(value) {
  if (value >= 86400) return `${Math.round(value / 86400)} 天`;
  if (value >= 3600) return `${Math.round(value / 3600)} 小时`;
  return `${Math.max(1, Math.round(value / 60))} 分钟`;
}

function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? clone(raw) : {};
  return {
    subscriptions: Array.isArray(config.subscriptions)
      ? config.subscriptions
          .map((item) =>
            typeof item === 'string'
              ? { name: item, interval: 3600 }
              : {
                  name: String(item?.name || '').trim(),
                  interval: Number(item?.interval) || 3600,
                }
          )
          .filter((item) => item.name)
      : [],
    rules: Array.isArray(config.rules)
      ? config.rules
          .map((item) =>
            typeof item === 'number'
              ? { type: 'resource', id: item, interval: 86400 }
              : {
                  type: item?.type === 'aggregate' ? 'aggregate' : 'resource',
                  id: Number(item?.id) || 0,
                  interval: Number(item?.interval) || 86400,
                }
          )
          .filter((item) => item.id > 0)
      : [],
    groups: Array.isArray(config.groups)
      ? config.groups
          .map((group) => ({
            name: String(group?.name || '').trim(),
            type: GROUP_TYPES.some(([key]) => key === group?.type) ? group.type : 'select',
            builtin: BUILTIN_POLICIES.includes(String(group?.name || '').trim()),
            members: Array.isArray(group?.members)
              ? group.members
                  .map((member) => ({
                    type:
                      member?.type === 'group' || member?.type === 'builtin'
                        ? member.type
                        : 'subscription',
                    name: String(member?.name || '').trim(),
                  }))
                  .filter((member) => member.name)
              : [],
            testUrl: String(group?.testUrl || DEFAULT_TEST_URL),
            interval: Number(group?.interval) || 300,
          }))
          .filter((group) => group.name)
      : [],
    settings: { ...DEFAULT_SETTINGS, ...(config.settings || {}) },
    final: String(config.final || 'PROXY'),
  };
}

function defaultGroups(subscriptionName = '') {
  return [
    {
      name: 'PROXY',
      type: 'select',
      builtin: false,
      members: [
        { type: 'group', name: 'AUTO' },
        { type: 'builtin', name: 'DIRECT' },
      ],
      testUrl: DEFAULT_TEST_URL,
      interval: 300,
    },
    {
      name: 'AUTO',
      type: 'url-test',
      builtin: false,
      members: subscriptionName
        ? [{ type: 'subscription', name: subscriptionName }]
        : [],
      testUrl: DEFAULT_TEST_URL,
      interval: 300,
    },
    { name: 'DIRECT', type: 'select', builtin: true, members: [], testUrl: DEFAULT_TEST_URL, interval: 300 },
    { name: 'REJECT', type: 'select', builtin: true, members: [], testUrl: DEFAULT_TEST_URL, interval: 300 },
  ];
}

function groupNameSet(config) {
  return new Set((config.groups || []).map((group) => group.name));
}

function ruleOptions(resources, aggregates) {
  const options = [];
  for (const resource of resources) {
    if (resource.kind !== 'rules' || resource.ruleType !== 'proxy') continue;
    options.push({
      key: `resource:${resource.id}`,
      type: 'resource',
      id: resource.id,
      name: resource.name,
      meta: `${resource.behavior || 'classical'} · ${resource.format || 'text'}`,
      enabled: resource.enabled !== false,
    });
  }
  for (const aggregate of aggregates) {
    if (aggregate.kind !== 'rules') continue;
    if ((aggregate.config?.ruleType || 'proxy') !== 'proxy') continue;
    options.push({
      key: `aggregate:${aggregate.id}`,
      type: 'aggregate',
      id: aggregate.id,
      name: aggregate.name,
      meta: '规则聚合',
      enabled: aggregate.enabled !== false,
    });
  }
  return options;
}

function subscriptionChoices(overview, config) {
  const items = [];
  const seen = new Set();
  for (const item of Array.isArray(overview?.subscriptions) ? overview.subscriptions : []) {
    const name = String(item?.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    items.push({
      name,
      label: item.displayName || name,
      enabled: item.enabled !== false,
      missing: false,
    });
  }
  for (const item of config.subscriptions) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    items.push({ name: item.name, label: item.name, enabled: true, missing: true });
  }
  return items;
}

function fieldErrorMap(fieldErrors) {
  const map = new Map();
  for (const item of Array.isArray(fieldErrors) ? fieldErrors : []) {
    if (!item?.field) continue;
    if (!map.has(item.field)) map.set(item.field, item.message || '配置有误');
  }
  return map;
}

export async function renderProfileEditor({
  page,
  id,
  go,
  registerCleanup,
  onSessionExpired,
  resources = [],
  aggregates = [],
  publicBaseUrl = '',
  setLeaveGuard,
}) {
  page.classList.add('profile-mode');
  document.title = '整包配置 · Sub-Deck';
  page.innerHTML = `
    <div class="page-inner profile-page">
      <div class="editor-loading profile-loading">
        <span class="agg-spinner"></span>
        <span>正在读取整包配置…</span>
      </div>
    </div>`;

  let aggregate = null;
  let overview = null;
  try {
    const [loaded, overviewResult] = await Promise.all([
      api.aggregate(id),
      api.substoreOverview().catch(() => null),
    ]);
    aggregate = loaded?.aggregate || null;
    overview = overviewResult;
  } catch (err) {
    if (err.status === 401) {
      onSessionExpired?.();
      return;
    }
    page.innerHTML = `
      <div class="page-inner profile-page">
        <div class="empty profile-error">
          <div class="empty-icon">${icon('alert', 26)}</div>
          <h2>整包配置加载失败</h2>
          <p>${escapeHtml(err.message || '请稍后重试')}</p>
          <div class="empty-actions">
            <button type="button" class="btn ghost" data-back>${icon('chevronLeft', 15)}返回聚合列表</button>
            <button type="button" class="btn primary" data-retry>${icon('refresh', 15)}重试</button>
          </div>
        </div>
      </div>`;
    page.querySelector('[data-back]')?.addEventListener('click', () => go('#/aggregates'));
    page.querySelector('[data-retry]')?.addEventListener('click', () => renderProfileEditor({
      page,
      id,
      go,
      registerCleanup,
      onSessionExpired,
      resources,
      aggregates,
      publicBaseUrl,
      setLeaveGuard,
    }));
    return;
  }

  if (!aggregate || aggregate.kind !== 'profile') {
    page.innerHTML = `
      <div class="page-inner profile-page">
        <div class="empty profile-error">
          <div class="empty-icon">${icon('alert', 26)}</div>
          <h2>不是整包配置</h2>
          <p>该聚合类型不支持整包编辑器，请返回聚合列表。</p>
          <div class="empty-actions"><button type="button" class="btn primary" data-back>返回聚合列表</button></div>
        </div>
      </div>`;
    page.querySelector('[data-back]')?.addEventListener('click', () => go('#/aggregates'));
    return;
  }

  const draft = {
    name: aggregate.name || '',
    enabled: aggregate.enabled !== false,
    accessToken: aggregate.accessToken || '',
    rotationToken: '',
    config: normalizeConfig(aggregate.config),
  };
  let savedSnapshot = JSON.stringify({
    name: draft.name,
    enabled: draft.enabled,
    tokenChanged: false,
    config: draft.config,
  });
  let dirty = false;
  let activeTab = 'base';
  let busy = false;
  let previewState = { loading: false, error: '', data: null, noMembers: false };
  let warnings = [];
  let fieldErrors = new Map();
  let alertMessage = '';
  let alertType = 'error';
  let previewRequest = 0;
  const ruleSourceOptions = ruleOptions(resources, aggregates);
  const subscriptionItems = subscriptionChoices(overview, draft.config);

  const isDirty = () => {
    const snapshot = JSON.stringify({
      name: draft.name,
      enabled: draft.enabled,
      tokenChanged: Boolean(draft.rotationToken),
      config: draft.config,
    });
    return snapshot !== savedSnapshot;
  };

  const markDirty = () => {
    dirty = isDirty();
    paintHeaderState();
    paintSticky();
    paintTabs();
  };

  const setAlert = (message, type = 'error') => {
    alertMessage = message || '';
    alertType = type;
    paintAlert();
  };

  const errorFor = (path) => fieldErrors.get(path) || '';

  const shellHtml = () => `
    <div class="page-inner profile-page">
      <div class="profile-top">
        <button type="button" class="icon-btn profile-back" data-back aria-label="返回聚合列表" title="返回聚合列表">${icon('chevronLeft', 18)}</button>
        <div class="profile-heading">
          <div class="profile-title-row">
            <span class="kind-chip kind-mihomo">${icon('shield', 14)}整包配置</span>
            <span class="profile-path"><code>/profile/${escapeHtml(aggregate.slug)}.yaml</code></span>
            <span class="mini-badge">${icon('lock', 11)}需要访问密钥</span>
          </div>
          <h1 class="profile-name" data-profile-name>${escapeHtml(draft.name || aggregate.name)}</h1>
          <p class="profile-sub">mihomo / Nikki 整包配置 · 订阅、规则集、策略组与白名单设置统一生成。</p>
        </div>
        <div class="profile-actions">
          <button type="button" class="btn ghost small" data-history>${icon('clock', 15)}<span>历史</span></button>
          <button type="button" class="btn ghost small" data-access>${icon('key', 15)}<span>接入</span></button>
          <button type="button" class="btn ghost small" data-copy-link>${icon('link', 15)}<span>复制访问链接</span></button>
          <button type="button" class="btn ghost small profile-preview-jump" data-preview-jump>${icon('eye', 15)}<span>预览</span></button>
          <button type="button" class="btn primary small" data-save>${icon('save', 15)}<span>保存</span></button>
        </div>
      </div>
      <div class="profile-alert" data-alert hidden></div>
      <div class="profile-layout">
        <section class="profile-main card" aria-label="整包配置编辑区">
          <div class="profile-tabs" role="tablist" aria-label="整包配置分区">
            ${[...TAB_ORDER, 'preview']
              .map(
                (key) =>
                  `<button type="button" role="tab" class="profile-tab ${
                    key === 'preview' ? 'profile-tab-preview' : ''
                  }" data-tab="${key}" aria-selected="${activeTab === key}" tabindex="${
                    activeTab === key ? '0' : '-1'
                  }"><span>${TAB_LABEL[key]}</span><em data-tab-count="${key}"></em></button>`
              )
              .join('')}
          </div>
          <div class="profile-panel" data-panel role="tabpanel"></div>
        </section>
        <aside class="profile-preview card" aria-label="整包配置预览">
          <header class="profile-preview-head">
            <div>
              <strong>预览 YAML</strong>
              <small>服务端生成 · token 已掩码</small>
            </div>
            <button type="button" class="icon-btn" data-refresh-preview aria-label="刷新预览" title="刷新预览">${icon('refresh', 16)}</button>
          </header>
          <div class="profile-preview-body" data-preview-body></div>
          <footer class="profile-preview-foot">
            <span class="profile-preview-note">${icon('lock', 12)}预览不包含真实密钥</span>
            <button type="button" class="btn small ghost" data-copy-yaml>${icon('copy', 14)}<span>复制</span></button>
            <button type="button" class="btn small ghost" data-download-yaml>${icon('download', 14)}<span>下载</span></button>
          </footer>
        </aside>
      </div>
      <div class="profile-sticky" data-sticky>
        <span class="profile-sticky-state" data-sticky-state></span>
        <button type="button" class="btn ghost small profile-preview-jump" data-preview-jump>${icon('eye', 14)}<span>预览</span></button>
        <button type="button" class="btn primary" data-save>${icon('save', 15)}<span>保存</span></button>
      </div>
    </div>`;

  page.innerHTML = shellHtml();
  const panelEl = page.querySelector('[data-panel]');
  const previewBody = page.querySelector('[data-preview-body]');
  const alertEl = page.querySelector('[data-alert]');
  const stickyState = page.querySelector('[data-sticky-state]');
  const shell = page.querySelector('.profile-page');

  function paintHeaderState() {
    const nameEl = page.querySelector('[data-profile-name]');
    if (nameEl) nameEl.textContent = draft.name || '未命名整包';
    for (const btn of page.querySelectorAll('[data-save]')) {
      btn.disabled = busy || !draft.name.trim();
    }
    for (const btn of page.querySelectorAll('[data-preview-jump]')) {
      btn.classList.toggle('active', shell?.classList.contains('preview-active'));
    }
    if (stickyState) {
      if (busy) stickyState.textContent = '保存中…';
      else if (dirty) stickyState.textContent = '有未保存的修改';
      else stickyState.textContent = '所有修改已保存';
      stickyState.classList.toggle('is-dirty', dirty && !busy);
    }
  }

  function paintSticky() {
    paintHeaderState();
  }

  function paintAlert() {
    if (!alertEl) return;
    alertEl.hidden = !alertMessage;
    alertEl.className = `profile-alert ${alertType}`;
    alertEl.innerHTML = alertMessage
      ? `${icon(alertType === 'warn' ? 'alert' : 'alert', 16)}<span>${escapeHtml(alertMessage)}</span>
         ${alertType === 'error' ? '<button type="button" class="icon-btn" data-dismiss-alert aria-label="关闭提示">' + icon('x', 14) + '</button>' : ''}`
      : '';
  }

  function paintTabs() {
    const counts = {
      subscriptions: draft.config.subscriptions.length,
      rules: draft.config.rules.length,
      groups: draft.config.groups.length,
    };
    for (const button of page.querySelectorAll('[data-tab]')) {
      const key = button.dataset.tab;
      const active = key === activeTab || (key === 'preview' && activeTab === 'preview');
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      const countEl = button.querySelector('[data-tab-count]');
      if (countEl) countEl.textContent = counts[key] ? String(counts[key]) : '';
    }
  }

  function switchTab(tab) {
    if (tab === 'preview') {
      shell?.classList.add('preview-active');
      activeTab = 'preview';
      paintTabs();
      void refreshPreview();
      return;
    }
    shell?.classList.remove('preview-active');
    activeTab = tab;
    paintTabs();
    paintPanel();
    if (tab === 'base' && aggregate?.accessToken === '' && !draft.rotationToken) {
      /* 访问密钥缺失提示已在基础面板展示。 */
    }
  }

  function paintPanel() {
    if (activeTab === 'preview') {
      paintTabs();
      return;
    }
    panelEl.innerHTML = panelHtml();
    paintTabs();
    paintHeaderState();
  }

  function panelHtml() {
    if (activeTab === 'subscriptions') return subscriptionsPanelHtml();
    if (activeTab === 'rules') return rulesPanelHtml();
    if (activeTab === 'groups') return groupsPanelHtml();
    if (activeTab === 'settings') return settingsPanelHtml();
    if (activeTab === 'final') return finalPanelHtml();
    return basePanelHtml();
  }

  function basePanelHtml() {
    const hasToken = Boolean(draft.accessToken || draft.rotationToken);
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>基础信息</h2>
          <p>名称只影响列表展示；公开链接创建后固定不变。</p>
        </div>
        <label class="field">
          <span>名称</span>
          <input type="text" maxlength="80" data-profile-field="name" value="${escapeHtml(draft.name)}" autocomplete="off">
        </label>
        <label class="field">
          <span>公开链接</span>
          <input type="text" value="/profile/${escapeHtml(aggregate.slug)}.yaml" readonly>
          <small>必须带访问密钥才能访问；直接打开会返回 404。</small>
        </label>
        <label class="switch-row">
          <input type="checkbox" data-profile-field="enabled" ${draft.enabled ? 'checked' : ''}>
          <span>发布到公开链接</span>
        </label>
        <div class="profile-token-box ${hasToken ? '' : 'warn'}">
          <div class="profile-token-main">
            <span class="profile-token-icon">${icon(hasToken ? 'lock' : 'alert', 16)}</span>
            <div>
              <strong>${hasToken ? '访问密钥已设置 ****' : '访问密钥缺失，请先生成'}</strong>
              <small>${
                draft.rotationToken
                  ? '已生成新密钥，保存后生效；旧访问链接会立即失效。'
                  : '整包配置包含订阅访问密钥，公开链接强制需要访问密钥。'
              }</small>
            </div>
          </div>
          <button type="button" class="btn small ${hasToken ? 'ghost danger-text' : 'primary'}" data-rotate-token>${
            hasToken ? '轮换密钥' : '生成密钥'
          }</button>
        </div>
      </div>`;
  }

  function subscriptionsPanelHtml() {
    const selected = new Set(draft.config.subscriptions.map((item) => item.name));
    const available = subscriptionItems.filter((item) => !selected.has(item.name));
    const rows = draft.config.subscriptions
      .map((item, index) => {
        const option = subscriptionItems.find((entry) => entry.name === item.name);
        const missing = option?.missing;
        const disabled = option && !option.enabled && !missing;
        return `<li class="profile-row${missing ? ' is-missing' : ''}" data-sub-row="${index}">
          <span class="profile-row-main">
            <strong>${escapeHtml(option?.label || item.name)}</strong>
            <small>${escapeHtml(item.name)}${missing ? ' · 当前订阅列表未找到' : disabled ? ' · 已停用，生成时跳过' : ''}</small>
          </span>
          <label class="profile-inline-field">
            <span class="sr-only">更新间隔</span>
            <select data-sub-interval="${index}">${intervalOptions(item.interval)}</select>
          </label>
          <span class="profile-row-actions">
            <button type="button" class="icon-btn" data-sub-up="${index}" aria-label="上移" title="上移" ${index === 0 ? 'disabled' : ''}>${icon('arrowUp', 14)}</button>
            <button type="button" class="icon-btn" data-sub-down="${index}" aria-label="下移" title="下移" ${index === draft.config.subscriptions.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 14)}</button>
            <button type="button" class="icon-btn danger-text" data-sub-remove="${index}" aria-label="移除" title="移除">${icon('trash', 14)}</button>
          </span>
        </li>`;
      })
      .join('');
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>代理订阅 <em>${draft.config.subscriptions.length}/${PROFILE_LIMITS.subscriptions}</em></h2>
          <p>从「资源配置 → 代理订阅」选择；输出为 mihomo proxy-providers，不显示订阅地址。</p>
        </div>
        ${errorFor('subscriptions') ? `<p class="field-error">${escapeHtml(errorFor('subscriptions'))}</p>` : ''}
        ${rows ? `<ul class="profile-rows">${rows}</ul>` : '<div class="profile-empty">还没有添加代理订阅。</div>'}
        ${
          available.length && draft.config.subscriptions.length < PROFILE_LIMITS.subscriptions
            ? `<div class="profile-add-row">
                <select data-sub-add-select aria-label="选择要添加的代理订阅">
                  <option value="">选择代理订阅…</option>
                  ${available
                    .map(
                      (item) =>
                        `<option value="${escapeHtml(item.name)}">${escapeHtml(item.label)}${
                          item.enabled ? '' : '（已停用）'
                        }</option>`
                    )
                    .join('')}
                </select>
                <button type="button" class="btn small ghost" data-sub-add>${icon('plus', 14)}添加</button>
              </div>`
            : ''
        }
        <p class="profile-hint">${icon('info', 13)}至少保留一个可用成员，否则生成会返回 409。</p>
      </div>`;
  }

  function ruleRowLabel(entry) {
    const option = ruleSourceOptions.find(
      (item) => item.type === entry.type && item.id === entry.id
    );
    return {
      name: option?.name || `已删除的${entry.type === 'aggregate' ? '规则聚合' : '规则资源'} #${entry.id}`,
      meta: option?.meta || '引用的成员已删除',
      missing: !option,
      disabled: option && !option.enabled,
    };
  }

  function rulesPanelHtml() {
    const selectedKeys = new Set(
      draft.config.rules.map((item) => `${item.type}:${item.id}`)
    );
    const available = ruleSourceOptions.filter((item) => !selectedKeys.has(item.key));
    const rows = draft.config.rules
      .map((item, index) => {
        const info = ruleRowLabel(item);
        return `<li class="profile-row ${info.missing ? 'is-missing' : ''}" data-rule-row="${index}">
          <span class="profile-row-main">
            <strong>${escapeHtml(info.name)}</strong>
            <small>${escapeHtml(info.meta)}${info.disabled ? ' · 已停用，生成时跳过' : ''}</small>
          </span>
          <label class="profile-inline-field">
            <span class="sr-only">更新间隔</span>
            <select data-rule-interval="${index}">${intervalOptions(item.interval)}</select>
          </label>
          <span class="profile-row-actions">
            <button type="button" class="icon-btn" data-rule-up="${index}" aria-label="上移" title="上移" ${index === 0 ? 'disabled' : ''}>${icon('arrowUp', 14)}</button>
            <button type="button" class="icon-btn" data-rule-down="${index}" aria-label="下移" title="下移" ${index === draft.config.rules.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 14)}</button>
            <button type="button" class="icon-btn danger-text" data-rule-remove="${index}" aria-label="移除" title="移除">${icon('trash', 14)}</button>
          </span>
        </li>`;
      })
      .join('');
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>规则集 <em>${draft.config.rules.length}/${PROFILE_LIMITS.rules}</em></h2>
          <p>按列表顺序输出 RULE-SET；最后一条固定为最终规则。可选代理规则资源或规则聚合。</p>
        </div>
        ${errorFor('rules') ? `<p class="field-error">${escapeHtml(errorFor('rules'))}</p>` : ''}
        ${rows ? `<ul class="profile-rows">${rows}</ul>` : '<div class="profile-empty">还没有添加规则集；整包仍可用订阅生成。</div>'}
        ${
          available.length && draft.config.rules.length < PROFILE_LIMITS.rules
            ? `<div class="profile-add-row">
                <select data-rule-add-select aria-label="选择要添加的规则集">
                  <option value="">选择规则资源或规则聚合…</option>
                  ${available
                    .map(
                      (item) =>
                        `<option value="${item.key}">${item.type === 'aggregate' ? '聚合 · ' : '资源 · '}${escapeHtml(
                          item.name
                        )}${item.enabled ? '' : '（已停用）'}</option>`
                    )
                    .join('')}
                </select>
                <button type="button" class="btn small ghost" data-rule-add>${icon('plus', 14)}添加</button>
              </div>`
            : ''
        }
      </div>`;
  }

  function groupOptions(config) {
    const names = groupNameSet(config);
    return [
      ...config.subscriptions.map((item) => ({
        value: `subscription:${item.name}`,
        label: `订阅 · ${item.name}`,
      })),
      ...BUILTIN_POLICIES.map((name) => ({ value: `builtin:${name}`, label: name })),
      ...[...names]
        .filter((name) => !BUILTIN_POLICIES.includes(name))
        .map((name) => ({ value: `group:${name}`, label: `策略组 · ${name}` })),
    ];
  }

  function groupsPanelHtml() {
    if (!draft.config.groups.length) {
      return `<div class="profile-section">
        <div class="profile-empty profile-empty-action">
          <strong>还没有策略组</strong>
          <span>可以直接使用默认模板（PROXY / AUTO / DIRECT / REJECT）。</span>
          <button type="button" class="btn primary small" data-default-groups>${icon('sparkles', 14)}使用默认模板</button>
        </div>
        <p class="field-error">${escapeHtml(errorFor('groups') || '')}</p>
      </div>`;
    }
    const names = groupNameSet(draft.config);
    const cards = draft.config.groups
      .map((group, index) => {
        const builtin = BUILTIN_POLICIES.includes(group.name);
        const memberKeys = new Set(group.members.map((item) => `${item.type}:${item.name}`));
        const options = groupOptions(draft.config).filter(
          (item) => !memberKeys.has(item.value) && item.value !== `group:${group.name}`
        );
        const showTest = group.type !== 'select';
        return `<article class="profile-group-card" data-group-card="${index}">
          <header class="profile-group-head">
            <span class="profile-group-index">${index + 1}</span>
            <label class="profile-inline-field profile-group-name">
              <span class="sr-only">策略组名称</span>
              <input type="text" maxlength="40" data-group-name="${index}" data-old-name="${escapeHtml(
                group.name
              )}" value="${escapeHtml(group.name)}" ${builtin ? 'readonly' : ''}>
            </label>
            <label class="profile-inline-field">
              <span class="sr-only">策略组类型</span>
              <select data-group-type="${index}" ${builtin ? 'disabled' : ''}>
                ${GROUP_TYPES.map(
                  ([key, label]) =>
                    `<option value="${key}" ${group.type === key ? 'selected' : ''}>${label}</option>`
                ).join('')}
              </select>
            </label>
            <span class="profile-row-actions">
              <button type="button" class="icon-btn" data-group-up="${index}" aria-label="上移" title="上移" ${index === 0 ? 'disabled' : ''}>${icon('arrowUp', 14)}</button>
              <button type="button" class="icon-btn" data-group-down="${index}" aria-label="下移" title="下移" ${index === draft.config.groups.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 14)}</button>
              ${builtin ? '<span class="mini-badge">内置</span>' : `<button type="button" class="icon-btn danger-text" data-group-remove="${index}" aria-label="删除策略组" title="删除策略组">${icon('trash', 14)}</button>`}
            </span>
          </header>
          ${errorFor(`groups.${index}.name`) ? `<p class="field-error">${escapeHtml(errorFor(`groups.${index}.name`))}</p>` : ''}
          ${errorFor(`groups.${index}.members`) ? `<p class="field-error">${escapeHtml(errorFor(`groups.${index}.members`))}</p>` : ''}
          <div class="profile-members">
            ${
              group.members.length
                ? group.members
                    .map(
                      (member, memberIndex) => `<span class="profile-member-chip">${escapeHtml(
                        member.name
                      )}<button type="button" class="icon-btn" data-group-member-remove="${index}:${memberIndex}" aria-label="移除成员 ${escapeHtml(
                        member.name
                      )}" title="移除">${icon('x', 12)}</button></span>`
                    )
                    .join('')
                : '<span class="profile-muted">暂无成员</span>'
            }
          </div>
          ${
            options.length && group.members.length < PROFILE_LIMITS.membersPerGroup
              ? `<div class="profile-add-row">
                  <select data-member-add-select="${index}" aria-label="添加策略组成员">
                    <option value="">添加成员…</option>
                    ${options
                      .map((item) => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`)
                      .join('')}
                  </select>
                  <button type="button" class="btn small ghost" data-member-add="${index}">${icon('plus', 14)}添加</button>
                </div>`
              : ''
          }
          ${
            showTest
              ? `<div class="profile-group-extra">
                  <label class="field"><span>测试地址</span><input type="url" data-group-test-url="${index}" value="${escapeHtml(
                    group.testUrl
                  )}" placeholder="${DEFAULT_TEST_URL}"></label>
                  <label class="profile-inline-field"><span>测速间隔</span><select data-group-interval="${index}">${intervalOptions(
                    group.interval
                  )}</select></label>
                </div>`
              : ''
          }
          ${errorFor(`groups.${index}.testUrl`) ? `<p class="field-error">${escapeHtml(errorFor(`groups.${index}.testUrl`))}</p>` : ''}
        </article>`;
      })
      .join('');
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>策略组 <em>${draft.config.groups.length}/${PROFILE_LIMITS.groups}</em></h2>
          <p>组内成员可引用订阅、DIRECT / REJECT 或其他策略组；引用不能成环。</p>
        </div>
        ${errorFor('groups') ? `<p class="field-error">${escapeHtml(errorFor('groups'))}</p>` : ''}
        <div class="profile-groups">${cards}</div>
        <div class="profile-group-actions">
          <button type="button" class="btn small ghost" data-group-add ${draft.config.groups.length >= PROFILE_LIMITS.groups ? 'disabled' : ''}>${icon('plus', 14)}新增策略组</button>
          <button type="button" class="btn small ghost" data-default-groups>${icon('sparkles', 14)}使用默认模板</button>
        </div>
      </div>`;
  }

  function settingsPanelHtml() {
    const fields = SETTINGS_FIELDS.map((field) => {
      const value = draft.config.settings[field.key];
      const error = errorFor(`settings.${field.key}`);
      if (field.kind === 'bool') {
        return `<label class="switch-row profile-setting-row">
          <input type="checkbox" data-setting-bool="${field.key}" ${value ? 'checked' : ''}>
          <span>${field.label}${field.hint ? `<small>${field.hint}</small>` : ''}</span>
          ${error ? `<em class="field-error">${escapeHtml(error)}</em>` : ''}
        </label>`;
      }
      if (field.kind === 'select') {
        return `<label class="field profile-setting-row">
          <span>${field.label}</span>
          <select data-setting-select="${field.key}">
            ${field.options
              .map(
                ([key, label]) =>
                  `<option value="${key}" ${value === key ? 'selected' : ''}>${label}</option>`
              )
              .join('')}
          </select>
          ${error ? `<em class="field-error">${escapeHtml(error)}</em>` : ''}
        </label>`;
      }
      return `<label class="field profile-setting-row">
        <span>${field.label}</span>
        <input type="number" min="1" max="65535" inputmode="numeric" data-setting-number="${field.key}" value="${escapeHtml(
          value
        )}">
        <small>${field.hint || ''}</small>
        ${error ? `<em class="field-error">${escapeHtml(error)}</em>` : ''}
      </label>`;
    }).join('');
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>白名单设置</h2>
          <p>只生成以下 7 项；不提供 external-controller、dns、tun 或脚本字段。</p>
        </div>
        <div class="profile-settings">${fields}</div>
        <p class="profile-hint">${icon('info', 13)}端口与枚举值会由服务端再次校验，非法值保存时会被拒绝。</p>
      </div>`;
  }

  function finalPanelHtml() {
    const names = [...groupNameSet(draft.config)].filter(
      (name) => !BUILTIN_POLICIES.includes(name)
    );
    const choices = [
      { value: 'DIRECT', label: 'DIRECT（直连）' },
      ...names.map((name) => ({ value: name, label: `策略组 · ${name}` })),
      { value: 'REJECT', label: 'REJECT（拒绝）' },
    ];
    const hasProxy = names.includes('PROXY');
    return `
      <div class="profile-section">
        <div class="profile-section-head">
          <h2>最终规则</h2>
          <p>生成 YAML 的最后一条规则，默认为 MATCH,PROXY。</p>
        </div>
        ${
          hasProxy
            ? ''
            : '<div class="profile-inline-warn">' +
              icon('alert', 15) +
              '<span>未找到 PROXY 策略组；保存时会自动回退为 DIRECT，建议先补充 PROXY。</span></div>'
        }
        <label class="field">
          <span>匹配所有剩余流量时使用</span>
          <select data-final-select>
            ${choices
              .map(
                (item) =>
                  `<option value="${item.value}" ${
                    draft.config.final === item.value ? 'selected' : ''
                  }>${escapeHtml(item.label)}</option>`
              )
              .join('')}
          </select>
          ${errorFor('final') ? `<em class="field-error">${escapeHtml(errorFor('final'))}</em>` : ''}
        </label>
        <div class="profile-final-preview"><code>MATCH,${escapeHtml(
          draft.config.final || 'DIRECT'
        )}</code></div>
      </div>`;
  }

  function paintPreview() {
    if (!previewBody) return;
    if (previewState.loading) {
      previewBody.innerHTML =
        '<div class="profile-preview-loading"><span class="agg-spinner"></span><span>正在生成预览…</span></div>';
      return;
    }
    if (previewState.noMembers) {
      previewBody.innerHTML = `<div class="profile-preview-error">
        ${icon('alert', 18)}
        <strong>没有可用成员，无法生成配置（409）</strong>
        <span>请启用至少一个订阅或规则集后重试。</span>
      </div>`;
      updatePreviewActions();
      return;
    }
    if (previewState.error) {
      previewBody.innerHTML = `<div class="profile-preview-error">
        ${icon('alert', 18)}
        <strong>预览失败</strong>
        <span>${escapeHtml(previewState.error)}</span>
        <button type="button" class="btn small ghost" data-refresh-preview>重试</button>
      </div>`;
      updatePreviewActions();
      return;
    }
    const data = previewState.data;
    if (!data) {
      previewBody.innerHTML = '<div class="profile-preview-empty">点击刷新生成预览。</div>';
      updatePreviewActions();
      return;
    }
    const stats = data.stats || {};
    previewBody.innerHTML = `
      <div class="profile-preview-stats">
        <span>${stats.subscriptions || 0} 订阅</span>
        <span>${stats.rules || 0} 规则集</span>
        <span>${stats.groups || 0} 策略组</span>
        <span>${formatBytes(data.bytes || stats.bytes || 0)}</span>
      </div>
      ${
        warnings.length
          ? `<div class="agg-warning-box profile-preview-warnings"><strong>生成提示</strong>${warnings
              .slice(0, 10)
              .map((message) => `<span>${escapeHtml(message)}</span>`)
              .join('')}${warnings.length > 10 ? `<span>还有 ${warnings.length - 10} 条…</span>` : ''}</div>`
          : ''
      }
      <pre class="code-block profile-yaml">${escapeHtml(data.content || '')}</pre>
      <p class="profile-preview-security">${icon('lock', 12)}预览中的订阅 token 已替换为 <code>****</code>。</p>`;
    updatePreviewActions();
  }

  function updatePreviewActions() {
    const disable = previewState.loading || previewState.noMembers || Boolean(previewState.error);
    for (const button of page.querySelectorAll('[data-copy-yaml], [data-download-yaml]')) {
      button.disabled = disable;
    }
  }

  async function refreshPreview() {
    if (!aggregate) return;
    previewState = { ...previewState, loading: true, error: '', noMembers: false };
    paintPreview();
    const requestId = ++previewRequest;
    try {
      const result = await api.previewAggregate({
        name: draft.name || aggregate.name,
        slug: aggregate.slug,
        kind: 'profile',
        config: draft.config,
      });
      if (requestId !== previewRequest) return;
      previewState = {
        loading: false,
        error: '',
        data: result,
        noMembers: false,
      };
      warnings = Array.isArray(result.warnings) ? result.warnings : [];
      paintPreview();
    } catch (err) {
      if (requestId !== previewRequest) return;
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      previewState = {
        loading: false,
        error: err.status === 409 ? '' : err.message || '预览失败',
        data: null,
        noMembers: err.status === 409,
      };
      warnings = Array.isArray(err.data?.error?.warnings) ? err.data.error.warnings : [];
      paintPreview();
    }
  }

  function applyFieldErrors(err) {
    fieldErrors = fieldErrorMap(err.data?.error?.fieldErrors);
    if (!fieldErrors.size && Array.isArray(err.data?.error?.errors)) {
      /* 非字段级错误：放到顶部提示。 */
    }
    const first = [...fieldErrors.keys()][0] || '';
    if (first.startsWith('groups')) {
      activeTab = 'groups';
    } else if (first.startsWith('settings')) {
      activeTab = 'settings';
    } else if (first === 'final') {
      activeTab = 'final';
    } else if (first.startsWith('subscriptions')) {
      activeTab = 'subscriptions';
    } else if (first.startsWith('rules')) {
      activeTab = 'rules';
    } else {
      activeTab = 'base';
    }
    paintPanel();
    const groupMatch = first.match(/^groups\.(\d+)/);
    if (groupMatch) {
      const card = panelEl.querySelector(`[data-group-card="${groupMatch[1]}"]`);
      card?.scrollIntoView({ block: 'center' });
      card?.classList.add('has-error');
    }
    const firstInvalid = panelEl.querySelector('.field-error');
    firstInvalid?.scrollIntoView({ block: 'center' });
    setAlert(err.message || '保存失败，请检查字段', 'error');
  }

  async function save() {
    if (busy) return;
    if (!draft.name.trim()) {
      setAlert('请填写名称', 'error');
      activeTab = 'base';
      paintPanel();
      return;
    }
    if (!draft.accessToken && !draft.rotationToken) {
      setAlert('访问密钥缺失，请先生成', 'error');
      activeTab = 'base';
      paintPanel();
      return;
    }
    busy = true;
    fieldErrors = new Map();
    setAlert('', 'error');
    paintHeaderState();
    paintSticky();
    try {
      const payload = {
        name: draft.name.trim(),
        enabled: draft.enabled,
        config: draft.config,
        revision: aggregate.revision,
      };
      if (draft.rotationToken) payload.accessToken = draft.rotationToken;
      const result = await api.updateAggregate(aggregate.id, payload);
      aggregate = result.aggregate || aggregate;
      draft.name = aggregate.name;
      draft.enabled = aggregate.enabled !== false;
      draft.accessToken = aggregate.accessToken || '';
      draft.rotationToken = '';
      draft.config = normalizeConfig(aggregate.config);
      savedSnapshot = JSON.stringify({
        name: draft.name,
        enabled: draft.enabled,
        tokenChanged: false,
        config: draft.config,
      });
      dirty = false;
      fieldErrors = new Map();
      toast('整包配置已保存', 'success');
      if (Array.isArray(result.warnings) && result.warnings.length) {
        warnings = result.warnings;
        toast(result.warnings[0], 'warn', 5200);
      }
      paintPanel();
      paintHeaderState();
      paintSticky();
      void refreshPreview();
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      if (err.status === 400) {
        applyFieldErrors(err);
      } else if (err.status === 409) {
        setAlert('该整包配置已在其他地方被修改，请刷新页面后重试。', 'error');
      } else {
        setAlert(err.message || '保存失败', 'error');
      }
      toast(err.message || '保存失败', 'error', 5200);
    } finally {
      busy = false;
      paintHeaderState();
      paintSticky();
    }
  }

  async function copyYaml() {
    if (dirty) {
      toast('请先保存，再复制完整 YAML', 'warn', 4200);
      return;
    }
    const ok = await confirmDialog({
      title: '复制完整 YAML',
      message:
        '将复制包含真实访问密钥的完整 YAML 到剪贴板。请勿粘贴到公开聊天或仓库。',
      confirmText: '复制完整 YAML',
    });
    if (!ok) return;
    try {
      const response = await api.aggregateProfileDownload(aggregate.id);
      if (!response.ok) throw new Error(`下载失败（${response.status}）`);
      let text = await response.text();
      const copied = await copyText(text, { fallback: false });
      text = '';
      toast(copied ? '完整 YAML 已复制' : '浏览器未允许剪贴板，请使用下载', copied ? 'success' : 'error', copied ? 3200 : 5200);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(err.message || '复制失败，请使用下载', 'error', 5200);
    }
  }

  async function downloadYaml() {
    if (dirty) {
      toast('请先保存，再下载完整 YAML', 'warn', 4200);
      return;
    }
    const ok = await confirmDialog({
      title: '下载完整 YAML',
      message: '整包配置包含订阅访问密钥，下载后请妥善保管。',
      confirmText: '下载',
    });
    if (!ok) return;
    try {
      const response = await api.aggregateProfileDownload(aggregate.id);
      const result = await downloadResponse(response, `${aggregate.slug}.yaml`);
      toast(`已下载 ${result.filename}`, 'success');
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(err.message || '下载失败', 'error', 5200);
    }
  }

  async function copyAccessLink() {
    const token = draft.rotationToken || draft.accessToken;
    if (!token) {
      toast('访问密钥缺失，请先生成', 'error');
      return;
    }
    if (draft.rotationToken) {
      toast('新密钥尚未保存，请先保存后再复制访问链接', 'warn', 4200);
      return;
    }
    const base = (
      publicBaseUrl ||
      (typeof window !== 'undefined' && window.__subdeckSettings?.publicBaseUrl) ||
      location.origin
    ).replace(/\/+$/, '');
    const url = `${base}/profile/${aggregate.slug}.yaml?token=${encodeURIComponent(token)}`;
    const ok = await copyText(url, { fallback: false });
    toast(
      ok ? '访问链接已复制' : '浏览器未允许剪贴板，请使用下载或手动复制',
      ok ? 'success' : 'error',
      ok ? 3200 : 5200
    );
  }

  function rotateToken() {
    if (draft.rotationToken || draft.accessToken) {
      void (async () => {
        const ok = await confirmDialog({
          title: '轮换访问密钥',
          message: '旧访问链接会立即失效，已导入的客户端需要更新链接。保存后生效。',
          confirmText: '轮换密钥',
          danger: true,
        });
        if (!ok) return;
        draft.rotationToken = generateToken();
        markDirty();
        paintPanel();
        setAlert('已生成新访问密钥，保存后生效；旧访问链接会立即失效。', 'warn');
      })();
      return;
    }
    draft.rotationToken = generateToken();
    markDirty();
    paintPanel();
  }

  function useDefaultGroups() {
    const firstSubscription = draft.config.subscriptions[0]?.name || '';
    draft.config.groups = defaultGroups(firstSubscription);
    draft.config.final = 'PROXY';
    fieldErrors = new Map();
    markDirty();
    paintPanel();
    setAlert('已套用默认模板：PROXY / AUTO / DIRECT / REJECT。', 'warn');
  }

  function addSubscription() {
    const select = panelEl.querySelector('[data-sub-add-select]');
    const name = select?.value;
    if (!name) return;
    if (draft.config.subscriptions.length >= PROFILE_LIMITS.subscriptions) return;
    if (draft.config.subscriptions.some((item) => item.name === name)) return;
    draft.config.subscriptions.push({ name, interval: 3600 });
    markDirty();
    paintPanel();
  }

  function addRule() {
    const select = panelEl.querySelector('[data-rule-add-select]');
    const value = select?.value;
    if (!value) return;
    const [type, rawId] = value.split(':');
    const id = Number(rawId);
    if (!['resource', 'aggregate'].includes(type) || !id) return;
    if (draft.config.rules.length >= PROFILE_LIMITS.rules) return;
    if (draft.config.rules.some((item) => item.type === type && item.id === id)) return;
    draft.config.rules.push({ type, id, interval: 86400 });
    markDirty();
    paintPanel();
  }

  function move(list, index, delta) {
    const next = index + delta;
    if (next < 0 || next >= list.length) return;
    const [item] = list.splice(index, 1);
    list.splice(next, 0, item);
  }

  function removeSubscription(index) {
    const [item] = draft.config.subscriptions.splice(index, 1);
    if (!item) return;
    for (const group of draft.config.groups) {
      group.members = group.members.filter(
        (member) => !(member.type === 'subscription' && member.name === item.name)
      );
    }
    markDirty();
    paintPanel();
  }

  function renameGroup(index, nextName, previousName) {
    const group = draft.config.groups[index];
    if (!group) return;
    const oldName = previousName || group.name;
    const name = String(nextName || '').trim();
    if (!name || name === oldName) {
      group.name = oldName;
      paintPanel();
      return;
    }
    if (draft.config.groups.some((item, itemIndex) => itemIndex !== index && item.name === name)) {
      group.name = oldName;
      setAlert(`策略组名称「${name}」重复`, 'error');
      paintPanel();
      return;
    }
    group.name = name;
    group.builtin = BUILTIN_POLICIES.includes(name);
    for (const item of draft.config.groups) {
      item.members = item.members.map((member) =>
        member.type === 'group' && member.name === oldName ? { ...member, name } : member
      );
    }
    if (draft.config.final === oldName) draft.config.final = name;
    fieldErrors = new Map();
    markDirty();
    paintPanel();
  }

  function removeGroup(index) {
    const group = draft.config.groups[index];
    if (!group || BUILTIN_POLICIES.includes(group.name)) return;
    void (async () => {
      const ok = await confirmDialog({
        title: '删除策略组',
        message: `确定删除「${group.name}」吗？引用它的成员与最终规则会同步调整。`,
        confirmText: '删除策略组',
        danger: true,
      });
      if (!ok) return;
      draft.config.groups.splice(index, 1);
      for (const item of draft.config.groups) {
        item.members = item.members.filter(
          (member) => !(member.type === 'group' && member.name === group.name)
        );
      }
      if (draft.config.final === group.name) {
        draft.config.final = groupNameSet(draft.config).has('PROXY') ? 'PROXY' : 'DIRECT';
      }
      markDirty();
      paintPanel();
    })();
  }

  function addGroup() {
    if (draft.config.groups.length >= PROFILE_LIMITS.groups) return;
    const used = groupNameSet(draft.config);
    const name = uniqueName('GROUP', used);
    draft.config.groups.push({
      name,
      type: 'select',
      builtin: false,
      members: [],
      testUrl: DEFAULT_TEST_URL,
      interval: 300,
    });
    fieldErrors = new Map();
    markDirty();
    paintPanel();
  }

  function addMember(index) {
    const group = draft.config.groups[index];
    if (!group) return;
    const select = panelEl.querySelector(`[data-member-add-select="${index}"]`);
    const value = select?.value;
    if (!value) return;
    const separator = value.indexOf(':');
    const type = value.slice(0, separator);
    const name = value.slice(separator + 1);
    if (!name) return;
    if (group.members.length >= PROFILE_LIMITS.membersPerGroup) return;
    if (group.members.some((member) => member.type === type && member.name === name)) return;
    group.members.push({ type, name });
    fieldErrors = new Map();
    markDirty();
    paintPanel();
  }

  function removeMember(groupIndex, memberIndex) {
    const group = draft.config.groups[groupIndex];
    if (!group) return;
    group.members.splice(memberIndex, 1);
    markDirty();
    paintPanel();
  }

  function updateSetting(key, value, isCheckbox) {
    draft.config.settings[key] = isCheckbox ? Boolean(value) : value;
    markDirty();
  }

  function openHistory() {
    const historyModal = openProfileVersionHistory({
      aggregate,
      onRestore: (nextAggregate) => {
        aggregate = nextAggregate || aggregate;
        draft.name = aggregate.name;
        draft.enabled = aggregate.enabled !== false;
        draft.accessToken = aggregate.accessToken || '';
        draft.rotationToken = '';
        draft.config = normalizeConfig(aggregate.config);
        savedSnapshot = JSON.stringify({
          name: draft.name,
          enabled: draft.enabled,
          tokenChanged: false,
          config: draft.config,
        });
        dirty = false;
        fieldErrors = new Map();
        paintPanel();
        paintHeaderState();
        toast('已恢复版本，公开链接与访问密钥保持不变', 'success');
        void refreshPreview();
      },
      onSessionExpired: () => onSessionExpired?.(),
    });
    registerCleanup?.(() => historyModal?.close());
  }

  function openAccessGuide() {
    const path = `/profile/${aggregate.slug}.yaml`;
    const modal = mountModal({
      title: '接入 mihomo / Nikki',
      subtitle: `${aggregate.name} · 整包配置`,
      width: 620,
      bodyHtml: `
        <ol class="profile-guide">
          <li><strong>复制访问链接</strong><span>编辑器右上角「复制访问链接」按钮；链接必须包含访问密钥。</span></li>
          <li><strong>客户端导入</strong><span>在 mihomo / Nikki 的配置订阅中粘贴链接，客户端会读取 proxy-providers、rule-providers 与策略组。</span></li>
          <li><strong>更新配置</strong><span>修改订阅/规则集后保存；客户端下次刷新即可获得新配置，公开链接保持不变。</span></li>
        </ol>
        <p class="modal-note">公开地址：<code>${escapeHtml(path)}</code>，缺少访问密钥时返回 404。请勿在公开聊天或仓库中分享带 token 的链接。</p>`,
      footerHtml: '<button type="button" class="btn ghost" data-close>关闭</button>',
    });
    modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
    registerCleanup?.(() => modal.close());
  }

  /* 事件绑定：面板使用事件委托，结构变化后重新绘制当前分区。 */
  panelEl.addEventListener('input', (event) => {
    const target = event.target;
    if (target.matches('[data-profile-field="name"]')) {
      draft.name = target.value;
      markDirty();
      return;
    }
    if (target.matches('[data-setting-number]')) {
      updateSetting(target.dataset.settingNumber, target.value === '' ? '' : Number(target.value), false);
      return;
    }
    if (target.matches('[data-group-test-url]')) {
      const index = Number(target.dataset.groupTestUrl);
      if (draft.config.groups[index]) {
        draft.config.groups[index].testUrl = target.value;
        markDirty();
      }
      return;
    }
    if (target.matches('[data-group-name]')) {
      const index = Number(target.dataset.groupName);
      if (draft.config.groups[index]) {
        draft.config.groups[index].name = target.value;
        markDirty();
      }
    }
  });

  panelEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    if (!event.target.matches('[data-group-name]')) return;
    event.preventDefault();
    event.target.blur();
  });

  panelEl.addEventListener('change', (event) => {
    const target = event.target;
    if (target.matches('[data-profile-field="enabled"]')) {
      draft.enabled = target.checked;
      markDirty();
      return;
    }
    if (target.matches('[data-sub-interval]')) {
      const index = Number(target.dataset.subInterval);
      if (draft.config.subscriptions[index]) {
        draft.config.subscriptions[index].interval = Number(target.value);
        markDirty();
      }
      return;
    }
    if (target.matches('[data-rule-interval]')) {
      const index = Number(target.dataset.ruleInterval);
      if (draft.config.rules[index]) {
        draft.config.rules[index].interval = Number(target.value);
        markDirty();
      }
      return;
    }
    if (target.matches('[data-group-name]')) {
      renameGroup(
        Number(target.dataset.groupName),
        target.value,
        target.dataset.oldName
      );
      return;
    }
    if (target.matches('[data-group-type]')) {
      const index = Number(target.dataset.groupType);
      if (draft.config.groups[index]) {
        draft.config.groups[index].type = target.value;
        markDirty();
        paintPanel();
      }
      return;
    }
    if (target.matches('[data-group-interval]')) {
      const index = Number(target.dataset.groupInterval);
      if (draft.config.groups[index]) {
        draft.config.groups[index].interval = Number(target.value);
        markDirty();
      }
      return;
    }
    if (target.matches('[data-setting-bool]')) {
      updateSetting(target.dataset.settingBool, target.checked, true);
      return;
    }
    if (target.matches('[data-setting-select]')) {
      updateSetting(target.dataset.settingSelect, target.value, false);
      return;
    }
    if (target.matches('[data-final-select]')) {
      draft.config.final = target.value;
      markDirty();
      paintPanel();
    }
  });

  panelEl.addEventListener('click', (event) => {
    const target = event.target;
    if (target.closest('[data-dismiss-alert]')) {
      setAlert('', 'error');
      return;
    }
    if (target.closest('[data-rotate-token]')) {
      rotateToken();
      return;
    }
    if (target.closest('[data-default-groups]')) {
      useDefaultGroups();
      return;
    }
    if (target.closest('[data-sub-add]')) {
      addSubscription();
      return;
    }
    const subUp = target.closest('[data-sub-up]');
    if (subUp) {
      move(draft.config.subscriptions, Number(subUp.dataset.subUp), -1);
      markDirty();
      paintPanel();
      return;
    }
    const subDown = target.closest('[data-sub-down]');
    if (subDown) {
      move(draft.config.subscriptions, Number(subDown.dataset.subDown), 1);
      markDirty();
      paintPanel();
      return;
    }
    const subRemove = target.closest('[data-sub-remove]');
    if (subRemove) {
      removeSubscription(Number(subRemove.dataset.subRemove));
      return;
    }
    if (target.closest('[data-rule-add]')) {
      addRule();
      return;
    }
    const ruleUp = target.closest('[data-rule-up]');
    if (ruleUp) {
      move(draft.config.rules, Number(ruleUp.dataset.ruleUp), -1);
      markDirty();
      paintPanel();
      return;
    }
    const ruleDown = target.closest('[data-rule-down]');
    if (ruleDown) {
      move(draft.config.rules, Number(ruleDown.dataset.ruleDown), 1);
      markDirty();
      paintPanel();
      return;
    }
    const ruleRemove = target.closest('[data-rule-remove]');
    if (ruleRemove) {
      draft.config.rules.splice(Number(ruleRemove.dataset.ruleRemove), 1);
      markDirty();
      paintPanel();
      return;
    }
    if (target.closest('[data-group-add]')) {
      addGroup();
      return;
    }
    const groupUp = target.closest('[data-group-up]');
    if (groupUp) {
      move(draft.config.groups, Number(groupUp.dataset.groupUp), -1);
      markDirty();
      paintPanel();
      return;
    }
    const groupDown = target.closest('[data-group-down]');
    if (groupDown) {
      move(draft.config.groups, Number(groupDown.dataset.groupDown), 1);
      markDirty();
      paintPanel();
      return;
    }
    const groupRemove = target.closest('[data-group-remove]');
    if (groupRemove) {
      removeGroup(Number(groupRemove.dataset.groupRemove));
      return;
    }
    const memberAdd = target.closest('[data-member-add]');
    if (memberAdd) {
      addMember(Number(memberAdd.dataset.memberAdd));
      return;
    }
    const memberRemove = target.closest('[data-group-member-remove]');
    if (memberRemove) {
      const [groupIndex, memberIndex] = memberRemove.dataset.groupMemberRemove
        .split(':')
        .map(Number);
      removeMember(groupIndex, memberIndex);
    }
  });

  page.addEventListener('click', (event) => {
    const target = event.target;
    if (target.closest('[data-back]')) {
      go('#/aggregates');
      return;
    }
    if (target.closest('[data-dismiss-alert]')) {
      setAlert('', 'error');
      return;
    }
    if (target.closest('[data-save]')) {
      void save();
      return;
    }
    if (target.closest('[data-history]')) {
      openHistory();
      return;
    }
    if (target.closest('[data-access]')) {
      openAccessGuide();
      return;
    }
    if (target.closest('[data-copy-link]')) {
      void copyAccessLink();
      return;
    }
    if (target.closest('[data-preview-jump]')) {
      switchTab('preview');
      return;
    }
    if (target.closest('[data-refresh-preview]')) {
      void refreshPreview();
      return;
    }
    if (target.closest('[data-copy-yaml]')) {
      void copyYaml();
      return;
    }
    if (target.closest('[data-download-yaml]')) {
      void downloadYaml();
    }
  });

  page.querySelector('.profile-tabs')?.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    switchTab(tab.dataset.tab);
  });

  page.querySelector('.profile-tabs')?.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...page.querySelectorAll('[data-tab]')].filter(
      (tab) => getComputedStyle(tab).display !== 'none'
    );
    const current = tabs.findIndex((tab) => tab.classList.contains('active'));
    if (current < 0) return;
    event.preventDefault();
    let next = current;
    if (event.key === 'ArrowLeft') next = Math.max(0, current - 1);
    else if (event.key === 'ArrowRight') next = Math.min(tabs.length - 1, current + 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    tabs[next]?.focus();
    tabs[next]?.click();
  });

  const beforeUnload = (event) => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', beforeUnload);
  registerCleanup?.(() => {
    window.removeEventListener('beforeunload', beforeUnload);
  });

  const leaveGuard = () => !isDirty() || window.confirm('整包配置还有未保存的修改，确定离开吗？');
  setLeaveGuard?.(leaveGuard);
  registerCleanup?.(() => {
    setLeaveGuard?.(null);
  });

  paintPanel();
  paintHeaderState();
  paintSticky();
  paintAlert();
  await refreshPreview();
}
