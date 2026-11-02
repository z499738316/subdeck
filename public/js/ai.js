import { api } from './api.js';
import { icon, escapeHtml, toast, confirmDialog, copyText, formatBytes } from './ui.js';
import { renderDiff } from './diff.js';

const KIND_OPTIONS = [
  { value: '', label: '自动判断类型' },
  { value: 'mihomo_rules', label: 'Nikki 规则集' },
  { value: 'tvbox_json', label: 'TVBox 源' },
  { value: 'raw', label: '通用文件' },
];

const KIND_LABELS = {
  mihomo_rules: 'Nikki 规则集',
  tvbox_json: 'TVBox 源',
  raw: '通用文件',
};

const SUGGESTIONS = {
  edit_mihomo_rules: ['检查规则是否有语法问题', '整理规则并加上分组注释', '补充常见流媒体代理规则'],
  edit_tvbox_json: ['检查 JSON 结构是否完整', '把站点按名称排序', '补全站点缺失的字段'],
  edit_raw: ['检查并优化这份内容', '按两空格缩进整理'],
  create_mihomo_rules: ['生成一份常用代理规则集', '生成一份局域网直连规则集', '生成流媒体分流规则'],
  create_tvbox_json: ['生成 TVBox 基础配置', '生成一份直播源配置结构'],
  create_raw: ['生成一份通用配置文件'],
  create_default: ['生成一份常用代理规则集', '生成 TVBox 基础配置', '生成一份直播源配置'],
};

let activeAssistant = null;

function loadHistory(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .slice(-40)
      .map((m, i) => ({ ...m, id: m.id || `${Date.now()}-${i}` }));
  } catch {
    return [];
  }
}

function saveHistory(key, history) {
  try {
    localStorage.setItem(key, JSON.stringify(history.slice(-40)));
  } catch {
    try {
      localStorage.setItem(key, JSON.stringify(history.slice(-12)));
    } catch {
      /* 存储空间不足时放弃持久化 */
    }
  }
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function toApiMessages(history) {
  return history
    .filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.failed))
    .slice(-16)
    .map((m) => {
      if (m.role === 'user') return { role: 'user', content: m.content };
      const proposal = m.proposal
        ? { summary: m.proposal.summary, content: String(m.proposal.content).slice(0, 12000) }
        : null;
      const newResource = m.newResource
        ? {
            name: m.newResource.name,
            kind: m.newResource.kind,
            behavior: m.newResource.behavior,
            format: m.newResource.format,
            content: String(m.newResource.content || '').slice(0, 12000),
          }
        : null;
      return {
        role: 'assistant',
        content: JSON.stringify({ reply: m.reply || '', proposal, new_resource: newResource }),
      };
    });
}

function truncatePreview(text, max = 4000) {
  const str = String(text || '');
  if (str.length <= max) return str;
  return `${str.slice(0, max)}\n\n…（预览已截断）`;
}

/* 把 AI 助手挂到指定容器里，作为普通页面使用。 */
export function mountAiAssistant(container, options = {}) {
  if (!container) throw new Error('AI 助手容器不存在');
  return openAiAssistant({ ...options, mount: container });
}

