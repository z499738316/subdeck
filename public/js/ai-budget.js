import { api } from './api.js';
import {
  confirmDialog,
  escapeHtml,
  icon,
  mountModal,
  toast,
} from './ui.js';

/*
 * D8：AI 预算 / 上游多 key 的前端片段。
 *
 * 安全约束：
 * - 上游 key 只在新增/编辑输入框里出现，列表与接口响应只有掩码；
 * - 保存后不再回显完整 key，也不提供“再次查看”；
 * - 预算与 key 状态只展示作用域、周期、用量、掩码和状态。
 */

const LIMIT_MAX_TOKENS = 1e12;
const LIMIT_MAX_COST = 1e9;
const SOFT_PERCENT_MIN = 50;
const SOFT_PERCENT_MAX = 95;
const KEY_MAX = 10;

function inputValue(value) {
  return value === null || value === undefined ? '' : String(value);
}

function formatNumber(value) {
  const number = Number(value) || 0;
  return number.toLocaleString('zh-CN', { maximumFractionDigits: 6 });
}

function formatCost(value) {
  return `¥${formatNumber(value)}`;
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function budgetHasConfigUi(budget) {
  if (!budget || typeof budget !== 'object') return false;
  return Boolean(budget.enabled) ||
    ['dailyTokens', 'monthlyTokens', 'dailyCost', 'monthlyCost'].some(
      (key) => budget[key] !== null && budget[key] !== undefined
    );
}

/*
 * 非对话计量的 token 预算适用性（P2）：
 * - 模型级：chat 恒适用；非对话按「当前生效单位」判断，未启用计费时按类型默认单位。
 * - 聚合级：按场景判断，chat/embedding/rerank/moderation 适用。
 * 不适用的层级仍然保留已保存的 token 限额（只隐藏、不删除、不参与拦截）。
 */
const MODEL_TYPE_DEFAULT_BUDGET_UNIT = {
  chat: 'tokens',
  embedding: 'tokens',
  rerank: 'tokens',
  tts: 'characters',
  asr: 'audio_seconds',
  image: 'images',
  video: 'video_seconds',
  moderation: 'tokens',
};
const BUDGET_TOKEN_SCENES = new Set(['chat', 'embedding', 'rerank', 'moderation']);
const BUDGET_UNIT_LABELS = {
  tokens: 'tokens',
  characters: '字符',
  audio_seconds: '音频秒',
  images: '图片（张）',
  video_seconds: '视频秒',
  requests: '请求（次）',
};

export function budgetUnitLabel(unit) {
  return BUDGET_UNIT_LABELS[unit] || '非 token 单位';
}

export function tokenBudgetAppliesToModel(modelType, pricing = null) {
  const type = MODEL_TYPE_DEFAULT_BUDGET_UNIT[modelType] ? modelType : 'chat';
  if (type === 'chat') return true;
  const configured = pricing?.configured === true;
  const unit =
    configured && pricing?.mode === 'per_unit' && pricing?.unit
      ? pricing.unit
      : MODEL_TYPE_DEFAULT_BUDGET_UNIT[type];
  return unit === 'tokens';
}

export function tokenBudgetAppliesToScene(scene) {
  return BUDGET_TOKEN_SCENES.has(scene || 'chat');
}

function tokenBudgetNoteHtml(prefix, tokenBudget, unitLabel) {
  return `<p class="budget-hint budget-token-note" id="${prefix}-token-note" data-testid="ai-budget-token-note" ${
    tokenBudget ? 'hidden' : ''
  }>当前计费单位为「${escapeHtml(unitLabel || '非 token 单位')}」，不适用 token 预算。已保存的 token 限额会保留，但不参与拦截。</p>`;
}

/**
 * 预算表单。prefix 用于同页多个表单（模型编辑器 / 聚合弹窗）避免 ID 冲突。
 * 空值 = 不限制；0 = 零额度，保存前由调用方二次确认。
 * options.tokenBudget=false 时隐藏 token 输入（保留 DOM 与值），用于非 token 计量类型。
 */
export function budgetFieldsHtml(prefix, budget = null, options = {}) {
  const value = budget || {};
  const { tokenBudget = true, unitLabel = '' } = options || {};
  const limits = [
    ['dailyTokens', '日 token 上限', '例如 2000000；留空不限', true],
    ['monthlyTokens', '月 token 上限', '例如 30000000；留空不限', true],
    ['dailyCost', '日费用上限（元）', '例如 20；留空不限', false],
    ['monthlyCost', '月费用上限（元）', '例如 300；留空不限', false],
  ];
  return `
    <div class="budget-fields" data-budget-fields="${prefix}">
      <label class="switch-row">
        <input type="checkbox" data-budget-field="enabled" data-testid="budget-enabled" ${value.enabled ? 'checked' : ''}>
        <span>启用预算限额</span>
      </label>
      <p class="budget-hint">日/月窗口固定按北京时间 00:00 切分；空值不限制，0 表示零额度。预算是估算/软限制，不是上游账单。</p>
      <div class="budget-limit-grid">
        ${limits
          .map(
            ([field, label, hint, tokenField]) => `
          <label class="field"${tokenField ? ` data-budget-token-field="${field}"${tokenBudget ? '' : ' hidden'}` : ''}>
            <span>${escapeHtml(label)}</span>
            <input data-budget-field="${field}" type="text" inputmode="${tokenField ? 'numeric' : 'decimal'}" value="${escapeHtml(inputValue(value[field]))}" placeholder="留空不限" autocomplete="off" spellcheck="false">
            <small>${escapeHtml(hint)}</small>
          </label>`
          )
          .join('')}
      </div>
      ${tokenBudgetNoteHtml(prefix, tokenBudget, unitLabel)}
      <div class="budget-rule-grid">
        <label class="field">
          <span>软阈值（%）</span>
          <input data-budget-field="softPercent" type="text" inputmode="numeric" value="${escapeHtml(inputValue(value.softPercent ?? 80))}" autocomplete="off">
          <small>达到 50–95% 时告警一次，请求继续。</small>
        </label>
        <label class="field">
          <span>硬限额动作</span>
          <select data-budget-field="hardAction">
            <option value="reject" ${(value.hardAction || 'reject') === 'reject' ? 'selected' : ''}>拒绝请求（429）</option>
            <option value="warn" ${value.hardAction === 'warn' ? 'selected' : ''}>仅告警，允许请求</option>
          </select>
          <small>只在启用并达到上限时生效。</small>
        </label>
      </div>
      <p class="form-error budget-error" data-budget-error role="alert" hidden></p>
    </div>`;
}

function parseLimit(raw, { integer, max, label }) {
  const text = String(raw ?? '').trim();
  if (!text) return { value: null };
  const pattern = integer ? /^\d+$/ : /^\d+(\.\d{1,6})?$/;
  if (!pattern.test(text)) {
    return { error: `${label}必须是${integer ? '非负整数' : '非负数字（最多 6 位小数）'}` };
  }
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0 || number > max) {
    return { error: `${label}超出允许范围` };
  }
  return { value: number };
}

