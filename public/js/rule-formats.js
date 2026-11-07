/* D12 · 规则格式多生态输出弹窗：mihomo / sing-box / AdGuard 预览、复制与下载 */

import { api } from './api.js';
import { copyText, escapeHtml, icon, mountModal, toast } from './ui.js';

export const RULE_FORMAT_TABS = Object.freeze([
  { id: 'mihomo-text', label: 'mihomo 文本', ext: 'list' },
  { id: 'mihomo-yaml', label: 'mihomo YAML', ext: 'yaml' },
  { id: 'sing-box', label: 'sing-box', ext: 'sing-box.json' },
  { id: 'adguard', label: 'AdGuard DNS', ext: 'adguard.txt' },
]);

const DEFAULT_FORMAT = 'sing-box';
const DEFAULT_STRATEGY = 'REJECT';
const MAX_STRATEGY_LENGTH = 80;
// AdGuard 的策略筛选值是 mihomo 规则里的策略名，常见值放在 datalist 里供选择，也允许直接输入。
const STRATEGY_SUGGESTIONS = ['REJECT', 'REJECT-DROP', 'DIRECT', 'PASS'];
// 跳过项可能上千条（例如把策略切成 DIRECT），限制渲染行数，避免弹窗卡死。
const MAX_SKIP_ROWS = 200;

const FALLBACK_CONTENT_TYPES = {
  'mihomo-text': 'text/plain; charset=utf-8',
  'mihomo-yaml': 'text/yaml; charset=utf-8',
  'sing-box': 'application/json; charset=utf-8',
  adguard: 'text/plain; charset=utf-8',
};

const EXT_BY_FORMAT = Object.fromEntries(RULE_FORMAT_TABS.map((tab) => [tab.id, tab.ext]));

let instanceSeq = 0;

function formatInfo(format) {
  return RULE_FORMAT_TABS.find((tab) => tab.id === format) || RULE_FORMAT_TABS[2];
}

function normalizeStrategyValue(value) {
  const raw = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return raw ? raw.slice(0, MAX_STRATEGY_LENGTH) : DEFAULT_STRATEGY;
}

function sanitizeFileSlug(value) {
  const slug = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .trim();
  return slug || 'rules';
}

/**
 * 生成公开链接。
 * - mihomo 文本直接使用原 `.list` 链接；
 * - mihomo YAML 没有独立公开路径，返回空串；
 * - sing-box / AdGuard 把结尾 `.list` 换成 `.sing-box.json` / `.adguard.txt`；
 * - 有访问密钥时追加 `token`，AdGuard 再追加当前 `strategy`。
 */
export function ruleFormatPublicLink({
  publicBaseUrl = '',
  publicPath = '',
  format = DEFAULT_FORMAT,
  strategy = DEFAULT_STRATEGY,
  accessToken = '',
} = {}) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const raw = String(publicPath || '').trim();
  if (!raw) return '';
  if (format === 'mihomo-yaml') return '';

  const [rawPath, ...rawQueryParts] = raw.split('?');
  const existingQuery = rawQueryParts.join('?');
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  let targetPath = path;

  if (format === 'sing-box' || format === 'adguard') {
    if (!/\.list$/.test(path)) return '';
    const ext = format === 'sing-box' ? 'sing-box.json' : 'adguard.txt';
    targetPath = path.replace(/\.list$/, `.${ext}`);
  } else if (format !== 'mihomo-text') {
    return '';
  }

  const query = [];
  if (existingQuery) query.push(existingQuery);
  if (accessToken) query.push(`token=${encodeURIComponent(String(accessToken))}`);
  if (format === 'adguard') {
    query.push(`strategy=${encodeURIComponent(normalizeStrategyValue(strategy))}`);
  }
  return `${base}${targetPath}${query.length ? `?${query.join('&')}` : ''}`;
}