export function openAiAssistant(options = {}) {
  if (activeAssistant) activeAssistant.close();

  const inline = Boolean(options.mount);
  const mode = options.mode === 'create' ? 'create' : 'edit';
  const resource = options.resource || null;
  const storageKey = `subdeck:ai:${mode}:${mode === 'edit' && resource ? resource.id : 'new'}`;
  const aiConfigured = Boolean(options.aiConfigured);
  let history = loadHistory(storageKey);
  let busy = false;
  let abortController = null;
  let desiredKind = options.defaultKind || '';
  let closed = false;

  const backdrop = inline ? null : document.createElement('div');
  if (backdrop) {
    backdrop.className = 'ai-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
  }

  const screen = document.createElement(inline ? 'div' : 'section');
  screen.className = inline ? 'ai-workspace' : 'ai-screen';
  if (!inline) {
    screen.setAttribute('role', 'dialog');
    screen.setAttribute('aria-modal', 'true');
    screen.setAttribute('aria-label', 'AI 助手');
  }

  const workspaceHtml = `
    <div class="ai-scroll">
      <div class="ai-body">
        <div class="ai-messages" data-ai-messages></div>
      </div>
    </div>
    <div class="ai-compose-wrap">
      <div class="ai-compose">
        ${
          mode === 'create'
            ? `<div class="ai-kind-row">
                <span>目标类型</span>
                <select data-ai-kind>
                  ${KIND_OPTIONS.map(
                    (opt) =>
                      `<option value="${opt.value}" ${opt.value === desiredKind ? 'selected' : ''}>${opt.label}</option>`
                  ).join('')}
                </select>
              </div>`
            : ''
        }
        <div class="ai-suggestions" data-ai-suggestions></div>
        <div class="ai-input-wrap">
          <textarea data-ai-input rows="1" placeholder="${
            mode === 'edit' ? '描述要修改的内容，例如：增加 Netflix 走代理的规则…' : '描述你需要的配置，例如：生成一份常见流媒体规则集…'
          }" ${aiConfigured ? '' : 'disabled'}></textarea>
          <button type="button" class="btn primary" data-ai-send title="发送" ${aiConfigured ? '' : 'disabled'}>
            ${icon('send', 16)}
          </button>
        </div>
        <div class="ai-hint">Enter 发送 · Shift + Enter 换行 · AI 建议确认后才会写入</div>
      </div>
    </div>`;

  screen.innerHTML = inline
    ? workspaceHtml
    : `<header class="ai-head">
        <div class="ai-head-inner">
          <button type="button" class="ai-back" data-ai-close title="关闭" aria-label="关闭 AI 助手">
            ${icon('x', 17)}<span>关闭</span>
          </button>
          <div class="ai-title">
            <span class="ai-orb">${icon('sparkles', 17)}</span>
            <div>
              <strong>AI 助手</strong>
              <span>${mode === 'edit' && resource ? escapeHtml(resource.name) : '生成新配置'}</span>
            </div>
          </div>
          <div class="ai-head-actions">
            <button type="button" class="ai-head-btn" data-ai-clear title="清空对话">${icon('trash', 16)}<span>清空</span></button>
          </div>
        </div>
      </header>
      ${workspaceHtml}`;

  if (inline) {
    options.mount.replaceChildren(screen);
  } else {
    document.body.appendChild(backdrop);
    document.body.appendChild(screen);
    document.documentElement.classList.add('ai-open');
  }

  const scrollEl = screen.querySelector('.ai-scroll');
  const messagesEl = screen.querySelector('[data-ai-messages]');
  const inputEl = screen.querySelector('[data-ai-input]');
  const sendBtn = screen.querySelector('[data-ai-send]');
  const suggestionsEl = screen.querySelector('[data-ai-suggestions]');
  const kindSelect = screen.querySelector('[data-ai-kind]');

  function suggestionKey() {
    if (mode === 'edit' && resource) return `edit_${resource.kind}`;
    if (desiredKind) return `create_${desiredKind}`;
    return 'create_default';
  }

  function renderSuggestions() {
    if (!aiConfigured || busy || history.length > 0) {
      suggestionsEl.innerHTML = '';
      return;
    }
    const items = SUGGESTIONS[suggestionKey()] || SUGGESTIONS.create_default;
    suggestionsEl.innerHTML = items
      .map((text) => `<button type="button" class="ai-chip" data-suggestion="${escapeHtml(text)}">${escapeHtml(text)}</button>`)
      .join('');
  }

  function proposalCard(message, index) {
    const isEdit = mode === 'edit';
    return `
      <div class="ai-proposal" data-msg-index="${index}">
        <div class="ai-proposal-head">
          ${icon('sparkles', 14)}
          <span>${isEdit ? '修改建议' : '配置内容'}</span>
          <span class="proposal-stats" data-stats></span>
        </div>
        <div class="ai-proposal-body">${escapeHtml(message.proposal.summary || '')}</div>
        <div class="ai-proposal-actions">
          <button type="button" class="btn small ghost" data-diff-toggle>查看差异</button>
          ${
            isEdit
              ? `<button type="button" class="btn small primary" data-apply ${message.applied ? 'disabled' : ''}>${
                  message.applied ? '已应用到编辑器' : '应用到编辑器'
                }</button>`
              : `<button type="button" class="btn small ghost" data-copy-proposal>复制内容</button>`
          }
        </div>
        <div class="proposal-diff" hidden></div>
        <p class="proposal-error" hidden></p>
      </div>`;
  }

  function newResourceCard(message, index) {
    const nr = message.newResource;
    return `
      <div class="ai-proposal ai-new-resource" data-msg-index="${index}">
        <div class="ai-proposal-head">${icon('file', 14)}<span>新配置建议</span></div>
        <div class="ai-proposal-body">
          <div class="ai-resource-name">${escapeHtml(nr.name)}</div>
          <div class="ai-resource-meta">
            <span class="kind-chip small kind-${nr.kind === 'mihomo_rules' ? 'mihomo' : nr.kind === 'tvbox_json' ? 'tvbox' : 'raw'}">${KIND_LABELS[nr.kind] || nr.kind}</span>
            <span>${formatBytes(new Blob([nr.content || '']).size)}</span>
          </div>
        </div>
        <div class="ai-proposal-actions">
          <button type="button" class="btn small ghost" data-preview-toggle>预览内容</button>
          <button type="button" class="btn small primary" data-create ${message.created ? 'disabled' : ''}>${
            message.created ? '已创建' : '创建资源'
          }</button>
        </div>
        <pre class="ai-preview" hidden>${escapeHtml(truncatePreview(nr.content))}</pre>
        <p class="proposal-error" hidden></p>
      </div>`;
  }

  function messageHtml(message, index) {
    if (message.role === 'user') {
      return `<div class="ai-msg user"><div class="ai-bubble">${escapeHtml(message.content)}</div></div>`;
    }
    const parts = [
      `<div class="ai-msg assistant"><div class="ai-avatar">${icon('sparkles', 14)}</div><div class="ai-msg-col">`,
      `<div class="ai-bubble">${escapeHtml(message.reply || '')}</div>`,
    ];
    if (message.proposal) parts.push(proposalCard(message, index));
    if (message.newResource) parts.push(newResourceCard(message, index));
    parts.push('</div></div>');
    return parts.join('');
  }

  function renderMessages() {
    const notice = !aiConfigured
      ? `<div class="ai-notice">${icon('alert', 17)}<div><strong>AI 尚未配置</strong><span>请先在设置中填写接口地址、模型与 API Key。</span><button type="button" class="link-btn" data-go-settings>前往设置</button></div></div>`
      : '';

    const empty = `<div class="ai-empty">
      <div class="ai-empty-icon">${icon('sparkles', 22)}</div>
      <h3>${mode === 'edit' ? '一起打磨这份配置' : '描述你需要的配置'}</h3>
      <p>${mode === 'edit' ? 'AI 会读取当前内容，给出完整修改建议，由你确认后写入编辑器。' : 'AI 将生成名称与完整内容，确认后创建资源。'}</p>
    </div>`;

    messagesEl.innerHTML =
      notice + (history.length ? history.map((m, i) => messageHtml(m, i)).join('') : empty) + (busy ? typingHtml() : '');
    scrollToBottom();
    renderSuggestions();
    updateSendButton();
    if (typeof options.onHistoryChange === 'function') {
      try {
        options.onHistoryChange(history.length);
      } catch {
        /* 页面状态回调失败不影响对话 */
      }
    }
  }

  function typingHtml() {
    return `<div class="ai-msg assistant"><div class="ai-avatar">${icon('sparkles', 14)}</div><div class="ai-bubble typing"><i></i><i></i><i></i></div></div>`;
  }

  function updateSendButton() {
    if (!aiConfigured) return;
    sendBtn.innerHTML = busy ? icon('stop', 15) : icon('send', 16);
    sendBtn.title = busy ? '停止' : '发送';
  }

  function scrollToBottom() {
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function setBusy(value) {
    busy = value;
    inputEl.disabled = !aiConfigured || busy;
    updateSendButton();
  }

  async function send(text) {
    const content = String(text || '').trim();
    if (!content || busy || !aiConfigured) return;

    history.push({ id: uid(), role: 'user', content, createdAt: Date.now() });
    saveHistory(storageKey, history);
    renderMessages();
    inputEl.value = '';
    inputEl.style.height = 'auto';
    setBusy(true);
    renderMessages();

    abortController = new AbortController();
    try {
      const result = await api.aiChat(
        {
          resourceId: mode === 'edit' && resource ? resource.id : undefined,
          messages: toApiMessages(history),
          currentContent: mode === 'edit' && typeof options.getContent === 'function' ? options.getContent() : undefined,
          desiredKind: mode === 'create' ? desiredKind || undefined : undefined,
        },
        { signal: abortController.signal }
      );

      history.push({
        id: uid(),
        role: 'assistant',
        reply: result.reply,
        proposal: result.proposal || null,
        newResource: result.newResource || null,
        model: result.model || '',
        createdAt: Date.now(),
      });
      saveHistory(storageKey, history);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        toast('已停止生成', 'info');
      } else {
        history.push({
          id: uid(),
          role: 'assistant',
          failed: true,
          reply: err?.message || 'AI 请求失败',
          createdAt: Date.now(),
        });
        saveHistory(storageKey, history);
      }
    } finally {
      abortController = null;
      setBusy(false);
      renderMessages();
      inputEl.focus();
    }
  }

  function currentContent() {
    if (typeof options.getContent === 'function') {
      try {
        return options.getContent() || '';
      } catch {
        return '';
      }
    }
    return resource?.content || '';
  }

  async function handleApply(card, index) {
    const message = history[index];
    if (!message?.proposal) return;
    if (message.applied) return;
    if (!resource && mode === 'edit') return;

    if (typeof options.onApply === 'function') {
      options.onApply(message.proposal.content, message.proposal);
      message.applied = true;
      saveHistory(storageKey, history);
      const button = card.querySelector('[data-apply]');
      if (button) {
        button.disabled = true;
        button.textContent = '已应用到编辑器';
      }
      toast('已应用到编辑器，确认内容后保存', 'success');
    }
  }

  async function handleCreate(card, index) {
    const message = history[index];
    if (!message?.newResource || message.created) return;
    const button = card.querySelector('[data-create]');
    const errorEl = card.querySelector('.proposal-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (button) {
      button.disabled = true;
      button.textContent = '创建中…';
    }
    try {
      const payload = {
        name: message.newResource.name,
        slug: message.newResource.slug,
        kind: message.newResource.kind,
        behavior: message.newResource.behavior,
        format: message.newResource.format,
        interval: 86400,
        description: '由 AI 生成',
        content: message.newResource.content,
        accessToken: '',
        enabled: true,
      };
      const result = await api.createResource(payload);
      message.created = true;
      saveHistory(storageKey, history);
      toast('资源已创建', 'success');
      close();
      if (typeof options.onCreated === 'function') options.onCreated(result.resource);
    } catch (err) {
      if (button) {
        button.disabled = false;
        button.textContent = '创建资源';
      }
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent = err?.message || '创建失败';
      }
    }
  }

  async function handleDiffToggle(card, button) {
    const index = Number(card.dataset.msgIndex);
    const message = history[index];
    if (!message?.proposal) return;
    const box = card.querySelector('.proposal-diff');
    if (!box.hidden) {
      box.hidden = true;
      button.textContent = '查看差异';
      return;
    }
    const diff = renderDiff(currentContent(), message.proposal.content);
    box.innerHTML = diff.html;
    box.hidden = false;
    button.textContent = '收起差异';
    const stats = card.querySelector('[data-stats]');
    if (stats) {
      stats.innerHTML = `<span class="diff-add">+${diff.adds}</span> <span class="diff-del">−${diff.dels}</span>`;
    }
  }

  async function clear() {
    if (!history.length) return;
    const ok = await confirmDialog({
      title: '清空对话',
      message: '清空后 AI 将无法看到之前的讨论记录，但不会影响已保存的配置。',
      confirmText: '清空',
      danger: true,
    });
    if (!ok) return;
    history = [];
    saveHistory(storageKey, history);
    renderMessages();
    toast('对话已清空', 'success');
  }

  /* 事件绑定 */
  backdrop?.addEventListener('click', () => close());
  screen.querySelector('[data-ai-close]')?.addEventListener('click', () => close());
  screen.querySelector('[data-ai-clear]')?.addEventListener('click', clear);

  sendBtn.addEventListener('click', () => {
    if (busy) {
      abortController?.abort();
      return;
    }
    send(inputEl.value);
  });

  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send(inputEl.value);
    }
  });

  inputEl.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
  });

  suggestionsEl.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-suggestion]');
    if (!chip) return;
    inputEl.value = chip.dataset.suggestion;
    inputEl.focus();
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
  });

  messagesEl.addEventListener('click', async (event) => {
    const settingsBtn = event.target.closest('[data-go-settings]');
    if (settingsBtn) {
      close();
      location.hash = '#/settings';
      return;
    }
    const diffBtn = event.target.closest('[data-diff-toggle]');
    if (diffBtn) {
      const card = diffBtn.closest('[data-msg-index]');
      await handleDiffToggle(card, diffBtn);
      return;
    }
    const applyBtn = event.target.closest('[data-apply]');
    if (applyBtn) {
      const card = applyBtn.closest('[data-msg-index]');
      await handleApply(card, Number(card.dataset.msgIndex));
      return;
    }
    const createBtn = event.target.closest('[data-create]');
    if (createBtn) {
      const card = createBtn.closest('[data-msg-index]');
      await handleCreate(card, Number(card.dataset.msgIndex));
      return;
    }
    const previewBtn = event.target.closest('[data-preview-toggle]');
    if (previewBtn) {
      const card = previewBtn.closest('[data-msg-index]');
      const pre = card.querySelector('.ai-preview');
      if (pre) {
        pre.hidden = !pre.hidden;
        previewBtn.textContent = pre.hidden ? '预览内容' : '收起预览';
      }
      return;
    }
    const copyBtn = event.target.closest('[data-copy-proposal]');
    if (copyBtn) {
      const card = copyBtn.closest('[data-msg-index]');
      const message = history[Number(card.dataset.msgIndex)];
      if (message?.proposal) {
        const ok = await copyText(message.proposal.content);
        toast(ok ? '内容已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
      }
    }
  });

  if (kindSelect) {
    kindSelect.addEventListener('change', () => {
      desiredKind = kindSelect.value;
      renderSuggestions();
    });
  }

  const onKeydown = (event) => {
    if (event.key !== 'Escape') return;
    // 子对话框（如清空确认）打开时，Esc 只关闭最上层对话框。
    if (document.querySelector('.modal-overlay')) return;
    close();
  };
  if (!inline) document.addEventListener('keydown', onKeydown);

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown);
    abortController?.abort();
    if (inline) {
      screen.remove();
    } else {
      document.documentElement.classList.remove('ai-open');
      backdrop.classList.add('closing');
      screen.classList.add('closing');
      setTimeout(() => {
        screen.remove();
        backdrop.remove();
      }, 180);
      activeAssistant = null;
    }
    if (typeof options.onClose === 'function') {
      try {
        options.onClose();
      } catch (error) {
        /* 关闭回调失败不影响界面 */
      }
    }
  }

  renderMessages();
  if (!inline) {
    setTimeout(() => {
      if (aiConfigured) inputEl.focus();
    }, 120);
  }

  const controller = { close, clear, count: () => history.length };
  if (!inline) activeAssistant = controller;
  return controller;
}