export function readBudgetFields(root) {
  const field = (name) => root.querySelector(`[data-budget-field="${name}"]`);
  if (!field('enabled')) return { budget: null, errors: [] };
  const errors = [];
  const budget = {
    enabled: Boolean(field('enabled').checked),
    dailyTokens: null,
    monthlyTokens: null,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: field('hardAction')?.value === 'warn' ? 'warn' : 'reject',
  };
  for (const [name, integer, max, label] of [
    ['dailyTokens', true, LIMIT_MAX_TOKENS, '日 token 上限'],
    ['monthlyTokens', true, LIMIT_MAX_TOKENS, '月 token 上限'],
    ['dailyCost', false, LIMIT_MAX_COST, '日费用上限'],
    ['monthlyCost', false, LIMIT_MAX_COST, '月费用上限'],
  ]) {
    const result = parseLimit(field(name)?.value, { integer, max, label });
    if (result.error) errors.push(result.error);
    else budget[name] = result.value;
  }
  const soft = String(field('softPercent')?.value ?? '').trim();
  if (!/^\d+$/.test(soft)) {
    errors.push('软阈值必须是 50–95 的整数');
  } else {
    const number = Number(soft);
    if (number < SOFT_PERCENT_MIN || number > SOFT_PERCENT_MAX) {
      errors.push('软阈值必须是 50–95 的整数');
    } else {
      budget.softPercent = number;
    }
  }
  return { budget, errors, hasConfig: budgetHasConfigUi(budget) };
}

