/* D10 · 订阅清单（OPML）结构化编辑器：feed 增删改排序、公开链接与版本历史 */

import { api } from './api.js';
import {
  confirmDialog,
  copyText,
  escapeHtml,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';
import { openVersionHistory } from './versions.js';

const MAX_TITLE = 100;
const MAX_FEEDS = 500;
const MAX_CATEGORY = 50;
const MAX_URL = 1000;
const FEED_FIELDS = ['category', 'title', 'xmlUrl', 'htmlUrl'];

let instanceSeq = 0;

function asText(value) {
  return value === undefined || value === null ? '' : String(value);
}

function normalizeFeed(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    title: asText(source.title).trim(),
    xmlUrl: asText(source.xmlUrl).trim(),
    htmlUrl: asText(source.htmlUrl).trim(),
    category: asText(source.category).trim(),
  };
}

/** 解析资源内容；损坏时返回空清单并标记 broken。 */
function parseContent(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.feeds)) {
      return { broken: true, title: '', feeds: [] };
    }
    return {
      broken: false,
      title: asText(parsed.title).trim(),
      feeds: parsed.feeds.map(normalizeFeed),
    };
  } catch {
    return { broken: true, title: '', feeds: [] };
  }
}

function serializeDraft(title, feeds) {
  const payload = {
    version: 1,
    title: String(title || '').trim(),
    feeds: feeds.map((feed) => {
      const item = {
        title: feed.title.trim(),
        xmlUrl: feed.xmlUrl.trim(),
      };
      if (feed.htmlUrl.trim()) item.htmlUrl = feed.htmlUrl.trim();
      if (feed.category.trim()) item.category = feed.category.trim();
      return item;
    }),
  };
  return JSON.stringify(payload);
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function validateDraft(title, feeds) {
  const errors = [];
  const trimmedTitle = String(title || '').trim();
  if (!trimmedTitle) errors.push({ field: 'title', message: '清单标题不能为空' });
  else if (trimmedTitle.length > MAX_TITLE) {
    errors.push({ field: 'title', message: `清单标题不能超过 ${MAX_TITLE} 个字符` });
  }
  if (!feeds.length) {
    errors.push({ field: 'feeds', message: '至少需要 1 个订阅源' });
  }
  if (feeds.length > MAX_FEEDS) {
    errors.push({ field: 'feeds', message: `订阅源不能超过 ${MAX_FEEDS} 个` });
  }
  feeds.forEach((feed, index) => {
    const prefix = `feeds[${index}]`;
    if (!feed.title.trim()) {
      errors.push({ index, field: `${prefix}.title`, message: '订阅标题不能为空' });
    } else if (feed.title.trim().length > MAX_TITLE) {
      errors.push({
        index,
        field: `${prefix}.title`,
        message: `订阅标题不能超过 ${MAX_TITLE} 个字符`,
      });
    }
    if (!feed.xmlUrl.trim()) {
      errors.push({ index, field: `${prefix}.xmlUrl`, message: 'xmlUrl 不能为空' });
    } else if (feed.xmlUrl.trim().length > MAX_URL) {
      errors.push({ index, field: `${prefix}.xmlUrl`, message: 'xmlUrl 过长' });
    } else if (!isHttpUrl(feed.xmlUrl.trim())) {
      errors.push({
        index,
        field: `${prefix}.xmlUrl`,
        message: 'xmlUrl 必须是 http/https 且不能包含账号密码',
      });
    }
    if (feed.htmlUrl.trim()) {
      if (feed.htmlUrl.trim().length > MAX_URL) {
        errors.push({ index, field: `${prefix}.htmlUrl`, message: 'htmlUrl 过长' });
      } else if (!isHttpUrl(feed.htmlUrl.trim())) {
        errors.push({
          index,
          field: `${prefix}.htmlUrl`,
          message: 'htmlUrl 必须是 http/https 且不能包含账号密码',
        });
      }
    }
    if (feed.category.trim().length > MAX_CATEGORY) {
      errors.push({
        index,
        field: `${prefix}.category`,
        message: `分类不能超过 ${MAX_CATEGORY} 个字符`,
      });
    }
  });
  return errors;
}

function dedupeFeeds(feeds) {
  const seen = new Set();
  const kept = [];
  let duplicates = 0;
  for (const feed of feeds) {
    const key = feed.xmlUrl.trim();
    if (!key) {
      kept.push(feed);
      continue;
    }
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    kept.push(feed);
  }
  return { feeds: kept, duplicates };
}

function randomToken() {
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

function downloadTextFile(content, filename, contentType) {
  const blob = new Blob([content], { type: contentType });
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

export async function renderOpmlEditor({
  page,
  resource,
  publicBaseUrl = '',
  registerCleanup = () => {},
  setLeaveGuard = () => {},
  onSaved = () => {},
  onDeleted = () => {},
  onSessionExpired = () => {},
}) {
  const baseUrl = String(publicBaseUrl || location.origin).replace(/\/+$/, '');
  const parsed = parseContent(resource.content);
  let title = parsed.title;
  let feeds = parsed.feeds;
  let revision = resource.revision;
  let savedContent = serializeDraft(title, feeds);
  let broken = parsed.broken;
  let saving = false;
  let saveState = '已保存';
  const rowErrors = new Map();
  const datalistId = `opml-category-options-${++instanceSeq}`;

  const publicPath = resource.publicPath || `/opml/${resource.slug}.xml`;
  const token = () => asText(resource.accessToken);
  const publicUrl = () => {
    const query = token() ? `?token=${encodeURIComponent(token())}` : '';
    return `${baseUrl}${publicPath}${query}`;
  };
  const isDirty = () => serializeDraft(title, feeds) !== savedContent;
  const categories = () => {
    const list = [];
    const seen = new Set();
    for (const feed of feeds) {
      const value = feed.category.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      list.push(value);
    }
    return list;
  };

  document.title = `${resource.name} · Sub-Deck`;
  page.innerHTML = `
    <div class="editor-page opml-editor">
      <header class="editor-head">
        <button type="button" class="icon-btn" id="opml-back-btn" title="返回资源列表" aria-label="返回资源列表">${icon('chevronLeft', 18)}</button>
        <div class="editor-title">
          <div class="title-row">
            <h1 id="opml-title-head">${escapeHtml(resource.name)}</h1>
            <span class="kind-chip small kind-opml">${icon('scroll', 13)}订阅清单</span>
          </div>
          <div class="editor-sub">
            <code id="opml-path">${escapeHtml(publicPath)}</code>
            <span class="sub-dot">·</span>
            <span id="opml-save-state">${escapeHtml(saveState)}</span>
          </div>
        </div>
        <div class="editor-actions">
          <button type="button" class="btn ghost" id="opml-copy-link" title="复制公开链接">${icon('link', 15)}<span>链接</span></button>
          <button type="button" class="btn ghost" id="opml-history-btn" title="版本历史">${icon('clock', 15)}<span>历史</span></button>
          <button type="button" class="btn ghost" id="opml-settings-btn" title="资源设置">${icon('settings', 15)}<span>设置</span></button>
          <button type="button" class="btn primary" id="opml-save-btn" title="保存并发布（Ctrl+S）">${icon('save', 15)}<span>保存</span></button>
          <button type="button" class="icon-btn" id="opml-delete-btn" title="删除资源" aria-label="删除资源">${icon('trash', 18)}</button>
        </div>
      </header>

      <div class="opml-body">
        ${broken ? `<div class="opml-error-banner" role="alert">${icon('alert', 15)}<span>原有内容无法解析，已按空清单加载；保存后会覆盖原内容。</span></div>` : ''}
        <div id="opml-status-banners"></div>
        <section class="opml-card">
          <label class="field opml-title-field">
            <span>清单标题</span>
            <input id="opml-title" maxlength="${MAX_TITLE}" value="${escapeHtml(title)}" placeholder="例如：家庭订阅" autocomplete="off">
          </label>

          <div class="opml-feeds-head">
            <div>
              <h2>订阅源 <span class="opml-count" id="opml-feed-count">${feeds.length} / ${MAX_FEEDS}</span></h2>
              <p class="opml-hint">订阅地址会写入公开 OPML；如含私人 token，请开启访问密钥。</p>
            </div>
            <button type="button" class="btn small" id="opml-add-feed">${icon('plus', 14)}添加订阅</button>
          </div>
          <p class="form-error opml-form-error" id="opml-form-error" role="alert" hidden></p>
          <div class="opml-feed-list" id="opml-feed-list"></div>
          <datalist id="${datalistId}"></datalist>
        </section>

        <section class="opml-card opml-public">
          <div class="opml-public-info">
            <h2>公开链接</h2>
            <code>${escapeHtml(publicPath)}</code>
            <p>${token() ? '已开启访问密钥，复制/下载会自动带上 token。' : '未开启访问密钥，任何拿到链接的人都可以读取。'}</p>
          </div>
          <div class="opml-public-actions">
            <button type="button" class="btn small" id="opml-copy-public">${icon('link', 14)}复制链接</button>
            <button type="button" class="btn small ghost" id="opml-preview-btn">${icon('eye', 14)}预览</button>
            <button type="button" class="btn small ghost" id="opml-download-btn" ${resource.enabled ? '' : 'disabled'}>${icon('download', 14)}下载 OPML</button>
          </div>
        </section>
      </div>

      <footer class="editor-foot">
        <span id="opml-foot-stat">${feeds.length} 个订阅 · ${categories().length} 个分类</span>
        <span id="opml-foot-state">${escapeHtml(saveState)}</span>
        <span class="foot-hint">Ctrl / ⌘ + S 保存</span>
      </footer>
    </div>`;

  const titleInput = page.querySelector('#opml-title');
  const feedList = page.querySelector('#opml-feed-list');
  const feedCount = page.querySelector('#opml-feed-count');
  const datalist = page.querySelector(`#${datalistId}`);
  const formError = page.querySelector('#opml-form-error');
  const statusBanners = page.querySelector('#opml-status-banners');
  const downloadBtn = page.querySelector('#opml-download-btn');
  const publicHint = page.querySelector('.opml-public p');
  const saveBtn = page.querySelector('#opml-save-btn');
  const saveStateEl = page.querySelector('#opml-save-state');
  const footState = page.querySelector('#opml-foot-state');
  const footStat = page.querySelector('#opml-foot-stat');

  const updateSaveState = (value) => {
    saveState = value;
    saveStateEl.textContent = value;
    footState.textContent = value;
  };

  const renderStatusBanners = () => {
    statusBanners.innerHTML = resource.enabled
      ? ''
      : `<div class="opml-error-banner" role="status">${icon('info', 15)}<span>资源已停用，公开链接返回 404；预览仍可查看。</span></div>`;
    downloadBtn.disabled = !resource.enabled;
  };

  const applyAccessState = () => {
    publicHint.textContent = token()
      ? '已开启访问密钥，复制/下载会自动带上 token。'
      : '未开启访问密钥，任何拿到链接的人都可以读取。';
    renderStatusBanners();
  };

  const updateCounters = () => {
    feedCount.textContent = `${feeds.length} / ${MAX_FEEDS}`;
    footStat.textContent = `${feeds.length} 个订阅 · ${categories().length} 个分类`;
    const values = categories();
    datalist.innerHTML = values
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
  };

  const markDirty = () => {
    updateCounters();
    updateSaveState(isDirty() ? '未保存' : '已保存');
  };

  const clearErrors = () => {
    rowErrors.clear();
    formError.hidden = true;
    formError.textContent = '';
    feedList.querySelectorAll('.opml-feed.is-invalid').forEach((row) => {
      row.classList.remove('is-invalid');
    });
    feedList.querySelectorAll('[aria-invalid="true"]').forEach((input) => {
      input.removeAttribute('aria-invalid');
    });
    feedList.querySelectorAll('.opml-row-error').forEach((el) => el.remove());
  };

  const showErrors = (errors) => {
    clearErrors();
    const general = errors.filter((item) => item.index === undefined);
    if (general.length) {
      formError.hidden = false;
      formError.textContent = general.map((item) => item.message).join('；');
    }
    let firstRow = -1;
    for (const error of errors) {
      if (error.index === undefined) continue;
      if (!rowErrors.has(error.index)) rowErrors.set(error.index, []);
      rowErrors.get(error.index).push(error);
      if (firstRow < 0) firstRow = error.index;
    }
    for (const [index, list] of rowErrors) {
      const row = feedList.querySelector(`[data-opml-feed="${index}"]`);
      if (!row) continue;
      row.classList.add('is-invalid');
      const errorEl = document.createElement('p');
      errorEl.className = 'opml-row-error';
      errorEl.textContent = list.map((item) => item.message).join('；');
      row.appendChild(errorEl);
      list.forEach((item) => {
        const field = item.field.split('.').pop();
        const input = row.querySelector(`[data-opml-field="${field}"]`);
        input?.setAttribute('aria-invalid', 'true');
      });
    }
    if (firstRow >= 0) {
      feedList
        .querySelector(`[data-opml-feed="${firstRow}"] [aria-invalid="true"]`)
        ?.focus();
    }
  };

  const feedHtml = (feed, index) => `
    <article class="opml-feed" data-opml-feed="${index}">
      <div class="opml-feed-head">
        <span class="opml-feed-index">#${index + 1}</span>
        <div class="opml-feed-actions">
          <button type="button" class="icon-btn" data-opml-move="up" data-index="${index}" title="上移" aria-label="上移第 ${index + 1} 个订阅" ${index === 0 ? 'disabled' : ''}>${icon('arrowUp', 16)}</button>
          <button type="button" class="icon-btn" data-opml-move="down" data-index="${index}" title="下移" aria-label="下移第 ${index + 1} 个订阅" ${index === feeds.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 16)}</button>
          <button type="button" class="icon-btn opml-danger" data-opml-remove="${index}" title="删除订阅" aria-label="删除第 ${index + 1} 个订阅">${icon('trash', 16)}</button>
        </div>
      </div>
      <div class="opml-feed-grid">
        <label class="field">
          <span>分类</span>
          <input data-opml-field="category" data-index="${index}" list="${datalistId}" maxlength="${MAX_CATEGORY}" value="${escapeHtml(feed.category)}" placeholder="可选，如：科技" autocomplete="off">
        </label>
        <label class="field">
          <span>订阅标题</span>
          <input data-opml-field="title" data-index="${index}" maxlength="${MAX_TITLE}" value="${escapeHtml(feed.title)}" placeholder="例如：少数派" autocomplete="off">
        </label>
        <label class="field opml-feed-url">
          <span>xmlUrl</span>
          <input data-opml-field="xmlUrl" data-index="${index}" maxlength="${MAX_URL}" value="${escapeHtml(feed.xmlUrl)}" placeholder="https://example.com/feed.xml" autocomplete="off" spellcheck="false">
        </label>
        <label class="field opml-feed-url">
          <span>htmlUrl（可选）</span>
          <input data-opml-field="htmlUrl" data-index="${index}" maxlength="${MAX_URL}" value="${escapeHtml(feed.htmlUrl)}" placeholder="https://example.com" autocomplete="off" spellcheck="false">
        </label>
      </div>
    </article>`;

  const renderFeeds = () => {
    clearErrors();
    if (!feeds.length) {
      feedList.innerHTML = `<div class="empty opml-empty">
        <div class="empty-icon">${icon('scroll', 24)}</div>
        <h3>还没有订阅源</h3>
        <p>添加第一条 RSS / Atom / 播客订阅，保存后会生成 OPML 公开链接。</p>
        <button type="button" class="btn primary" id="opml-empty-add">${icon('plus', 15)}添加第一条订阅</button>
      </div>`;
      feedList.querySelector('#opml-empty-add').addEventListener('click', addFeed);
    } else {
      feedList.innerHTML = feeds.map(feedHtml).join('');
    }
    markDirty();
  };

  function addFeed() {
    feeds.push({ title: '', xmlUrl: '', htmlUrl: '', category: '' });
    renderFeeds();
    const last = feedList.querySelector(`[data-opml-feed="${feeds.length - 1}"]`);
    last?.scrollIntoView({ block: 'nearest' });
    last?.querySelector('[data-opml-field="title"]')?.focus();
  }

  titleInput.addEventListener('input', () => {
    title = titleInput.value;
    markDirty();
  });

  feedList.addEventListener('input', (event) => {
    const input = event.target.closest('[data-opml-field]');
    if (!input) return;
    const index = Number(input.dataset.index);
    const field = input.dataset.opmlField;
    if (!Number.isInteger(index) || !FEED_FIELDS.includes(field) || !feeds[index]) return;
    feeds[index][field] = input.value;
    markDirty();
  });

  feedList.addEventListener('click', (event) => {
    const moveBtn = event.target.closest('[data-opml-move]');
    if (moveBtn) {
      const index = Number(moveBtn.dataset.index);
      const delta = moveBtn.dataset.opmlMove === 'up' ? -1 : 1;
      const target = index + delta;
      if (target < 0 || target >= feeds.length) return;
      [feeds[index], feeds[target]] = [feeds[target], feeds[index]];
      renderFeeds();
      feedList
        .querySelector(`[data-opml-feed="${target}"] [data-opml-move="${moveBtn.dataset.opmlMove}"]`)
        ?.focus();
      return;
    }
    const removeBtn = event.target.closest('[data-opml-remove]');
    if (removeBtn) {
      const index = Number(removeBtn.dataset.opmlRemove);
      if (!Number.isInteger(index) || !feeds[index]) return;
      feeds.splice(index, 1);
      renderFeeds();
      return;
    }
  });

  const refreshEditorFromResource = (next) => {
    resource = next;
    revision = next.revision;
    const nextParsed = parseContent(next.content);
    title = nextParsed.title;
    feeds = nextParsed.feeds;
    broken = nextParsed.broken;
    savedContent = serializeDraft(title, feeds);
    titleInput.value = title;
    renderFeeds();
    updateSaveState('已保存');
  };

  const save = async () => {
    if (saving) return;
    const deduped = dedupeFeeds(feeds);
    const errors = validateDraft(title, deduped.feeds);
    if (errors.length) {
      showErrors(errors);
      toast(errors[0].message, 'error');
      return;
    }
    if (deduped.duplicates) {
      feeds = deduped.feeds;
      renderFeeds();
      toast(`已自动去重 ${deduped.duplicates} 条（保留首次）`, 'warn', 4600);
    }
    saving = true;
    saveBtn.disabled = true;
    updateSaveState('保存中…');
    try {
      const content = serializeDraft(title, feeds);
      const data = await api.updateResource(resource.id, { content, revision });
      resource = data.resource || resource;
      revision = resource.revision;
      refreshEditorFromResource(resource);
      if (Array.isArray(data.warnings) && data.warnings.length) {
        toast(data.warnings[0], 'warn', 5200);
      } else {
        toast(`订阅清单已保存（${feeds.length} 个订阅）`, 'success');
      }
      onSaved(resource);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired();
        return;
      }
      if (err.status === 409) {
        updateSaveState('未保存');
        const ok = await confirmDialog({
          title: '资源已在其他地方被修改',
          message: '继续保存会用当前页面内容覆盖服务器上的新版本。也可以先重新加载最新内容。',
          confirmText: '仍然保存',
          cancelText: '取消',
        });
        if (ok) {
          try {
            const content = serializeDraft(title, feeds);
            const data = await api.updateResource(resource.id, { content, force: true });
            refreshEditorFromResource(data.resource || resource);
            onSaved(resource);
            toast('已强制保存', 'success');
          } catch (forceErr) {
            if (forceErr.status === 401) return onSessionExpired();
            toast(forceErr.message || '保存失败', 'error', 5200);
            updateSaveState('保存失败');
          }
        } else {
          const reload = await confirmDialog({
            title: '重新加载最新内容',
            message: '重新加载会丢弃当前页面未保存的修改。',
            confirmText: '重新加载',
            danger: true,
          });
          if (reload) {
            try {
              const data = await api.resource(resource.id);
              refreshEditorFromResource(data.resource);
              toast('已加载服务器最新内容', 'info');
            } catch (reloadErr) {
              if (reloadErr.status === 401) return onSessionExpired();
              toast(reloadErr.message || '加载失败', 'error');
            }
          }
        }
        return;
      }
      const detail =
        err.data?.errorDetails?.map((item) => item.message).filter(Boolean) || [];
      toast(detail[0] || err.message || '保存失败', 'error', 5200);
      updateSaveState('保存失败');
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  };

  const copyLink = async () => {
    const url = publicUrl();
    const ok = await copyText(url);
    toast(ok ? '公开链接已复制' : `复制失败，请手动复制：${url}`, ok ? 'success' : 'error', ok ? 3200 : 8000);
  };

  const fetchPublicXml = async () => {
    if (!resource.enabled) {
      toast('资源已停用，公开链接返回 404', 'warn');
      return '';
    }
    try {
      const response = await fetch(publicUrl(), { cache: 'no-store' });
      if (!response.ok) {
        toast(`读取 OPML 失败（${response.status}）`, 'error');
        return '';
      }
      return await response.text();
    } catch {
      toast('读取 OPML 失败，请检查网络', 'error');
      return '';
    }
  };

  const openPreview = async () => {
    const xml = await fetchPublicXml();
    if (!xml) return;
    const modal = mountModal({
      title: 'OPML 预览',
      subtitle: `${feeds.length} 个订阅 · ${categories().length} 个分类`,
      width: 760,
      bodyHtml: `
        <pre class="opml-preview" tabindex="0" aria-label="OPML XML 预览"></pre>
        <div class="modal-foot-actions opml-preview-actions">
          <button type="button" class="btn ghost" data-opml-preview-copy>${icon('copy', 14)}复制 XML</button>
          <button type="button" class="btn primary" data-opml-preview-download>${icon('download', 14)}下载</button>
        </div>`,
    });
    modal.bodyEl.querySelector('.opml-preview').textContent = xml;
    modal.bodyEl.querySelector('[data-opml-preview-copy]').addEventListener('click', async () => {
      const ok = await copyText(xml);
      toast(ok ? 'OPML 已复制' : '复制失败，请手动选择内容', ok ? 'success' : 'error');
    });
    modal.bodyEl.querySelector('[data-opml-preview-download]').addEventListener('click', () => {
      downloadTextFile(xml, `${resource.slug}.xml`, 'application/xml;charset=utf-8');
      toast('已开始下载', 'success');
    });
    registerCleanup(() => modal.close());
  };

  const openSettings = () => {
    const tokenEnabled = Boolean(token());
    const modal = mountModal({
      title: '订阅清单设置',
      subtitle: '修改发布状态与访问密钥；保存后立即生效。',
      width: 640,
      bodyHtml: `
        <label class="switch-row">
          <input type="checkbox" id="opml-set-enabled" ${resource.enabled ? 'checked' : ''}>
          <span>发布到公开链接</span>
        </label>
        <div class="secure-box">
          <label class="switch-row">
            <input type="checkbox" id="opml-token-enabled" ${tokenEnabled ? 'checked' : ''}>
            <span>启用访问密钥</span>
          </label>
          <div class="token-row">
            <input id="opml-set-token" value="${escapeHtml(token())}" placeholder="至少 6 个字符" spellcheck="false" autocomplete="off" ${tokenEnabled ? '' : 'disabled'}>
            <button type="button" class="btn small" id="opml-gen-token">随机生成</button>
          </div>
          <small>启用后，公开链接需追加 <code>?token=密钥</code>；下载和复制会自动带上。</small>
        </div>
        <p class="form-error" id="opml-set-error" hidden></p>`,
      footerHtml: '<button type="button" class="btn ghost" data-cancel>取消</button><button type="button" class="btn primary" data-apply>保存设置</button>',
    });
    const enabledInput = modal.bodyEl.querySelector('#opml-set-enabled');
    const tokenCheckbox = modal.bodyEl.querySelector('#opml-token-enabled');
    const tokenInput = modal.bodyEl.querySelector('#opml-set-token');
    const errorEl = modal.bodyEl.querySelector('#opml-set-error');
    tokenCheckbox.addEventListener('change', () => {
      tokenInput.disabled = !tokenCheckbox.checked;
      if (tokenCheckbox.checked && !tokenInput.value) tokenInput.value = randomToken();
    });
    modal.bodyEl.querySelector('#opml-gen-token').addEventListener('click', () => {
      tokenCheckbox.checked = true;
      tokenInput.disabled = false;
      tokenInput.value = randomToken();
    });
    modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-apply]').addEventListener('click', async () => {
      const nextToken = tokenCheckbox.checked ? tokenInput.value.trim() : '';
      if (nextToken && nextToken.length < 6) {
        errorEl.hidden = false;
        errorEl.textContent = '访问密钥至少 6 个字符';
        return;
      }
      try {
        const data = await api.updateResource(resource.id, {
          enabled: enabledInput.checked,
          accessToken: nextToken,
        });
        resource = data.resource || resource;
        revision = resource.revision;
        modal.close();
        applyAccessState();
        onSaved(resource);
        toast('设置已保存', 'success');
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          onSessionExpired();
          return;
        }
        errorEl.hidden = false;
        errorEl.textContent = err.message || '保存失败';
      }
    });
    registerCleanup(() => modal.close());
  };

  const openHistory = () => {
    const panel = openVersionHistory({
      resourceId: resource.id,
      getResource: () => ({ ...resource, content: serializeDraft(title, feeds) }),
      getRevision: () => revision,
      isDirty,
      reloadResource: async () => {
        const data = await api.resource(resource.id);
        refreshEditorFromResource(data.resource);
        return resource;
      },
      onSessionExpired,
    });
    if (panel) registerCleanup(() => panel.closeImmediately());
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: '删除订阅清单',
      message: '删除后公开链接会返回 404，版本历史也会一并删除，确定继续吗？',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteResource(resource.id);
      toast('订阅清单已删除', 'success');
      onDeleted();
    } catch (err) {
      if (err.status === 401) return onSessionExpired();
      toast(err.message || '删除失败', 'error');
    }
  };

  page.querySelector('#opml-back-btn').addEventListener('click', () => {
    if (isDirty() && !window.confirm('编辑器还有未保存的修改，确定离开吗？')) return;
    location.hash = '#/opml';
  });
  page.querySelector('#opml-add-feed').addEventListener('click', addFeed);
  page.querySelector('#opml-copy-link').addEventListener('click', copyLink);
  page.querySelector('#opml-copy-public').addEventListener('click', copyLink);
  page.querySelector('#opml-preview-btn').addEventListener('click', () => void openPreview());
  page.querySelector('#opml-download-btn').addEventListener('click', async () => {
    const xml = await fetchPublicXml();
    if (!xml) return;
    downloadTextFile(xml, `${resource.slug}.xml`, 'application/xml;charset=utf-8');
    toast('已开始下载', 'success');
  });
  page.querySelector('#opml-save-btn').addEventListener('click', () => void save());
  page.querySelector('#opml-settings-btn').addEventListener('click', openSettings);
  page.querySelector('#opml-history-btn').addEventListener('click', openHistory);
  page.querySelector('#opml-delete-btn').addEventListener('click', () => void remove());

  const setLeaveGuardForEditor = () =>
    setLeaveGuard(() => !isDirty() || window.confirm('编辑器还有未保存的修改，确定离开吗？'));
  setLeaveGuardForEditor();
  const onBeforeUnload = (event) => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  const onKeyDown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  registerCleanup(() => {
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('keydown', onKeyDown);
    setLeaveGuard(null);
  });

  applyAccessState();
  renderFeeds();
  if (broken) toast('原有内容无法解析，已按空清单加载', 'warn', 5200);
}