/** 下载文件名：`<slug>.<ext>`，ext 为 list / yaml / sing-box.json / adguard.txt。 */
export function ruleFormatFileName({ slug = '', format = DEFAULT_FORMAT } = {}) {
  const ext = EXT_BY_FORMAT[format] || 'txt';
  return `${sanitizeFileSlug(slug)}.${ext}`;
}

function isLegalEmptyOutput(format, content, stats) {
  const converted = Number(stats?.converted) || 0;
  if (converted > 0) return false;
  if (format === 'sing-box') {
    return String(content ?? '').trim() === '{"version":1,"rules":[]}';
  }
  // AdGuard 的空过滤器仍带注释头，converted=0 即为合法空文件。
  return format === 'adguard';
}

function downloadTextFile(content, filename, contentType) {
  const blob = new Blob([String(content ?? '')], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setHidden(element, hidden) {
  if (!element) return;
  element.hidden = hidden;
  // 父级 CSS 可能给元素设置 display，[hidden] 会被覆盖，这里再兜一层内联样式。
  element.style.display = hidden ? 'none' : '';
}

function skipRowHtml(entry) {
  const line = entry && entry.line !== undefined && entry.line !== null ? entry.line : '—';
  const type = entry && entry.type ? entry.type : '未知类型';
  const reason = entry && entry.reason ? entry.reason : '未提供原因';
  const source = entry && entry.source ? String(entry.source) : '';
  return `<div class="rule-format-skip">
    <span class="rule-format-skip-line">行 ${escapeHtml(line)}</span>
    <code class="rule-format-skip-type">${escapeHtml(type)}</code>
    <span class="rule-format-skip-reason">${escapeHtml(reason)}</span>
    ${source ? `<span class="rule-format-skip-source">来源：${escapeHtml(source)}</span>` : ''}
  </div>`;
}

export function openRuleFormats({ source, publicBaseUrl, onSessionExpired } = {}) {
  const isAggregate = source?.type === 'aggregate';
  const item = (isAggregate ? source?.aggregate : source?.resource) || null;
  if (!item || item.id === undefined || item.id === null) {
    toast('缺少规则来源，无法生成格式', 'error');
    return null;
  }

  const sourceId = item.id;
  const slug = String(item.slug || '');
  const publicPath = String(item.publicPath || `/rules/proxy/${slug || 'rules'}.list`);
  const accessToken = String(item.accessToken || '');
  const baseUrl = String(
    publicBaseUrl || (typeof location !== 'undefined' ? location.origin : '')
  ).replace(/\/+$/, '');
  const disabled =
    item.enabled === false || item.enabled === 0 || item.enabled === '0';

  let format = DEFAULT_FORMAT;
  let strategy = DEFAULT_STRATEGY;
  let data = null;
  let error = '';
  let loading = true;
  let requestSeq = 0;

  const strategyListId = `rule-format-strategy-options-${++instanceSeq}`;

  const tabsHtml = RULE_FORMAT_TABS.map((tab) => {
    const active = tab.id === format;
    return `<button type="button" class="rule-format-tab${active ? ' active' : ''}" role="tab" aria-selected="${active}" data-testid="rule-format-tab" data-rule-format-tab="${tab.id}">${escapeHtml(tab.label)}</button>`;
  }).join('');

  const strategyOptionsHtml = STRATEGY_SUGGESTIONS.map(
    (value) => `<option value="${escapeHtml(value)}"></option>`
  ).join('');

  const modal = mountModal({
    title: '规则格式',
    width: 880,
    bodyHtml: `
      <div class="rule-format" data-rule-format-root>
        <div class="rule-format-tabs" role="tablist" aria-label="规则输出格式">
          ${tabsHtml}
        </div>
        <div class="rule-format-meta">
          <label class="rule-format-strategy" data-rule-format-strategy-wrap hidden>
            <span>AdGuard 策略</span>
            <input type="text" class="rule-format-strategy-input" list="${escapeHtml(strategyListId)}" data-rule-format-strategy value="${escapeHtml(strategy)}" maxlength="${MAX_STRATEGY_LENGTH}" placeholder="${escapeHtml(DEFAULT_STRATEGY)}" spellcheck="false" autocomplete="off">
            <datalist id="${escapeHtml(strategyListId)}">${strategyOptionsHtml}</datalist>
          </label>
          <p class="rule-format-disabled-note" data-rule-format-disabled hidden>
            ${icon('alert', 14)}<span>已停用，公开链接返回 404，预览仍可查看</span>
          </p>
          <div class="rule-format-stats" data-rule-format-stats aria-live="polite"></div>
        </div>
        <div class="rule-format-content" data-rule-format-content></div>
      </div>`,
    footerHtml: `
      <div class="modal-foot-actions rule-format-actions">
        <button type="button" class="btn ghost" data-rule-format-close>关闭</button>
        <button type="button" class="btn ghost" data-rule-format-copy>${icon('copy', 14)}复制内容</button>
        <button type="button" class="btn ghost" data-rule-format-copy-link>${icon('link', 14)}复制链接</button>
        <button type="button" class="btn primary" data-rule-format-download>${icon('download', 14)}下载</button>
      </div>`,
    onClose: () => {
      // 关闭后丢弃仍在路上的响应，避免回写已卸载的 DOM。
      requestSeq += 1;
    },
  });

  const body = modal.bodyEl;
  const tabsEl = body.querySelector('.rule-format-tabs');
  const strategyWrap = body.querySelector('[data-rule-format-strategy-wrap]');
  const strategyInput = body.querySelector('[data-rule-format-strategy]');
  const disabledNote = body.querySelector('[data-rule-format-disabled]');
  const statsEl = body.querySelector('[data-rule-format-stats]');
  const contentEl = body.querySelector('[data-rule-format-content]');
  const copyBtn = modal.footerEl.querySelector('[data-rule-format-copy]');
  const linkBtn = modal.footerEl.querySelector('[data-rule-format-copy-link]');
  const downloadBtn = modal.footerEl.querySelector('[data-rule-format-download]');
  const closeBtn = modal.footerEl.querySelector('[data-rule-format-close]');

  const currentLink = () =>
    ruleFormatPublicLink({
      publicBaseUrl: baseUrl,
      publicPath,
      format,
      strategy,
      accessToken,
    });

  const updateActions = () => {
    const ready = !loading && !error && Boolean(data) && typeof data.content === 'string';
    if (copyBtn) copyBtn.disabled = !ready;
    if (downloadBtn) downloadBtn.disabled = !ready;
    if (linkBtn) {
      const link = currentLink();
      linkBtn.disabled = !link;
      linkBtn.title = link
        ? '复制公开链接'
        : format === 'mihomo-yaml'
          ? 'mihomo YAML 暂无独立公开链接'
          : '该格式暂无公开链接';
    }
  };

  const renderContent = () => {
    if (loading) {
      contentEl.innerHTML =
        '<div class="rule-format-loading" role="status" aria-live="polite">' +
        '<span class="rule-format-spinner" aria-hidden="true"></span>' +
        '<span>生成中…</span>' +
        '</div>';
      return;
    }
    if (error) {
      contentEl.innerHTML = `<div class="error-block rule-format-error" role="alert">
        <div class="rule-format-error-text">
          <strong>生成失败</strong>
          <span class="rule-format-error-message"></span>
        </div>
        <button type="button" class="btn small ghost" data-rule-format-retry>${icon('refresh', 14)}重试</button>
      </div>`;
      contentEl.querySelector('.rule-format-error-message').textContent = error;
      contentEl
        .querySelector('[data-rule-format-retry]')
        .addEventListener('click', () => void load());
      return;
    }
    if (!data) {
      contentEl.innerHTML =
        '<div class="rule-format-loading" role="status">尚未生成内容</div>';
      return;
    }

    const content = typeof data.content === 'string' ? data.content : '';
    const skipped = Array.isArray(data.skipped) ? data.skipped : [];
    const visible = skipped.slice(0, MAX_SKIP_ROWS);
    const hiddenCount = skipped.length - visible.length;
    const empty = isLegalEmptyOutput(format, content, data.stats);
    const skipRows = visible.map(skipRowHtml).join('');

    contentEl.innerHTML = `<div class="rule-format-preview-wrap">
        <pre class="rule-format-preview" tabindex="0" aria-label="${escapeHtml(formatInfo(format).label)} 预览"></pre>
      </div>
      ${empty ? '<p class="rule-format-empty-note">合法空文件，不是错误</p>' : ''}
      <section class="rule-format-skipped" aria-label="跳过项">
        <h3 class="rule-format-skipped-title">跳过项（${skipped.length}）</h3>
        ${
          skipRows
            ? `<div class="rule-format-skip-list">${skipRows}</div>`
            : '<p class="rule-format-skipped-empty">没有跳过项</p>'
        }
        ${hiddenCount > 0 ? `<p class="rule-format-skip-more">另有 ${hiddenCount} 条未列出</p>` : ''}
      </section>`;

    // 预览内容一律走 textContent，避免规则内容注入 DOM。
    contentEl.querySelector('.rule-format-preview').textContent = content;
  };

  const render = () => {
    tabsEl.querySelectorAll('[data-rule-format-tab]').forEach((button) => {
      const active = button.dataset.ruleFormatTab === format;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    setHidden(strategyWrap, format !== 'adguard');
    setHidden(disabledNote, !disabled);
    if (!loading && !error && data?.stats) {
      const converted = Number(data.stats.converted) || 0;
      const skipped = Number(data.stats.skipped) || 0;
      statsEl.textContent = `已转换 ${converted} 条 / 跳过 ${skipped} 条`;
    } else {
      statsEl.textContent = '';
    }
    renderContent();
    updateActions();
  };

  const load = async () => {
    const seq = ++requestSeq;
    loading = true;
    error = '';
    data = null;
    render();

    try {
      const params = isAggregate ? { aggregateId: sourceId } : { resourceId: sourceId };
      params.format = format;
      params.strategy = strategy;
      const result = await api.ruleFormatPreview(params);
      if (seq !== requestSeq) return;
      data = result && typeof result === 'object' ? result : {};
      loading = false;
      render();
    } catch (err) {
      if (seq !== requestSeq) return;
      if (err?.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      loading = false;
      error = String(err?.message || '规则格式无法解析');
      render();
    }
  };

  tabsEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-rule-format-tab]');
    if (!button) return;
    const next = button.dataset.ruleFormatTab;
    if (!next || next === format) return;
    format = next;
    void load();
  });

  strategyInput.addEventListener('change', () => {
    const next = normalizeStrategyValue(strategyInput.value);
    strategyInput.value = next;
    if (next === strategy) return;
    strategy = next;
    if (format === 'adguard') void load();
  });
  strategyInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    strategyInput.blur();
  });

  copyBtn.addEventListener('click', async () => {
    const content = data && typeof data.content === 'string' ? data.content : '';
    const ok = await copyText(content);
    toast(ok ? '已复制内容' : '复制失败，请手动选择预览内容', ok ? 'success' : 'error');
  });

  linkBtn.addEventListener('click', async () => {
    const link = currentLink();
    if (!link) {
      toast('该格式暂无公开链接', 'warn');
      return;
    }
    // 链接可能带访问密钥，禁止走隐藏 textarea 的兜底复制。
    const ok = await copyText(link, { fallback: !accessToken });
    toast(ok ? '已复制链接' : '无法自动复制链接，请手动复制', ok ? 'success' : 'error');
  });

  downloadBtn.addEventListener('click', () => {
    if (loading || error || !data || typeof data.content !== 'string') return;
    const filename = ruleFormatFileName({ slug, format });
    const contentType =
      data.contentType || FALLBACK_CONTENT_TYPES[format] || 'text/plain; charset=utf-8';
    downloadTextFile(data.content, filename, contentType);
    toast('已开始下载', 'success');
  });

  closeBtn.addEventListener('click', () => modal.close());

  void load();
  return modal;
}