/** 新的 0 额度字段；只有从非 0 变成 0 才需要二次确认。 */
export function zeroQuotaChanges(previous, next) {
  if (!next) return [];
  const before = previous || {};
  const labels = {
    dailyTokens: '日 token',
    monthlyTokens: '月 token',
    dailyCost: '日费用',
    monthlyCost: '月费用',
  };
  // 空值 = 不限制，只有显式填 0 才是零额度；null/'' 不能触发确认。
  const isZero = (value) =>
    value !== null && value !== undefined && value !== '' && Number(value) === 0;
  return ['dailyTokens', 'monthlyTokens', 'dailyCost', 'monthlyCost']
    .filter((key) => isZero(next[key]) && !isZero(before[key]))
    .map((key) => labels[key]);
}

export async function confirmZeroQuota(changes) {
  if (!changes.length) return true;
  return confirmDialog({
    title: '确认零额度？',
    message: `${changes.join('、')}上限设为 0：启用预算后，相关请求会被立即拒绝（或在仅告警模式下每次达到阈值时告警）。确定保存吗？`,
    confirmText: '确认零额度',
    danger: true,
  });
}

export function budgetUsagePreviewHtml(usage, budget = null) {
  if (!usage) return '<p class="budget-preview-empty">当前周期用量暂不可用。</p>';
  const day = usage.day || {};
  const month = usage.month || {};
  const quota = (used, limit, format) => {
    const value = Number(used) || 0;
    if (limit === null || limit === undefined) return `${format(value)}（未设上限）`;
    const max = Number(limit) || 0;
    const percent = max <= 0 ? 100 : Math.min(100, (value / max) * 100);
    return `${format(value)} / ${format(max)}（${percent.toFixed(1)}%）`;
  };
  const item = (label, data, periodType) => {
    const tokenLimit =
      periodType === 'month' ? budget?.monthlyTokens : budget?.dailyTokens;
    const costLimit =
      periodType === 'month' ? budget?.monthlyCost : budget?.dailyCost;
    return `<span><strong>${escapeHtml(label)}</strong> token ${quota(
      data.tokens,
      tokenLimit,
      formatNumber
    )} · 费用 ${quota(data.cost, costLimit, formatCost)}${
      Number(data.costUnknown) > 0
        ? ` · 费用未知 ${formatNumber(data.costUnknown)} 次`
        : ''
    }</span>`;
  };
  const disabled =
    !budget?.enabled
      ? '<span class="budget-preview-empty">未启用预算，不会拦截请求。</span>'
      : '';
  return `<div class="budget-preview">${disabled}${item(
    '今日',
    day,
    'day'
  )}${item('本月', month, 'month')}</div>`;
}

function keyRowHtml(item) {
  const isDefault = Boolean(item.isDefault);
  const status = item.cooling
    ? `<span class="status-pill bad">冷却至 ${escapeHtml(formatTime(item.cooldownUntil))}</span>`
    : item.enabled
      ? '<span class="status-pill on">启用</span>'
      : '<span class="status-pill">停用</span>';
  const meta = [
    isDefault ? '默认密钥' : `权重 ${Number(item.weight) || 10}`,
    item.lastUsedAt ? `最近使用 ${formatTime(item.lastUsedAt)}` : '尚未使用',
    Number(item.failureCount) > 0 ? `失败 ${Number(item.failureCount)} 次` : '',
    item.lastErrorCode ? `最后错误 ${escapeHtml(item.lastErrorCode)}` : '',
  ].filter(Boolean);
  return `
    <div class="upstream-key-row" data-testid="upstream-key-row" data-key-id="${escapeHtml(String(item.id))}" data-default="${isDefault ? '1' : '0'}">
      <div class="upstream-key-main">
        <strong>${escapeHtml(item.name)}</strong>
        <code class="upstream-key-mask">${escapeHtml(item.mask || '未设置')}</code>
        ${status}
        ${isDefault ? '<span class="kind-chip small">默认</span>' : ''}
      </div>
      <div class="upstream-key-meta">${meta.map((text) => `<span>${text}</span>`).join('<span>·</span>')}</div>
      ${
        isDefault
          ? '<div class="upstream-key-note">默认密钥沿用资源里的 API Key；在「上游连接」中修改或清除。</div>'
          : `<div class="upstream-key-actions">
              <button type="button" class="btn ghost small" data-key-toggle>${item.enabled ? '停用' : '启用'}</button>
              <button type="button" class="btn ghost small" data-key-edit>编辑</button>
              <button type="button" class="btn danger ghost small" data-key-delete>吊销</button>
            </div>`
      }
    </div>`;
}

