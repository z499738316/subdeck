import { api } from './api.js';
import { icon, escapeHtml, toast, confirmDialog, copyText, formatBytes } from './ui.js';
import { renderDiff } from './diff.js';

const KIND_OPTIONS = [
  { value: '', label: '自动判断类型' },
  { value: 'rules', label: '规则（代理 / 净化 / 目录）' },
  { value: 'tvbox_json', label: 'TVBox 源' },
  { value: 'legado_book_source', label: '书源合集' },
  { value: 'raw', label: '通用文件' },
];

const KIND_LABELS = {
  rules: '规则',
  tvbox_json: 'TVBox 源',
  legado_book_source: '书源合集',
  raw: '通用文件',
};

const RULE_TYPE_LABELS = {
  proxy: '代理规则',
  replace: '书源净化规则',
  toc: '书源目录规则',
};

const AI_TASKS = [
  {
    value: 'chat',
    label: '问答',
    hint: '最多 6 轮 / 12 次工具调用',
  },
  {
    value: 'diagnose',
    label: '诊断',
    hint: '最多 10 轮 / 20 次工具调用',
  },
  {
    value: 'generate_source',
    label: '生成源',
    hint: '最多 16 轮 / 30 次工具调用；会先抓取/校验再生成',
  },
];

const AI_TASK_LABELS = Object.fromEntries(AI_TASKS.map((task) => [task.value, task.label]));

const STEP_ERROR_LABELS = {
  timeout: '超时',
  rate_limited: '限流',
  tool_disabled: '已禁用',
  unsupported_rule: '不支持',
  unsupported_type: '不支持',
  unsupported_spider: '不支持',
  tool_budget_exhausted: '预算用尽',
};

function kindLabel(kind, ruleType) {
  if (kind === 'rules') {
    return RULE_TYPE_LABELS[ruleType] || RULE_TYPE_LABELS.proxy;
  }
  return KIND_LABELS[kind] || kind;
}

function kindClass(kind, ruleType) {
  if (kind === 'rules') return ruleType && ruleType !== 'proxy' ? 'book' : 'mihomo';
  if (kind === 'tvbox_json') return 'tvbox';
  if (kind === 'legado_book_source') return 'book';
  return 'raw';
}