function keyModalHtml(item = null) {
  return `
    <form class="upstream-key-form" novalidate>
      <label class="field">
        <span>名称</span>
        <input data-key-field="name" maxlength="60" value="${escapeHtml(item?.name || '')}" placeholder="例如：备用账号" autocomplete="off">
      </label>
      <label class="field">
        <span>密钥</span>
        <input data-key-field="key" type="password" maxlength="4096" value="" placeholder="${item ? '留空保持不变' : '粘贴上游 API Key'}" autocomplete="new-password" spellcheck="false">
        <small>${item ? '只有填写新值才会覆盖已保存密钥；完整值不会再次显示。' : '保存后只显示掩码，不会再显示完整值。'}</small>
      </label>
      <div class="budget-rule-grid">
        <label class="field">
          <span>权重</span>
          <input data-key-field="weight" type="text" inputmode="numeric" maxlength="3" value="${escapeHtml(inputValue(item?.weight ?? 10))}" autocomplete="off">
          <small>1–100；rotate 策略按权重轮换。</small>
        </label>
        <label class="switch-row">
          <input data-key-field="enabled" type="checkbox" ${item?.enabled === false ? '' : 'checked'}>
          <span>启用该密钥</span>
        </label>
      </div>
      <p class="form-error" data-key-error role="alert" hidden></p>
    </form>`;
}

function readKeyForm(bodyEl, { requireKey }) {
  const field = (name) => bodyEl.querySelector(`[data-key-field="${name}"]`);
  const errors = [];
  const name = String(field('name')?.value || '').trim();
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    errors.push('名称必须为 1–60 个字符，且不能包含控制字符');
  }
  const key = String(field('key')?.value || '').trim();
  if (requireKey && !key) errors.push('密钥不能为空');
  if (key && /\s/.test(key)) errors.push('密钥不能包含空白字符');
  const weightText = String(field('weight')?.value || '').trim();
  const weight = Number(weightText);
  if (!/^\d+$/.test(weightText) || !Number.isInteger(weight) || weight < 1 || weight > 100) {
    errors.push('权重必须是 1–100 的整数');
  }
  return {
    errors,
    value: {
      name,
      weight,
      enabled: Boolean(field('enabled')?.checked),
      ...(key ? { key } : {}),
    },
  };
}

export function aiBudgetPanelHtml(ai = {}) {
  const count = Number(ai.upstreamKeyCount) || 0;
  const configured = budgetHasConfigUi(ai.budget) || count > 0;
  const tokenBudget = tokenBudgetAppliesToModel(ai.modelType, ai.pricing);
  const unit = ai.pricing?.unit || MODEL_TYPE_DEFAULT_BUDGET_UNIT[ai.modelType] || 'tokens';
  return `
    <section class="panel ai-budget-panel" id="ai-budget-panel" aria-labelledby="ai-budget-heading">
      <div class="panel-head">
        <span class="panel-icon">${icon('shield', 18)}</span>
        <div class="panel-heading">
          <h2 id="ai-budget-heading">预算与上游密钥</h2>
          <p>预算按聚合/模型两级独立生效；上游密钥加密保存，列表只显示掩码。</p>
        </div>
        <span class="status-pill${configured ? ' on' : ''}" data-budget-panel-state>${configured ? '已配置' : '未配置'}</span>
      </div>
      <div class="panel-body">
        <div class="budget-tabs" role="tablist" aria-label="预算与上游密钥">
          <button type="button" class="range-btn active" role="tab" aria-selected="true" data-budget-tab="budget">预算</button>
          <button type="button" class="range-btn" role="tab" aria-selected="false" data-budget-tab="keys">上游密钥 <span data-key-count>${count}</span></button>
        </div>
        <div data-budget-section="budget">
          ${budgetFieldsHtml('ai-budget', ai.budget, {
            tokenBudget,
            unitLabel: budgetUnitLabel(unit),
          })}
          <div class="budget-preview-box" data-budget-preview>
            <span class="budget-preview-empty">当前周期用量加载中…</span>
          </div>
        </div>
        <div data-budget-section="keys" hidden>
          <fieldset class="upstream-key-strategy">
            <legend>轮换策略</legend>
            <label class="switch-row">
              <input type="radio" name="ai-key-strategy" value="rotate" ${(ai.keyStrategy || 'rotate') !== 'first' ? 'checked' : ''}>
              <span>rotate：按权重轮换所有可用密钥</span>
            </label>
            <label class="switch-row">
              <input type="radio" name="ai-key-strategy" value="first" ${ai.keyStrategy === 'first' ? 'checked' : ''}>
              <span>first：默认密钥优先，失败后再用其他密钥</span>
            </label>
          </fieldset>
          <div class="upstream-key-head">
            <span data-key-summary>共 ${count}/${KEY_MAX} 个密钥</span>
            <button type="button" class="btn ghost small" data-key-add>${icon('plus', 14)}<span>新增密钥</span></button>
          </div>
          <div class="upstream-key-list" data-key-list>
            <p class="upstream-key-empty">正在加载上游密钥…</p>
          </div>
        </div>
      </div>
    </section>`;
}

/**
 * 挂载模型编辑器的预算/上游密钥面板。返回 collect/apply/validate。
 * 预算与策略随资源整体保存；密钥增删改立即调用独立 API。
 */
export function mountAiBudgetPanel(root, { resource, ai = {}, onChange, onSessionExpired } = {}) {
  const tabButtons = [...root.querySelectorAll('[data-budget-tab]')];
  const sections = {
    budget: root.querySelector('[data-budget-section="budget"]'),
    keys: root.querySelector('[data-budget-section="keys"]'),
  };
  const previewEl = root.querySelector('[data-budget-preview]');
  const listEl = root.querySelector('[data-key-list]');
  const countEl = root.querySelector('[data-key-count]');
  const summaryEl = root.querySelector('[data-key-summary]');
  const addBtn = root.querySelector('[data-key-add]');
  const strategyInputs = [...root.querySelectorAll('input[name="ai-key-strategy"]')];
  const stateEl = root.querySelector('[data-budget-panel-state]');
  let keyState = null;
  let appliedBudget = ai.budget || null;

  const refreshPanelState = () => {
    if (!stateEl) return;
    const configured = readBudgetFields(root).hasConfig || Number(keyState?.count) > 0;
    stateEl.textContent = configured ? '已配置' : '未配置';
    stateEl.classList.toggle('on', configured);
  };

  const notifyChange = () => {
    if (typeof onChange === 'function') onChange();
  };

  const switchTab = (name) => {
    for (const button of tabButtons) {
      const active = button.dataset.budgetTab === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    }
    for (const [key, section] of Object.entries(sections)) {
      if (section) section.hidden = key !== name;
    }
  };
  for (const button of tabButtons) {
    button.addEventListener('click', () => switchTab(button.dataset.budgetTab));
  }

  const showBudgetError = (message) => {
    const errorEl = root.querySelector('[data-budget-error]');
    if (!errorEl) return;
    errorEl.hidden = !message;
    errorEl.textContent = message || '';
  };

  const renderPreview = (usage, budget) => {
    if (!previewEl) return;
    previewEl.innerHTML = budgetUsagePreviewHtml(usage, budget);
  };

  const loadPreview = async () => {
    if (!resource?.id) return;
    try {
      const data = await api.resourceAiBudget(resource.id);
      if (!root.isConnected) return;
      renderPreview(data?.usage, data?.budget);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      if (previewEl) {
        previewEl.innerHTML = '<p class="budget-preview-empty">当前周期用量读取失败，保存后可在统计页查看。</p>';
      }
    }
  };

  const renderKeys = (data) => {
    keyState = data;
    const items = Array.isArray(data?.items) ? data.items : [];
    const defaultKey = data?.defaultKey || null;
    const all = [...(defaultKey ? [defaultKey] : []), ...items];
    const count = Number(data?.count) || all.length;
    if (countEl) countEl.textContent = String(count);
    if (summaryEl) summaryEl.textContent = `共 ${count}/${KEY_MAX} 个密钥`;
    if (addBtn) addBtn.disabled = count >= KEY_MAX;
    if (!listEl) return;
    listEl.innerHTML = all.length
      ? all.map(keyRowHtml).join('')
      : '<p class="upstream-key-empty">未创建上游密钥。默认密钥沿用资源里的 API Key。</p>';
    if (data?.strategy) {
      for (const input of strategyInputs) {
        input.checked = input.value === data.strategy;
      }
    }
    refreshPanelState();
  };

  const loadKeys = async () => {
    if (!resource?.id) return;
    try {
      const data = await api.resourceUpstreamKeys(resource.id);
      if (!root.isConnected) return;
      renderKeys(data);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      if (listEl) {
        listEl.innerHTML = `<p class="upstream-key-empty">${escapeHtml(
          err.message || '上游密钥加载失败'
        )}</p>`;
      }
    }
  };

  const openKeyModal = (item = null) => {
    const isEdit = Boolean(item);
    const modal = mountModal({
      title: isEdit ? '编辑上游密钥' : '新增上游密钥',
      subtitle: '密钥加密保存，列表只显示掩码。',
      bodyHtml: keyModalHtml(item),
      footerHtml: `
        <button type="button" class="btn ghost" data-key-cancel>取消</button>
        <button type="button" class="btn primary" data-key-save>${isEdit ? '保存' : '新增'}</button>`,
      width: 480,
      onMount: (controller) => {
        const errorEl = controller.bodyEl.querySelector('[data-key-error]');
        const saveBtn = controller.footerEl.querySelector('[data-key-save]');
        controller.footerEl.querySelector('[data-key-cancel]').addEventListener('click', () => controller.close());
        saveBtn.addEventListener('click', async () => {
          const parsed = readKeyForm(controller.bodyEl, { requireKey: !isEdit });
          if (parsed.errors.length) {
            errorEl.hidden = false;
            errorEl.textContent = parsed.errors[0];
            return;
          }
          errorEl.hidden = true;
          saveBtn.disabled = true;
          try {
            if (isEdit) {
              await api.updateResourceUpstreamKey(resource.id, item.id, parsed.value);
            } else {
              await api.createResourceUpstreamKey(resource.id, parsed.value);
            }
            controller.close();
            toast(isEdit ? '上游密钥已更新' : '上游密钥已新增', 'success');
            await loadKeys();
            notifyChange();
          } catch (err) {
            if (err.status === 401) {
              onSessionExpired?.();
              controller.close();
              return;
            }
            errorEl.hidden = false;
            errorEl.textContent = err.message || '保存失败';
            saveBtn.disabled = false;
          }
        });
      },
    });
    return modal;
  };

  if (listEl) {
    listEl.addEventListener('click', async (event) => {
      const row = event.target.closest('[data-key-id]');
      if (!row || row.dataset.default === '1') return;
      const keyId = row.dataset.keyId;
      const item = (keyState?.items || []).find((entry) => String(entry.id) === keyId);
      if (!item) return;
      if (event.target.closest('[data-key-edit]')) {
        openKeyModal(item);
        return;
      }
      if (event.target.closest('[data-key-toggle]')) {
        const button = event.target.closest('[data-key-toggle]');
        button.disabled = true;
        try {
          await api.updateResourceUpstreamKey(resource.id, item.id, { enabled: !item.enabled });
          toast(item.enabled ? '上游密钥已停用' : '上游密钥已启用', 'success');
          await loadKeys();
          notifyChange();
        } catch (err) {
          if (err.status === 401) onSessionExpired?.();
          else toast(err.message || '操作失败', 'error');
          button.disabled = false;
        }
        return;
      }
      if (event.target.closest('[data-key-delete]')) {
        const ok = await confirmDialog({
          title: '吊销上游密钥',
          message: `确定吊销「${item.name}」吗？吊销后该密钥立即从轮换中移除，且无法恢复。`,
          confirmText: '吊销',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteResourceUpstreamKey(resource.id, item.id);
          toast('上游密钥已吊销', 'success');
          await loadKeys();
          notifyChange();
        } catch (err) {
          if (err.status === 401) onSessionExpired?.();
          else toast(err.message || '吊销失败', 'error');
        }
      }
    });
  }
  if (addBtn) {
    addBtn.addEventListener('click', () => openKeyModal());
  }
  root.addEventListener('input', refreshPanelState);
  root.addEventListener('change', refreshPanelState);
  refreshPanelState();

  loadPreview();
  loadKeys();

  return {
    collect() {
      const parsed = readBudgetFields(root);
      showBudgetError(parsed.errors[0] || '');
      const strategy = strategyInputs.find((input) => input.checked)?.value === 'first'
        ? 'first'
        : 'rotate';
      return {
        budget: parsed.budget,
        keyStrategy: strategy,
        budgetErrors: parsed.errors,
      };
    },
    appliedBudget() {
      return appliedBudget;
    },
    markApplied(budget) {
      appliedBudget = budget || null;
    },
    async validate() {
      const parsed = readBudgetFields(root);
      showBudgetError(parsed.errors[0] || '');
      if (parsed.errors.length) return parsed.errors[0];
      return '';
    },
    refresh() {
      loadPreview();
      loadKeys();
    },
    /** 类型/单位切换后更新 token 预算可见性；只隐藏，不清空已保存值。 */
    setTokenBudget(tokenBudget, unitLabel = '') {
      for (const field of root.querySelectorAll('[data-budget-token-field]')) {
        field.hidden = !tokenBudget;
      }
      const note = root.querySelector('[data-budget-token-note]');
      if (note) {
        note.hidden = Boolean(tokenBudget);
        if (!tokenBudget) {
          note.textContent = `当前计费单位为「${unitLabel || '非 token 单位'}」，不适用 token 预算。已保存的 token 限额会保留，但不参与拦截。`;
        }
      }
    },
    apply(nextAi = {}) {
      appliedBudget = nextAi.budget || null;
      const budget = nextAi.budget || {};
      for (const [field, value] of Object.entries({
        enabled: Boolean(budget.enabled),
        dailyTokens: budget.dailyTokens,
        monthlyTokens: budget.monthlyTokens,
        dailyCost: budget.dailyCost,
        monthlyCost: budget.monthlyCost,
        softPercent: budget.softPercent ?? 80,
        hardAction: budget.hardAction || 'reject',
      })) {
        const input = root.querySelector(`[data-budget-field="${field}"]`);
        if (!input) continue;
        if (input.type === 'checkbox') input.checked = Boolean(value);
        else input.value = inputValue(value);
      }
      showBudgetError('');
      for (const input of strategyInputs) {
        input.checked = input.value === (nextAi.keyStrategy === 'first' ? 'first' : 'rotate');
      }
      refreshPanelState();
      loadPreview();
      loadKeys();
    },
  };
}

/* ------------------------------------------------------------------ */
/* 统计页：预算用量卡片                                                */
/* ------------------------------------------------------------------ */

export function aiBudgetUsageCardHtml() {
  return `
    <article class="logs-card ai-budget-usage-card" data-ai-budget-card>
      <header class="logs-card-head ai-budget-usage-head">
        <div><h2>预算与限额</h2><p>按北京时间自然日/月统计，估算值，不是上游账单。</p></div>
        <div class="ai-budget-switches">
          <span class="status-pill" data-budget-enforcement>执行：开</span>
          <div class="range-switch" role="group" aria-label="预算作用域">
            <button type="button" class="range-btn active" data-budget-scope="aggregate" aria-pressed="true">聚合</button>
            <button type="button" class="range-btn" data-budget-scope="model" aria-pressed="false">模型</button>
          </div>
          <div class="range-switch" role="group" aria-label="预算周期">
            <button type="button" class="range-btn active" data-budget-period="day" aria-pressed="true">日</button>
            <button type="button" class="range-btn" data-budget-period="month" aria-pressed="false">月</button>
          </div>
        </div>
      </header>
      <div data-budget-usage-body>
        <p class="logs-empty-inline">正在加载预算用量…</p>
      </div>
    </article>`;
}

function budgetStatusLabel(item) {
  if (item.status === 'paused') return '执行已暂停';
  if (item.status === 'limit') return item.hardAction === 'warn' ? '已达上限（仅告警）' : '已达上限';
  if (item.status === 'warn') return '接近上限';
  return '正常';
}

function budgetUsageRows(data) {
  const items = Array.isArray(data?.items) ? data.items : [];
  if (!items.length) {
    return `<div class="ai-budget-empty">
      <p>未配置预算。预算默认关闭，不影响现有请求。</p>
      <small>在 AI 模型编辑器或聚合配置中启用预算后，这里会显示用量与限额。</small>
    </div>`;
  }
  const rows = items.map((item) => {
    const limits = item.limits || {};
    const tokensText = limits.tokens === null || limits.tokens === undefined
      ? '不限'
      : `${formatNumber(item.tokens)} / ${formatNumber(limits.tokens)}`;
    const costText = limits.cost === null || limits.cost === undefined
      ? '不限'
      : `${formatCost(item.cost)} / ${formatCost(limits.cost)}`;
    const percent = item.percent === null || item.percent === undefined
      ? null
      : Math.max(0, Math.min(100, Number(item.percent) || 0));
    const meter = percent === null
      ? '<span class="logs-muted">—</span>'
      : `<div class="logs-meter ai-budget-meter" title="${percent.toFixed(1)}%"><i style="width:${percent}%"></i></div><small>${percent.toFixed(1)}%</small>`;
    const unknown = Number(item.costUnknown) > 0
      ? `<small class="ai-budget-unknown">费用未知 ${formatNumber(item.costUnknown)} 次</small>`
      : '';
    return `
      <tr>
        <td data-label="作用域"><span class="kind-chip small">${item.scope === 'model' ? '模型' : '聚合'}</span></td>
        <td data-label="目标"><strong>${escapeHtml(item.name || '—')}</strong></td>
        <td data-label="周期">${item.period === 'month' ? '月' : '日'}<small class="logs-muted"> ${escapeHtml(item.periodKey || '')}</small></td>
        <td class="num" data-label="Token">${tokensText}</td>
        <td class="num" data-label="预估费用">${costText}${unknown}</td>
        <td data-label="使用率">${meter}</td>
        <td data-label="状态"><span class="status-pill ${item.status === 'limit' ? 'bad' : item.status === 'warn' ? 'warn' : item.status === 'paused' ? '' : 'on'}">${budgetStatusLabel(item)}</span></td>
        <td data-label="最近告警">${item.lastAlertAt ? escapeHtml(formatTime(item.lastAlertAt)) : '—'}</td>
      </tr>`;
  });
  return `
    <div class="logs-table-wrap">
      <table class="logs-table ai-budget-table mobile-cards">
        <thead><tr><th>作用域</th><th>目标</th><th>周期</th><th>Token</th><th>预估费用</th><th>使用率</th><th>状态</th><th>最近告警</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    </div>`;
}

/**
 * 在统计页 AI 标签的预算卡片内加载数据。卡片由 aiBudgetUsageCardHtml 渲染；
 * 切换到其他标签/面板重绘后旧请求自然失效（isConnected 检查）。
 */
export function mountAiBudgetUsageCard(panel, { onSessionExpired } = {}) {
  const card = panel?.querySelector('[data-ai-budget-card]');
  if (!card) return;
  const bodyEl = card.querySelector('[data-budget-usage-body]');
  const enforcementEl = card.querySelector('[data-budget-enforcement]');
  const scopeButtons = [...card.querySelectorAll('[data-budget-scope]')];
  const periodButtons = [...card.querySelectorAll('[data-budget-period]')];
  let scope = 'aggregate';
  let period = 'day';
  let seq = 0;

  const syncButtons = () => {
    for (const button of scopeButtons) {
      const active = button.dataset.budgetScope === scope;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    for (const button of periodButtons) {
      const active = button.dataset.budgetPeriod === period;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  };

  const load = async () => {
    const current = ++seq;
    if (bodyEl) bodyEl.innerHTML = '<p class="logs-empty-inline">正在加载预算用量…</p>';
    try {
      const data = await api.aiUsage({ scope, period });
      if (current !== seq || !card.isConnected || !bodyEl) return;
      const on = data?.enforcement !== false;
      if (enforcementEl) {
        enforcementEl.textContent = on ? '执行：开' : '执行：暂停';
        enforcementEl.classList.toggle('warn', !on);
      }
      const paused = on
        ? ''
        : '<div class="ai-budget-paused">全局预算执行已暂停：不返回 429、不发预算告警，用量仍在计数。<a href="#/settings">去开启</a></div>';
      bodyEl.innerHTML = `${paused}${budgetUsageRows(data)}`;
    } catch (err) {
      if (current !== seq || !card.isConnected || !bodyEl) return;
      if (err.status === 401) {
        onSessionExpired?.();
        return;
      }
      bodyEl.innerHTML = `<div class="ai-budget-empty">
        <p>预算用量加载失败</p>
        <small>${escapeHtml(err.message || '请稍后重试')}</small>
        <button type="button" class="btn ghost small" data-budget-retry>重试</button>
      </div>`;
      bodyEl.querySelector('[data-budget-retry]')?.addEventListener('click', load);
    }
  };

  for (const button of scopeButtons) {
    button.addEventListener('click', () => {
      scope = button.dataset.budgetScope;
      syncButtons();
      load();
    });
  }
  for (const button of periodButtons) {
    button.addEventListener('click', () => {
      period = button.dataset.budgetPeriod;
      syncButtons();
      load();
    });
  }
  syncButtons();
  load();
}