const SUGGESTIONS = {
  edit_rules: [
    '审计重复行和策略冲突，先不要修改',
    '检查规则是否有语法问题',
    '整理规则并加上分组注释',
  ],
  edit_rules_replace: [
    '检查替换规则格式并指出缺少 pattern 的条目',
    '整理净化规则名称和分组，按内容去重',
    '找出会误伤正文的正则',
  ],
  edit_rules_toc: [
    '检查目录规则格式并指出缺少 rule 的条目',
    '整理目录规则名称，按内容去重',
    '优化章节标题匹配规则',
  ],
  edit_tvbox_json: [
    '体检这个源，找出失效站点',
    '把新的采集接口合并进这个源，自动去重',
    '体检后清理失效站点',
    '整理站点名称并补全缺失字段',
  ],
  edit_legado_book_source: [
    '检查书源格式并按 bookSourceUrl 去重',
    '整理书源名称和分组',
    '找出缺少必填字段的书源',
  ],
  edit_raw: ['检查并优化这份内容', '按两空格缩进整理'],
  create_rules: [
    '生成一份常用代理规则集',
    '生成一份局域网直连规则集',
    '生成流媒体分流规则',
    '生成一份 Legado 书源净化规则',
    '生成一份 Legado TXT 目录规则',
  ],
  create_tvbox_json: [
    '我有一个视频网站，帮我分析并做成 TVBox 源',
    '探测这个采集接口是否可用，再生成 TVBox 源',
    '把采集接口添加到我已有的 TVBox 源',
  ],
  create_legado_book_source: [
    '把这份书源 JSON 整理成标准书源数组',
    '合并这几条书源并按地址去重',
    '检查书源是否满足 Legado 导入格式',
  ],
  create_raw: ['生成一份通用配置文件'],
  create_default: [
    '我有一个视频网站，帮我做成 TVBox 源',
    '把采集接口添加到我已有的 TVBox 源',
    '看看我有哪些资源和聚合',
    '最近 24 小时有哪些报错',
    '检查我的 AI 模型端点是否可用',
    'Sub-Deck 有哪些功能？',
  ],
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
            ruleType: m.newResource.ruleType,
            behavior: m.newResource.behavior,
            format: m.newResource.format,
            content: String(m.newResource.content || '').slice(0, 12000),
          }
        : null;
      const actions = Array.isArray(m.actions)
        ? m.actions.map((action) => ({
            type: action.type,
            summary: action.summary,
            resource: action.name,
            resourceId: action.resourceId,
            stats: action.stats || null,
            addedSites: action.merge?.addedSites?.map((site) => site.name) || undefined,
            skippedSites: action.merge?.skippedSites?.length || undefined,
          }))
        : [];
      // 只回传提案摘要，不回传整份内容，避免历史消息把上下文撑爆。
      return {
        role: 'assistant',
        content: JSON.stringify({ reply: m.reply || '', actions, proposal, new_resource: newResource }),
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
  const showTaskPicker = Boolean(options.showTaskPicker) && mode === 'create';
  let selectedTask = AI_TASK_LABELS[options.task] ? options.task : 'chat';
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
          showTaskPicker
            ? `<div class="ai-task-row" data-ai-task-row>
                <span class="ai-task-title">任务</span>
                <div class="ai-task-picker" role="group" aria-label="任务">
                  ${AI_TASKS.map(
                    (task) =>
                      `<button type="button" class="ai-task-option" data-ai-task="${task.value}" aria-pressed="${
                        task.value === selectedTask ? 'true' : 'false'
                      }">${task.label}</button>`
                  ).join('')}
                </div>
                <div class="ai-task-hint" data-ai-task-hint>${
                  AI_TASKS.find((task) => task.value === selectedTask)?.hint || ''
                }</div>
              </div>`
            : ''
        }
        ${
          mode === 'create'
            ? `<div class="ai-kind-row" data-ai-kind-row ${
                showTaskPicker && selectedTask !== 'generate_source' ? 'hidden' : ''
              }>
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
            mode === 'edit'
              ? resource?.kind === 'tvbox_json'
                ? '粘贴视频网站或采集接口，或让我体检、清理这个源…'
                : '描述要修改的内容，或让我检查规则、诊断问题…'
              : '粘贴视频网站、采集接口，或询问资源、聚合、日志情况…'
          }" ${aiConfigured ? '' : 'disabled'}></textarea>
          <button type="button" class="btn primary" data-ai-send title="发送" ${aiConfigured ? '' : 'disabled'}>
            ${icon('send', 16)}
          </button>
        </div>
        <div class="ai-hint">Enter 发送 · Shift + Enter 换行 · AI 会抓取网页并探测接口，提案确认后才会写入</div>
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
  const kindRow = screen.querySelector('[data-ai-kind-row]');
  const taskButtons = [...screen.querySelectorAll('[data-ai-task]')];
  const taskHintEl = screen.querySelector('[data-ai-task-hint]');

  function updateTaskPicker() {
    for (const button of taskButtons) {
      const active = button.dataset.aiTask === selectedTask;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (taskHintEl) {
      taskHintEl.textContent = AI_TASKS.find((task) => task.value === selectedTask)?.hint || '';
    }
    if (kindRow) kindRow.hidden = selectedTask !== 'generate_source';
  }

  for (const button of taskButtons) {
    button.addEventListener('click', () => {
      if (busy) return;
      selectedTask = AI_TASK_LABELS[button.dataset.aiTask] ? button.dataset.aiTask : 'chat';
      updateTaskPicker();
    });
  }
  updateTaskPicker();

  function suggestionKey() {
    if (mode === 'edit' && resource) {
      if (resource.kind === 'rules' && resource.ruleType && resource.ruleType !== 'proxy') {
        return `edit_rules_${resource.ruleType}`;
      }
      return `edit_${resource.kind}`;
    }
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
            <span class="kind-chip small kind-${kindClass(nr.kind, nr.ruleType)}">${kindLabel(nr.kind, nr.ruleType)}</span>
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

  function stepBadge(step) {
    const labels = [];
    if (step.truncated) labels.push('已截断');
    const errorLabel = STEP_ERROR_LABELS[step.errorCode];
    if (errorLabel) labels.push(errorLabel);
    if (step.ok === false && !errorLabel) labels.push('失败');
    return labels
      .map((label) => `<span class="mini-badge ${label === '失败' ? 'danger' : 'warn'}">${label}</span>`)
      .join('');
  }

  function stepsHtml(message) {
    const steps = Array.isArray(message.steps) ? message.steps : [];
    if (!steps.length) return '';
    const failed = steps.filter((step) => step && step.ok === false).length;
    const truncated = steps.filter((step) => step && step.truncated).length;
    const rows = steps
      .map((step) => {
        if (!step || !step.name) return '';
        return `<div class="ai-step ${step.ok === false ? 'failed' : ''}">
          <span class="ai-step-dot" aria-hidden="true"></span>
          <span class="ai-step-label" title="${escapeHtml(step.name)}">${escapeHtml(
            step.label || step.title || step.name
          )}</span>
          <span class="ai-step-badges">${stepBadge(step)}</span>
          <span class="ai-step-detail">${escapeHtml(String(step.detail || ''))}</span>
          <span class="ai-step-summary">${escapeHtml(String(step.summary || ''))}</span>
          <span class="ai-step-time">${Math.max(0, Number(step.durationMs) || 0)}ms</span>
        </div>`;
      })
      .join('');
    const open = failed || truncated ? ' open' : '';
    const meta = [
      `执行了 ${steps.length} 步`,
      failed ? `${failed} 步失败` : '',
      truncated ? `${truncated} 条结果截断` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `<details class="ai-steps"${open}>
      <summary>${icon('globe', 13)}<span>${meta}</span></summary>
      <div class="ai-steps-body">${rows}</div>
    </details>`;
  }

  function budgetHtml(message) {
    const budget = message && message.budget;
    if (!budget) return '';
    const stopReason = String(budget.stopReason || '');
    if (!stopReason || stopReason === 'done' || stopReason === 'completed' || stopReason === 'legacy_fallback') {
      return '';
    }
    const task = AI_TASK_LABELS[budget.task] ? budget.task : 'chat';
    const titleMap = {
      rounds: `达到轮次上限（${budget.rounds || budget.maxRounds || 0}/${budget.maxRounds || 0}）`,
      calls: `达到工具调用上限（${budget.toolCalls || budget.maxToolCalls || 0}/${budget.maxToolCalls || 0}）`,
      tool_calls: `达到工具调用上限（${budget.toolCalls || budget.maxToolCalls || 0}/${budget.maxToolCalls || 0}）`,
      time: `达到时间上限（${Math.round((Number(budget.elapsedMs) || 0) / 1000)}s / ${Math.round(
        (Number(budget.budgetMs) || 0) / 1000
      )}s）`,
      error: '任务中止',
    };
    const title = titleMap[stopReason] || '任务未完成';
    const completed = Array.isArray(budget.completed) && budget.completed.length
      ? budget.completed
      : [`已执行 ${Number(budget.toolCalls) || 0} 次工具调用`];
    const unfinished = Array.isArray(budget.unfinished) && budget.unfinished.length
      ? budget.unfinished
      : ['受预算限制，本轮未完成全部计划'];
    const nextSteps = Array.isArray(budget.nextSteps) && budget.nextSteps.length
      ? budget.nextSteps
      : [task === 'generate_source' ? '缩小生成范围后重试，或先做诊断。' : '缩小问题范围后重试，或改用「诊断」。'];
    const list = (items) => items.map((item) => `<li>${escapeHtml(String(item))}</li>`).join('');
    return `<div class="ai-budget" role="status">
      <div class="ai-budget-title">${escapeHtml(title)}</div>
      <div class="ai-budget-row"><strong>已完成</strong><ul>${list(completed)}</ul></div>
      <div class="ai-budget-row"><strong>未完成</strong><ul>${list(unfinished)}</ul></div>
      <div class="ai-budget-row"><strong>建议下一步</strong><ul>${list(nextSteps)}</ul></div>
      <div class="ai-budget-actions">
        <button type="button" class="btn small ghost" data-ai-budget-continue>继续对话</button>
        <button type="button" class="btn small ghost" data-ai-budget-diagnose ${
          task === 'diagnose' ? 'disabled' : ''
        }>改用诊断</button>
      </div>
    </div>`;
  }

  function actionLabel(action) {
    return action.type === 'create' ? '新配置提案' : '修改提案';
  }

  function actionStats(action) {
    const stats = action.stats || {};
    const parts = [];
    if (Number.isFinite(stats.sites)) parts.push(`${stats.sites} 个站点`);
    if (Number.isFinite(stats.lives) && stats.lives > 0) parts.push(`${stats.lives} 个直播`);
    if (Number.isFinite(stats.urls) && stats.urls > 0) parts.push(`${stats.urls} 个子源`);
    if (action.merge) {
      parts.push(`新增 ${action.merge.addedSites?.length || 0} 站点`);
      if (action.merge.addedLives?.length) parts.push(`新增 ${action.merge.addedLives.length} 直播`);
      const skipped =
        (action.merge.skippedSites?.length || 0) + (action.merge.skippedLives?.length || 0);
      if (skipped) parts.push(`跳过 ${skipped} 个重复`);
    }
    return parts;
  }

  function mergeDetailHtml(action) {
    const merge = action.merge;
    if (!merge) return '';
    const added = [
      ...(merge.addedSites || []).map((site) => site.name),
      ...(merge.addedLives || []).map((live) => live.name),
    ].filter(Boolean);
    const skipped = [
      ...(merge.skippedSites || []).map((site) => site.name),
      ...(merge.skippedLives || []).map((live) => live.name),
    ].filter(Boolean);
    if (!added.length && !skipped.length) return '';
    const renderLine = (label, className, names) =>
      names.length
        ? `<div><span class="ai-merge-tag ${className}">${label}</span>${escapeHtml(
            names.slice(0, 8).join('、')
          )}${names.length > 8 ? '…' : ''}</div>`
        : '';
    return `<div class="ai-merge-list">
      ${renderLine('新增', 'add', added)}
      ${renderLine('跳过', 'skip', skipped)}
    </div>`;
  }

  function actionWarningsHtml(action) {
    const warnings = Array.isArray(action.warnings) ? action.warnings : [];
    if (!warnings.length) return '';
    return `<div class="ai-action-warnings">
      <strong>提醒</strong>
      <ul>${warnings.slice(0, 5).map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>
      ${warnings.length > 5 ? `<span>还有 ${warnings.length - 5} 条提醒…</span>` : ''}
    </div>`;
  }

  function actionCard(message, action, index) {
    const isCurrent = mode === 'edit' && resource && action.resourceId === resource.id;
    const canApply = isCurrent && typeof options.onApply === 'function';
    const created = (message.createdActionIds || []).includes(action.id);
    const applied = (message.appliedActionIds || []).includes(action.id);
    const saved = (message.savedActionIds || []).includes(action.id);
    const size = new Blob([action.content || '']).size;
    const stats = actionStats(action);
    let buttonAttr = 'data-action-save';
    let buttonText = saved ? '已保存' : '保存修改';
    let buttonDisabled = saved;
    if (action.type === 'create') {
      buttonAttr = 'data-action-create';
      buttonText = created ? '已创建' : '创建资源';
      buttonDisabled = created;
    } else if (canApply) {
      buttonAttr = 'data-action-apply';
      buttonText = applied ? '已应用到编辑器' : '应用到编辑器';
      buttonDisabled = applied;
    }

    return `<div class="ai-proposal ai-action" data-msg-index="${index}" data-action-id="${escapeHtml(
      action.id
    )}">
      <div class="ai-proposal-head">
        ${icon(action.type === 'create' ? 'file' : 'sparkles', 14)}
        <span>${actionLabel(action)}</span>
        <span class="proposal-stats">${stats
          .map((part) => `<span>${escapeHtml(part)}</span>`)
          .join('')}</span>
      </div>
      <div class="ai-proposal-body">
        <div class="ai-resource-name">${escapeHtml(action.name || '')}</div>
        <div class="ai-resource-meta">
          <span class="kind-chip small kind-${kindClass(action.kind, action.ruleType)}">${
            kindLabel(action.kind, action.ruleType)
          }</span>
          ${action.type === 'update' && !canApply ? `<span>#${action.resourceId} · rev ${action.revision}</span>` : ''}
          <span>${formatBytes(size)}</span>
        </div>
        ${action.summary ? `<div class="ai-action-summary">${escapeHtml(action.summary)}</div>` : ''}
        ${mergeDetailHtml(action)}
        ${actionWarningsHtml(action)}
      </div>
      <div class="ai-proposal-actions">
        <button type="button" class="btn small ghost" data-action-preview>预览内容</button>
        ${
          action.type === 'update'
            ? '<button type="button" class="btn small ghost" data-action-diff>查看差异</button>'
            : ''
        }
        <button type="button" class="btn small primary" ${buttonAttr} ${
          buttonDisabled ? 'disabled' : ''
        }>${buttonText}</button>
      </div>
      <pre class="ai-preview" hidden>${escapeHtml(truncatePreview(action.content))}</pre>
      <div class="proposal-diff" hidden></div>
      <p class="proposal-error" hidden></p>
    </div>`;
  }

  function messageHtml(message, index) {
    if (message.role === 'user') {
      return `<div class="ai-msg user"><div class="ai-bubble">${escapeHtml(message.content)}</div></div>`;
    }
    const actions = Array.isArray(message.actions) ? message.actions : [];
    const parts = [
      `<div class="ai-msg assistant"><div class="ai-avatar">${icon('sparkles', 14)}</div><div class="ai-msg-col">`,
    ];
    if (message.task && AI_TASK_LABELS[message.task]) {
      parts.push(`<span class="ai-task-tag">${escapeHtml(AI_TASK_LABELS[message.task])}</span>`);
    }
    parts.push(budgetHtml(message));
    if (message.steps?.length) parts.push(stepsHtml(message));
    parts.push(`<div class="ai-bubble">${escapeHtml(message.reply || '')}</div>`);
    if (actions.length) {
      for (const action of actions) parts.push(actionCard(message, action, index));
      // 兼容旧协议：只渲染没有对应 action 的 proposal/newResource，避免重复卡片。
      if (
        message.proposal &&
        !actions.some((action) => action.type === 'update' && action.content === message.proposal.content)
      ) {
        parts.push(proposalCard(message, index));
      }
      if (
        message.newResource &&
        !actions.some((action) => action.type === 'create' && action.content === message.newResource.content)
      ) {
        parts.push(newResourceCard(message, index));
      }
    } else {
      if (message.proposal) parts.push(proposalCard(message, index));
      if (message.newResource) parts.push(newResourceCard(message, index));
    }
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
      <p>${
        mode === 'edit'
          ? resource?.kind === 'tvbox_json'
            ? '粘贴视频网站或采集接口，AI 会先探测可用性，再生成合并提案，由你确认后写入。'
            : 'AI 会读取当前内容，给出完整修改建议，由你确认后写入编辑器。'
          : '粘贴视频网站或采集接口，AI 会抓取分析、生成 TVBox 源；也可以直接描述需要的配置。'
      }</p>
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
    for (const button of taskButtons) button.disabled = busy;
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
          task: showTaskPicker ? selectedTask : 'chat',
        },
        { signal: abortController.signal }
      );

      history.push({
        id: uid(),
        role: 'assistant',
        reply: result.reply,
        proposal: result.proposal || null,
        newResource: result.newResource || null,
        actions: Array.isArray(result.actions) ? result.actions : [],
        steps: Array.isArray(result.steps) ? result.steps : [],
        task: result.task || (showTaskPicker ? selectedTask : 'chat'),
        budget: result.budget || null,
        model: result.model || '',
        createdAt: Date.now(),
      });
      saveHistory(storageKey, history);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        toast('已停止生成', 'info');
      } else {
        const baseMessage = err?.message || 'AI 请求失败';
        const timeoutHint =
          err?.status === 504 || /timeout|超时/i.test(baseMessage)
            ? '\n\n任务超时，已完成部分见上方时间线。可继续对话，或改用「诊断」缩小范围。'
            : '';
        history.push({
          id: uid(),
          role: 'assistant',
          failed: true,
          reply: `${baseMessage}${timeoutHint}`,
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

  function actionFromCard(card) {
    const index = Number(card.dataset.msgIndex);
    const message = history[index];
    const actionId = card.dataset.actionId;
    const action = (message?.actions || []).find((item) => item.id === actionId);
    return { message, action, index };
  }

  function markAction(message, field, actionId) {
    const list = Array.isArray(message[field]) ? message[field] : [];
    if (!list.includes(actionId)) list.push(actionId);
    message[field] = list;
    saveHistory(storageKey, history);
  }

  async function handleActionApply(card) {
    const { message, action } = actionFromCard(card);
    if (!message || !action || action.type !== 'update') return;
    if ((message.appliedActionIds || []).includes(action.id)) return;
    if (typeof options.onApply !== 'function') return;
    options.onApply(action.content, { summary: action.summary, content: action.content });
    markAction(message, 'appliedActionIds', action.id);
    const button = card.querySelector('[data-action-apply]');
    if (button) {
      button.disabled = true;
      button.textContent = '已应用到编辑器';
    }
    toast('已应用到编辑器，确认内容后保存', 'success');
  }

  async function handleActionSave(card) {
    const { message, action } = actionFromCard(card);
    if (!message || !action || action.type !== 'update') return;
    if ((message.savedActionIds || []).includes(action.id)) return;
    const button = card.querySelector('[data-action-save]');
    const errorEl = card.querySelector('.proposal-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (button) {
      button.disabled = true;
      button.textContent = '保存中…';
    }
    try {
      const result = await api.updateResource(action.resourceId, {
        content: action.content,
        revision: action.revision,
        origin: 'ai',
      });
      markAction(message, 'savedActionIds', action.id);
      if (button) button.textContent = '已保存';
      toast('修改已保存', 'success');
      if (result?.resource && typeof options.onUpdated === 'function') {
        options.onUpdated(result.resource);
      }
    } catch (err) {
      if (button) {
        button.disabled = false;
        button.textContent = '保存修改';
      }
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent =
          err?.status === 409
            ? '该资源已在其他地方被修改，请刷新后重新生成提案'
            : err?.message || '保存失败';
      }
    }
  }

  async function handleActionCreate(card) {
    const { message, action } = actionFromCard(card);
    if (!message || !action || action.type !== 'create') return;
    if ((message.createdActionIds || []).includes(action.id)) return;
    const button = card.querySelector('[data-action-create]');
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
      const result = await api.createResource({
        name: action.name,
        slug: action.slug,
        kind: action.kind,
        ruleType: action.ruleType,
        behavior: action.behavior,
        format: action.format,
        interval: action.interval || 86400,
        description: action.description || '由 AI 生成',
        content: action.content,
        accessToken: '',
        enabled: true,
        origin: 'ai',
      });
      markAction(message, 'createdActionIds', action.id);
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

  async function handleActionDiff(card, button) {
    const { action } = actionFromCard(card);
    if (!action) return;
    const box = card.querySelector('.proposal-diff');
    if (!box.hidden) {
      box.hidden = true;
      button.textContent = '查看差异';
      return;
    }
    let previous = '';
    if (mode === 'edit' && resource && action.resourceId === resource.id) {
      previous = currentContent();
    } else {
      try {
        const data = await api.resource(action.resourceId);
        previous = data?.resource?.content || '';
      } catch (err) {
        box.innerHTML = '';
        box.hidden = false;
        box.textContent = err?.message || '无法读取原内容';
        button.textContent = '收起差异';
        return;
      }
    }
    const diff = renderDiff(previous, action.content);
    box.innerHTML = diff.html;
    box.hidden = false;
    button.textContent = '收起差异';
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
        ruleType: message.newResource.ruleType,
        behavior: message.newResource.behavior,
        format: message.newResource.format,
        interval: 86400,
        description: '由 AI 生成',
        content: message.newResource.content,
        accessToken: '',
        enabled: true,
        origin: 'ai',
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
    const continueBtn = event.target.closest('[data-ai-budget-continue]');
    if (continueBtn) {
      inputEl.value = '基于上面的未完成项继续：';
      inputEl.focus();
      inputEl.style.height = 'auto';
      inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
      return;
    }
    const diagnoseBtn = event.target.closest('[data-ai-budget-diagnose]');
    if (diagnoseBtn) {
      if (showTaskPicker && !busy) {
        selectedTask = 'diagnose';
        updateTaskPicker();
      }
      inputEl.focus();
      return;
    }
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
    const actionDiffBtn = event.target.closest('[data-action-diff]');
    if (actionDiffBtn) {
      await handleActionDiff(actionDiffBtn.closest('[data-msg-index]'), actionDiffBtn);
      return;
    }
    const actionApplyBtn = event.target.closest('[data-action-apply]');
    if (actionApplyBtn) {
      await handleActionApply(actionApplyBtn.closest('[data-msg-index]'));
      return;
    }
    const actionSaveBtn = event.target.closest('[data-action-save]');
    if (actionSaveBtn) {
      await handleActionSave(actionSaveBtn.closest('[data-msg-index]'));
      return;
    }
    const actionCreateBtn = event.target.closest('[data-action-create]');
    if (actionCreateBtn) {
      await handleActionCreate(actionCreateBtn.closest('[data-msg-index]'));
      return;
    }
    const actionPreviewBtn = event.target.closest('[data-action-preview]');
    if (actionPreviewBtn) {
      const card = actionPreviewBtn.closest('[data-msg-index]');
      const pre = card.querySelector('.ai-preview');
      if (pre) {
        pre.hidden = !pre.hidden;
        actionPreviewBtn.textContent = pre.hidden ? '预览内容' : '收起预览';
      }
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
