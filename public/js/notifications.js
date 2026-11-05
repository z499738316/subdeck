import { api } from './api.js';
import {
  confirmDialog,
  escapeHtml,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';

/*
 * 设置 → 通知与体检（D2 设置 + D5 渠道）
 * 独立模块，由 app.js 在设置页挂载；卸载时关闭遗留弹窗与监听。
 * 发送记录已迁至「统计与日志 → 通知记录」，本模块不再请求
 * GET /api/notification-deliveries。
 */

const TYPES = [
  { key: 'feishu', label: '飞书群机器人', icon: 'send', desc: '群自定义机器人 Webhook' },
  { key: 'pushplus', label: 'PushPlus', icon: 'send', desc: '微信推送 · 需实名' },
  { key: 'webhook', label: 'Webhook', icon: 'link', desc: '通用 HTTP POST' },
];

const TYPE_LABELS = Object.fromEntries(TYPES.map((item) => [item.key, item.label]));
const EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  test: '测试',
};
const FEISHU_URL_RE = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[^\s/]+$/;

let active = null;

export function unmountNotificationSettings() {
  if (!active) return;
  active.destroy();
  active = null;
}

export async function mountNotificationSettings(root, context = {}) {
  unmountNotificationSettings();
  if (!root) return null;
  const controller = createController(root, context);
  active = controller;
  await controller.load();
  return controller;
}

function createController(root, context) {
  let settings = { ...(context.settings || {}) };
  let channels = [];
  let channelsLoading = true;
  let channelsError = '';
  let destroyed = false;
  let openModals = [];

  const onSessionExpired = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const sectionHtml = () => `
    <section class="settings-section notify-section" id="settings-notify">
      <div class="settings-section-head">
        <h2>通知与体检</h2>
        <p>订阅体检频率与阈值、书源体检、通知渠道。发送记录已移至『统计与日志 → 通知记录』。</p>
      </div>
      <div class="settings-grid">
        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('shield', 18)}</div>
            <div class="panel-heading">
              <h2>订阅体检</h2>
              <p>自动体检只检查启用中的远程订阅；本地内容不参与。</p>
            </div>
          </div>
          <form class="panel-body" id="check-settings-form">
            <label class="switch-row">
              <input type="checkbox" id="check-auto" ${settings.autoEnabled !== false ? 'checked' : ''}>
              <span>自动体检</span>
            </label>
            <label class="field">
              <span>体检间隔</span>
              <select id="check-interval" ${settings.autoEnabled === false ? 'disabled' : ''}>
                ${[6, 12, 24]
                  .map((hours) => `<option value="${hours}" ${Number(settings.intervalHours) === hours ? 'selected' : ''}>每 ${hours} 小时</option>`)
                  .join('')}
              </select>
              <small>最短 6 小时；服务启动后至少延迟 60 秒开始。</small>
            </label>
            <div class="form-grid">
              <label class="field">
                <span>流量提醒阈值</span>
                <input id="check-flow-threshold" type="number" min="50" max="95" step="1" value="${escapeHtml(settings.flowThreshold ?? 80)}">
                <small>已用 ≥ 该百分比（50–95）。</small>
              </label>
              <label class="field">
                <span>到期提醒阈值</span>
                <input id="check-expire-days" type="number" min="1" max="30" step="1" value="${escapeHtml(settings.expireDays ?? 7)}">
                <small>剩余 ≤ 该天数（1–30），已到期视为命中。</small>
              </label>
            </div>
            <p class="form-note" id="check-settings-note"></p>
            <div class="panel-actions">
              <button type="submit" class="btn primary">${icon('save', 15)}保存体检设置</button>
            </div>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('send', 18)}</div>
            <div class="panel-heading">
              <h2>通知策略</h2>
              <p>同一事件在同一渠道内去重。</p>
            </div>
          </div>
          <form class="panel-body" id="notify-policy-form">
            <label class="field">
              <span>去重窗口</span>
              <div class="input-with-btn">
                <input id="notify-dedupe" type="number" min="1" max="60" step="1" value="${escapeHtml(settings.notificationDedupeMinutes ?? 10)}">
                <span class="check-unit">分钟</span>
              </div>
              <small>范围 1–60 分钟。订阅阈值另受每订阅 24 小时限制，来源同步失败另受每资源 24 小时限制。</small>
            </label>
            <div class="advanced-box">
              <p><strong>固定限制</strong></p>
              <p>测试通知只尝试 1 次（10 秒）；正式通知失败重试 2 次（1s/4s）；单次最多 5 次重定向。</p>
              <p>未配置通知渠道时，阈值只在看板显示标记，不报错。</p>
            </div>
            <p class="form-note" id="notify-policy-note"></p>
            <div class="panel-actions">
              <button type="submit" class="btn primary">${icon('save', 15)}保存通知设置</button>
            </div>
          </form>
        </section>

        <section class="panel wide" id="settings-book-checks">
          <div class="panel-head">
            <div class="panel-icon">${icon('shield', 18)}</div>
            <div class="panel-heading">
              <h2>书源体检</h2>
              <p>只对启用中的书源合集做网络可达性探测，不执行书源 JS，不修改任何书源。</p>
            </div>
          </div>
          <div class="panel-body check-settings-body">
            <form id="book-check-settings-form" class="check-settings-form">
              <label class="switch-row">
                <input type="checkbox" id="book-check-auto" ${settings.bookSourceCheckAutoEnabled === true ? 'checked' : ''}>
                <span>自动体检</span>
              </label>
              <label class="field">
                <span>体检间隔</span>
                <select id="book-check-interval" ${settings.bookSourceCheckAutoEnabled === true ? '' : 'disabled'}>
                  ${[24, 72, 168]
                    .map(
                      (hours) =>
                        `<option value="${hours}" ${Number(settings.bookSourceCheckIntervalHours || 24) === hours ? 'selected' : ''}>每 ${hours} 小时</option>`
                    )
                    .join('')}
                </select>
                <small>开启后服务启动至少 60 秒后开始；每轮最多 200 条，最久未检查优先；有批次运行则跳过本轮；不占用手动限频。</small>
              </label>
              <p class="form-note" id="book-check-settings-note"></p>
              <div class="panel-actions">
                <button type="submit" class="btn primary">${icon('save', 15)}保存书源体检设置</button>
                <button type="button" class="btn ghost" data-open-book-checks>${icon('book', 15)}打开书源体检看板</button>
              </div>
              <p class="check-muted">通知：一个批次正常完成且有明确结论 ≥5 条、疑似失效 ≥30% 时派发「书源大面积失效」；同一事件 24 小时最多一次，每渠道再按去重窗口限制。已有渠道不会自动订阅。</p>
            </form>
            <div class="advanced-box check-settings-fixed">
              <p><strong>固定限制</strong></p>
              <p>单次 200 条 / 800 请求；并发 4；同域 1 次/秒；单请求 10 秒；单书源 30 秒；批次 5 分钟。</p>
              <p>手动批次 5 分钟一次；单条复检 5 分钟一次；页面可随时取消。</p>
              <p>大面积失效：有明确结论 ≥5 且疑似 ≥30%。</p>
            </div>
          </div>
        </section>

        <section class="panel wide">
          <div class="panel-head">
            <div class="panel-icon">${icon('send', 18)}</div>
            <div class="panel-heading">
              <h2>通知渠道</h2>
              <p>飞书群机器人 / PushPlus / Webhook，最多 10 个；密钥只显示掩码。</p>
            </div>
            <button type="button" class="btn small ghost" data-channel-add>${icon('plus', 14)}新增渠道</button>
          </div>
          <div class="panel-body">
            <div class="channel-panel-toolbar">
              <span class="field-hint" data-channel-count>已配置 0/10 个渠道</span>
              <button type="button" class="link-btn channel-records-link" data-open-deliveries>查看通知记录 →</button>
            </div>
            <div id="channel-list" aria-live="polite"></div>
          </div>
        </section>
      </div>
    </section>`;

  const renderSection = () => {
    if (destroyed) return;
    root.innerHTML = sectionHtml();
    paintChannels();
  };

  const paintChannelCount = () => {
    const count = root.querySelector('[data-channel-count]');
    if (count) count.textContent = `已配置 ${channels.length}/10 个渠道`;
  };

  const paintChannels = () => {
    const box = root.querySelector('#channel-list');
    const addBtn = root.querySelector('[data-channel-add]');
    if (addBtn) {
      addBtn.disabled = channels.length >= 10;
      addBtn.title = channels.length >= 10 ? '最多 10 个渠道' : '';
    }
    paintChannelCount();
    if (!box) return;
    box.setAttribute('aria-busy', channelsLoading ? 'true' : 'false');
    if (channelsLoading) {
      box.innerHTML = `<div class="check-skeleton-row"></div><div class="check-skeleton-row"></div>`;
      return;
    }
    if (channelsError) {
      box.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>无法读取通知渠道</strong><small>${escapeHtml(channelsError)}</small></span><button type="button" class="btn small ghost" data-channel-retry>重试</button></div>`;
      return;
    }
    if (!channels.length) {
      box.innerHTML = `<div class="empty check-empty-inline">
        <div class="empty-icon">${icon('send', 24)}</div>
        <h2>还没有通知渠道</h2>
        <p>添加渠道后，来源同步失败、订阅阈值和书源大面积失效可以推送到手机。</p>
        <div class="empty-actions"><button type="button" class="btn primary" data-channel-add>${icon('plus', 15)}添加渠道</button></div>
      </div>`;
      return;
    }
    box.innerHTML = `
      <div class="check-channel-list">
        ${channels
          .map((channel) => {
            const legacy = Boolean(channel.legacy);
            const available = channel.configAvailable !== false;
            const sendable = channel.sendable !== false && available;
            const typeLabel = legacy
              ? '旧类型（已下线）'
              : channel.typeLabel || TYPE_LABELS[channel.type] || channel.type;
            const testTitle = legacy
              ? '该类型已下线'
              : !available
                ? '配置不可用，请先编辑'
                : '';
            return `<div class="check-channel-row${legacy ? ' is-legacy' : ''}" data-channel-id="${channel.id}">
              <div class="check-channel-main">
                <div class="check-channel-title">
                  <strong class="check-channel-name">${escapeHtml(channel.name)}</strong>
                  <span class="mini-badge${legacy ? ' warn-badge legacy-badge' : ''}">${escapeHtml(typeLabel)}</span>
                  ${legacy ? `<span class="check-muted">原类型 ${escapeHtml(channel.type)}</span>` : ''}
                  <span class="status-pill ${channel.enabled ? 'on' : ''}">${channel.enabled ? '已启用' : '已停用'}</span>
                  ${!available && !legacy ? '<span class="mini-badge warn-badge">配置不可用</span>' : ''}
                </div>
                <div class="check-channel-meta">
                  ${
                    channel.maskedTarget
                      ? `<code class="check-mask">${escapeHtml(channel.maskedTarget)}</code>`
                      : '<span class="check-muted">配置不可用</span>'
                  }
                  ${channel.events.map((event) => `<span class="mini-badge">${escapeHtml(EVENT_LABELS[event] || event)}</span>`).join('')}
                  ${!legacy && channel.allowPrivate ? '<span class="mini-badge warn-badge">允许内网</span>' : ''}
                  ${channel.lastTestAt ? `<span class="check-muted">上次测试 ${escapeHtml(timeAgo(channel.lastTestAt))}</span>` : ''}
                </div>
                ${
                  legacy
                    ? '<p class="check-channel-legacy-note">该渠道类型已下线，不会发送通知；可删除或编辑转换为新类型。</p>'
                    : !available
                      ? '<p class="check-channel-legacy-note">配置不可用，请重新填写或删除。</p>'
                      : ''
                }
                <p class="check-channel-status" data-channel-status="${channel.id}" aria-live="polite"></p>
              </div>
              <div class="check-channel-actions">
                <label class="switch-row compact${legacy ? ' is-disabled' : ''}">
                  <input type="checkbox" data-channel-toggle="${channel.id}"
                    ${channel.enabled ? 'checked' : ''}
                    ${legacy ? 'disabled aria-disabled="true" title="旧类型不可启用"' : ''}
                    aria-label="${channel.enabled ? '停用' : '启用'} ${escapeHtml(channel.name)}">
                  <span>${channel.enabled ? '已启用' : '已停用'}</span>
                </label>
                <button type="button" class="btn ghost small" data-channel-test="${channel.id}"
                  ${sendable ? '' : 'disabled'} title="${escapeHtml(testTitle)}">发送测试</button>
                <button type="button" class="btn ghost small" data-channel-edit="${channel.id}">编辑</button>
                <button type="button" class="btn ghost small danger-text" data-channel-delete="${channel.id}">删除</button>
              </div>
            </div>`;
          })
          .join('')}
      </div>`;
  };

  const loadChannels = async () => {
    channelsLoading = true;
    channelsError = '';
    paintChannels();
    try {
      const data = await api.notificationChannels();
      if (destroyed) return;
      channels = Array.isArray(data.items) ? data.items : [];
    } catch (err) {
      if (onSessionExpired(err)) return;
      channelsError = err.message || '无法读取通知渠道';
    } finally {
      channelsLoading = false;
      if (!destroyed) paintChannels();
    }
  };

  const saveCheckSettings = async () => {
    const note = root.querySelector('#check-settings-note');
    const auto = root.querySelector('#check-auto').checked;
    const interval = Number(root.querySelector('#check-interval').value);
    const flow = Number(root.querySelector('#check-flow-threshold').value);
    const expire = Number(root.querySelector('#check-expire-days').value);
    note.className = 'form-note';
    if (!Number.isInteger(flow) || flow < 50 || flow > 95) {
      note.className = 'form-note error-text';
      note.textContent = '流量提醒阈值必须是 50-95 的整数';
      return;
    }
    if (!Number.isInteger(expire) || expire < 1 || expire > 30) {
      note.className = 'form-note error-text';
      note.textContent = '到期提醒阈值必须是 1-30 的整数';
      return;
    }
    note.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({
        checkAutoEnabled: auto,
        checkIntervalHours: interval,
        checkFlowThreshold: flow,
        checkExpireDays: expire,
      });
      if (destroyed) return;
      settings = { ...settings, ...saved.settings };
      context.onSettingsSaved?.(saved.settings);
      note.className = 'form-note success-text';
      note.textContent = '体检设置已保存';
      toast('体检设置已保存', 'success');
    } catch (err) {
      if (onSessionExpired(err)) return;
      note.className = 'form-note error-text';
      note.textContent = err.message || '保存失败';
    }
  };

  const savePolicySettings = async () => {
    const note = root.querySelector('#notify-policy-note');
    const dedupe = Number(root.querySelector('#notify-dedupe').value);
    note.className = 'form-note';
    if (!Number.isInteger(dedupe) || dedupe < 1 || dedupe > 60) {
      note.className = 'form-note error-text';
      note.textContent = '去重窗口必须是 1-60 的整数分钟';
      return;
    }
    note.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({ notificationDedupeMinutes: dedupe });
      if (destroyed) return;
      settings = { ...settings, ...saved.settings };
      context.onSettingsSaved?.(saved.settings);
      note.className = 'form-note success-text';
      note.textContent = '通知设置已保存';
      toast('通知设置已保存', 'success');
    } catch (err) {
      if (onSessionExpired(err)) return;
      note.className = 'form-note error-text';
      note.textContent = err.message || '保存失败';
    }
  };

  const saveBookCheckSettings = async () => {
    const note = root.querySelector('#book-check-settings-note');
    const auto = root.querySelector('#book-check-auto').checked;
    const interval = Number(root.querySelector('#book-check-interval').value);
    note.className = 'form-note';
    if (![24, 72, 168].includes(interval)) {
      note.className = 'form-note error-text';
      note.textContent = '体检间隔只能是 24、72 或 168 小时';
      return;
    }
    note.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({
        bookSourceCheckAutoEnabled: auto,
        bookSourceCheckIntervalHours: interval,
      });
      if (destroyed) return;
      settings = { ...settings, ...saved.settings };
      context.onSettingsSaved?.(saved.settings);
      note.className = 'form-note success-text';
      note.textContent = '书源体检设置已保存';
      toast('书源体检设置已保存', 'success');
    } catch (err) {
      if (onSessionExpired(err)) return;
      note.className = 'form-note error-text';
      note.textContent = err.message || '保存失败';
    }
  };

  const typeOptions = (selected) =>
    TYPES.map(
      (item) => `<button type="button" class="kind-option ${selected === item.key ? 'active' : ''}" data-channel-type="${item.key}" role="radio" aria-checked="${selected === item.key}">
        <span class="kind-option-icon">${icon(item.icon, 17)}</span>
        <span class="kind-option-text"><strong>${item.label}</strong><small>${item.desc}</small></span>
      </button>`
    ).join('');

  const fieldError = (field) =>
    `<small class="form-error" id="channel-error-${field}" data-error-for="${field}" hidden></small>`;

  const secretPlaceholder = (channel, label, sameType = true) =>
    sameType && channel?.hasSecret ? '已保存 ****，留空保持不变' : label;

  const fieldsHtml = (type, channel) => {
    if (type === 'feishu') {
      const saved = channel?.type === 'feishu' && channel.configAvailable;
      return `
        <label class="field">
          <span>Webhook 地址 *</span>
          <div class="input-with-btn">
            <input id="channel-url" type="url" inputmode="url" maxlength="2048" value=""
              placeholder="${escapeHtml(saved ? `已保存 ${channel.maskedTarget}，留空保持不变` : 'https://open.feishu.cn/open-apis/bot/v2/hook/…')}"
              spellcheck="false" autocomplete="off">
            ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="url" title="清除已保存的 Webhook 地址">${icon('trash', 15)}</button>` : ''}
          </div>
          ${fieldError('url')}
          <small data-secret-note="url">在飞书群 → 设置 → 群机器人 → 添加自定义机器人，复制 Webhook 地址；安全设置选『自定义关键词』并填写 Sub-Deck。</small>
          <small>只支持 open.feishu.cn 官方地址；本版本不支持签名校验。</small>
        </label>`;
    }
    if (type === 'pushplus') {
      const saved = channel?.type === 'pushplus' && channel.configAvailable;
      return `
        <label class="field">
          <span>Token *</span>
          <div class="input-with-btn">
            <input id="channel-token" type="password" maxlength="256"
              placeholder="${secretPlaceholder(channel, 'PushPlus 微信扫码登录后获取的 token', saved)}"
              autocomplete="new-password">
            ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="token" title="清除已保存的 Token">${icon('trash', 15)}</button>` : ''}
          </div>
          ${fieldError('token')}
          <small data-secret-note="token">在 PushPlus 微信扫码登录后获取 token；需完成实名认证；免费额度 200 条/天、5 次/分钟，相同内容 1 小时最多 3 条。</small>
          <small>发送到 <code>https://www.pushplus.plus/send</code>；测试成功只表示已提交，请在微信中确认。</small>
        </label>`;
    }
    if (type === 'webhook') {
      const saved = channel?.type === 'webhook' && channel.configAvailable;
      return `
        <label class="field">
          <span>Webhook URL *</span>
          <input id="channel-url" maxlength="2048" value="" placeholder="${escapeHtml(channel?.type === 'webhook' && channel.configAvailable ? `已保存 ${channel.maskedTarget}，留空保持不变` : 'https://example.com/hooks/subdeck')}" spellcheck="false" autocomplete="off">
          ${fieldError('url')}
          <small>只发 POST JSON；不会发送订阅地址、token 或完整 URL。</small>
        </label>
        <div class="form-grid">
          <label class="field">
            <span>鉴权头名称</span>
            <input id="channel-header-name" maxlength="100" value="${escapeHtml(channel?.meta?.headerName || '')}" placeholder="可选，例如 Authorization" autocomplete="off" spellcheck="false">
            ${fieldError('headerName')}
          </label>
          <label class="field">
            <span>鉴权头值</span>
            <div class="input-with-btn">
              <input id="channel-header-value" type="password" maxlength="2048" placeholder="${secretPlaceholder(channel, '可选，加密保存', saved)}" autocomplete="new-password">
              ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="headerValue" title="清除已保存的鉴权头值">${icon('trash', 15)}</button>` : ''}
            </div>
            <small data-secret-note="headerValue">${saved && channel.hasSecret ? '留空保持不变；点击右侧按钮可清除。' : '可选，值会加密保存。'}</small>
          </label>
        </div>
        <label class="switch-row">
          <input type="checkbox" id="channel-allow-private" ${channel?.type === 'webhook' && channel.allowPrivate ? 'checked' : ''}>
          <span>允许内网/本机（高风险）</span>
        </label>
        <p class="form-note check-risk-note">开启后该渠道可访问本机、RFC1918 内网、link-local 等地址；请确认目标地址可信。每次重定向仍会重新校验。</p>`;
    }
    return '<p class="field-hint">请选择新类型后填写连接信息</p>';
  };

  const openChannelModal = (channel = null) => {
    const editing = Boolean(channel);
    let type = channel ? (channel.legacy ? '' : channel.type) : 'feishu';
    let clearUrl = false;
    let clearToken = false;
    let clearHeaderValue = false;
    let saving = false;
    let testing = false;

    const legacyWarning = channel?.legacy
      ? `<div class="legacy-warning">
          <span class="legacy-warning-icon">${icon('alert', 17)}</span>
          <div>
            <strong>该渠道为旧类型（已下线）</strong>
            <p>该渠道类型已下线，不会发送通知；可删除或编辑转换为新类型。保存前请改选飞书群机器人 / PushPlus / Webhook，并重新填写连接信息；转换后默认停用。</p>
            ${!channel.configAvailable ? '<p>当前配置无法解密，请重新填写。</p>' : ''}
          </div>
        </div>`
      : '';

    const currentConfig =
      editing && !channel.legacy && channel.configAvailable
        ? `<p class="field-hint check-current-config">当前配置：${escapeHtml(channel.typeLabel || TYPE_LABELS[channel.type] || channel.type)} · <code>${escapeHtml(channel.maskedTarget)}</code>；敏感字段留空保持不变。</p>`
        : '';

    const unavailableNote =
      editing && !channel.legacy && !channel.configAvailable
        ? `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>配置不可用，请重新填写</strong><small>secret.key 可能缺失或已更换。</small></span></div>`
        : '';

    const bodyHtml = `
      <div class="check-channel-form">
        ${legacyWarning}
        ${currentConfig}
        ${unavailableNote}
        <div class="field">
          <span>渠道类型 *</span>
          <div class="kind-picker channel-type-picker" role="radiogroup" aria-label="通知渠道类型">${typeOptions(type)}</div>
          ${fieldError('type')}
        </div>
        <label class="field">
          <span>名称 *</span>
          <input id="channel-name" maxlength="64" value="${escapeHtml(channel?.name || '')}" placeholder="例如：手机通知" autocomplete="off" data-autofocus>
          ${fieldError('name')}
          <small>最多 64 字符，名称唯一。</small>
        </label>
        ${
          channel?.legacy
            ? ''
            : `<label class="switch-row">
                <input type="checkbox" id="channel-enabled" ${channel?.enabled === false ? '' : 'checked'}>
                <span>启用该渠道</span>
              </label>`
        }
        <div id="channel-fields">${fieldsHtml(type, channel)}</div>
        <div class="field">
          <span>事件订阅</span>
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="source_sync_failed" ${!channel || channel.events.includes('source_sync_failed') ? 'checked' : ''}>
            <span>来源同步失败</span>
          </label>
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="subscription_threshold" ${!channel || channel.events.includes('subscription_threshold') ? 'checked' : ''}>
            <span>订阅流量/到期</span>
          </label>
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="book_source_check_failed" ${!channel || channel.events.includes('book_source_check_failed') ? 'checked' : ''}>
            <span>书源大面积失效</span>
          </label>
          <small>新建渠道默认订阅全部事件；已有渠道需手动勾选新事件。</small>
        </div>
        <div class="check-test-box">
          <button type="button" class="btn ghost" data-channel-draft-test>${icon('send', 15)}发送测试</button>
          <span class="check-muted">测试只尝试 1 次，最长 10 秒；测试成功不会自动保存。</span>
          <p class="check-test-status" data-channel-test-status role="status" aria-live="polite"></p>
        </div>
        <p class="form-error" data-channel-general-error hidden></p>
      </div>`;

    const modal = mountModal({
      title: editing ? '编辑通知渠道' : '新增通知渠道',
      subtitle: editing ? '密钥字段留空表示保持已保存值。' : '保存后可在事件命中时收到提醒。',
      width: 640,
      bodyHtml,
      footerHtml: `<button type="button" class="btn ghost" data-modal-cancel>取消</button><button type="button" class="btn primary" data-channel-save>保存</button>`,
      onClose: () => {
        openModals = openModals.filter((item) => item !== modal);
      },
    });
    modal.el.classList.add('channel-modal');
    openModals.push(modal);

    const fieldsEl = modal.bodyEl.querySelector('#channel-fields');
    const testStatus = modal.bodyEl.querySelector('[data-channel-test-status]');
    const generalError = modal.bodyEl.querySelector('[data-channel-general-error]');
    const testBtn = modal.bodyEl.querySelector('[data-channel-draft-test]');
    const saveBtn = modal.footerEl.querySelector('[data-channel-save]');

    const clearErrors = () => {
      modal.bodyEl.querySelectorAll('[data-error-for]').forEach((el) => {
        el.hidden = true;
        el.textContent = '';
      });
      modal.bodyEl.querySelectorAll('[aria-invalid="true"]').forEach((el) => {
        el.removeAttribute('aria-invalid');
        el.removeAttribute('aria-describedby');
      });
      generalError.hidden = true;
      generalError.textContent = '';
    };

    const inputForField = (field) => {
      if (field === 'url') return modal.bodyEl.querySelector('#channel-url');
      if (field === 'token') return modal.bodyEl.querySelector('#channel-token');
      if (field === 'headerValue') return modal.bodyEl.querySelector('#channel-header-value');
      if (field === 'headerName') return modal.bodyEl.querySelector('#channel-header-name');
      if (field === 'type') return null;
      return modal.bodyEl.querySelector(`#channel-${field}`);
    };

    const showError = (field, message) => {
      const box = modal.bodyEl.querySelector(`[data-error-for="${field}"]`);
      if (box) {
        box.hidden = false;
        box.textContent = message;
      }
      const input = inputForField(field);
      if (input) {
        input.setAttribute('aria-invalid', 'true');
        if (box?.id) input.setAttribute('aria-describedby', box.id);
      }
    };

    const showGeneral = (message) => {
      generalError.hidden = false;
      generalError.textContent = message;
    };

    const scrollToFirstError = () => {
      const first = modal.bodyEl.querySelector('[data-error-for]:not([hidden])');
      first?.scrollIntoView({ block: 'center' });
    };

    const paintSecretState = () => {
      const urlNote = modal.bodyEl.querySelector('[data-secret-note="url"]');
      if (urlNote && clearUrl) urlNote.textContent = '保存后将清除已保存的 Webhook 地址，请重新填写。';
      const tokenNote = modal.bodyEl.querySelector('[data-secret-note="token"]');
      if (tokenNote && clearToken) tokenNote.textContent = '保存后将清除已保存的 Token。重新输入可取消清除。';
      const headerNote = modal.bodyEl.querySelector('[data-secret-note="headerValue"]');
      if (headerNote && clearHeaderValue) headerNote.textContent = '保存后将清除已保存的鉴权头值。重新输入可取消清除。';
    };

    const renderFields = () => {
      fieldsEl.innerHTML = fieldsHtml(type, channel);
      paintSecretState();
    };

    const setType = (next) => {
      if (next === type) return;
      type = next;
      clearUrl = false;
      clearToken = false;
      clearHeaderValue = false;
      modal.bodyEl.querySelectorAll('[data-channel-type]').forEach((button) => {
        const selected = button.dataset.channelType === type;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-checked', String(selected));
      });
      renderFields();
      clearErrors();
      if (editing && channel.type !== type) {
        showGeneral('切换类型后需重新填写连接信息。');
      }
    };

    const collect = () => {
      const events = Array.from(modal.bodyEl.querySelectorAll('[data-channel-event]:checked')).map(
        (input) => input.dataset.channelEvent
      );
      const allowPrivate = modal.bodyEl.querySelector('#channel-allow-private');
      const enabledInput = modal.bodyEl.querySelector('#channel-enabled');
      const payload = {
        type,
        name: modal.bodyEl.querySelector('#channel-name').value.trim(),
        events,
        allowPrivate: allowPrivate ? allowPrivate.checked : false,
      };
      if (enabledInput) payload.enabled = enabledInput.checked;
      if (editing) payload.id = channel.id;
      const url = modal.bodyEl.querySelector('#channel-url')?.value.trim();
      if (url) payload.url = url;
      if (clearUrl) payload.clearUrl = true;
      if (type === 'pushplus') {
        const token = modal.bodyEl.querySelector('#channel-token')?.value.trim();
        if (token) payload.token = token;
        if (clearToken) payload.clearToken = true;
      } else if (type === 'webhook') {
        const headerName = modal.bodyEl.querySelector('#channel-header-name')?.value.trim();
        if (headerName) payload.headerName = headerName;
        const headerValue = modal.bodyEl.querySelector('#channel-header-value')?.value.trim();
        if (headerValue) payload.headerValue = headerValue;
        if (clearHeaderValue) payload.clearHeaderValue = true;
      }
      return payload;
    };

    const validate = (payload, forTest = false) => {
      clearErrors();
      const errors = [];
      if (!payload.type) {
        errors.push({ field: 'type', message: '请选择新的渠道类型' });
      }
      if (!payload.name) errors.push({ field: 'name', message: '渠道名称不能为空' });
      const sameSavedConfig =
        editing && !channel.legacy && channel.configAvailable && channel.type === type;
      if (type === 'feishu') {
        if (!payload.url && !sameSavedConfig) {
          errors.push({ field: 'url', message: '飞书 Webhook 地址不能为空' });
        } else if (payload.url && !FEISHU_URL_RE.test(payload.url)) {
          errors.push({
            field: 'url',
            message: '请输入 https://open.feishu.cn/open-apis/bot/v2/hook/<token> 格式的地址',
          });
        }
      } else if (type === 'pushplus') {
        if (!payload.token && !sameSavedConfig) {
          errors.push({ field: 'token', message: 'PushPlus Token 不能为空' });
        } else if (payload.token && (payload.token.length < 8 || payload.token.length > 256)) {
          errors.push({ field: 'token', message: 'PushPlus Token 长度需为 8–256 个字符' });
        }
      } else if (type === 'webhook') {
        if (!payload.url && !sameSavedConfig) {
          errors.push({ field: 'url', message: 'Webhook URL 不能为空' });
        }
        if (
          forTest &&
          payload.headerName &&
          !payload.headerValue &&
          !(editing && channel.type === 'webhook')
        ) {
          errors.push({ field: 'headerValue', message: '请填写鉴权头值，或清空鉴权头名称' });
        }
      }
      return errors;
    };

    const paintErrors = (errors) => {
      for (const item of errors) showError(item.field, item.message);
      scrollToFirstError();
    };

    const applyServerErrors = (err) => {
      const list = Array.isArray(err?.data?.error?.errors) ? err.data.error.errors : [];
      const mapped = [];
      for (const message of list.length ? list : [err.message || '保存失败']) {
        if (message.includes('名称')) mapped.push({ field: 'name', message });
        else if (message.includes('类型')) mapped.push({ field: 'type', message });
        else if (message.includes('Token') || message.includes('token')) mapped.push({ field: 'token', message });
        else if (message.includes('鉴权头')) mapped.push({ field: 'headerName', message });
        else if (message.includes('Webhook') || message.includes('地址') || message.includes('URL')) mapped.push({ field: 'url', message });
      }
      if (mapped.length) paintErrors(mapped);
      else {
        showGeneral(err.message || '保存失败');
        generalError.scrollIntoView({ block: 'center' });
      }
    };

    const runDraftTest = async () => {
      if (testing) return;
      const payload = collect();
      const errors = validate(payload, true);
      if (errors.length) {
        paintErrors(errors);
        return;
      }
      testing = true;
      clearErrors();
      testStatus.className = 'check-test-status';
      testStatus.textContent = '正在发送测试通知…（最长 10 秒）';
      testBtn.disabled = true;
      try {
        const { result } = await api.testNotificationDraft(payload);
        if (destroyed || !testStatus.isConnected) return;
        if (result.ok) {
          testStatus.className = 'check-test-status success-text';
          testStatus.textContent = `${result.message}。测试成功，仍需保存。`;
          toast(result.message, 'success');
        } else {
          testStatus.className = 'check-test-status error-text';
          testStatus.textContent = result.message;
          toast('测试通知发送失败', 'error');
        }
      } catch (err) {
        if (onSessionExpired(err)) return;
        if (!testStatus.isConnected) return;
        testStatus.className = 'check-test-status error-text';
        testStatus.textContent = `测试失败：${err.message}`;
        applyServerErrors(err);
      } finally {
        testing = false;
        if (testBtn.isConnected) testBtn.disabled = false;
      }
    };

    const save = async () => {
      if (saving) return;
      const payload = collect();
      const errors = validate(payload, false);
      if (errors.length) {
        paintErrors(errors);
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      try {
        if (editing) await api.updateNotificationChannel(channel.id, payload);
        else await api.createNotificationChannel(payload);
        if (destroyed) return;
        modal.close();
        toast(editing ? '通知渠道已保存' : '通知渠道已添加', 'success');
        await loadChannels();
      } catch (err) {
        if (onSessionExpired(err)) return;
        applyServerErrors(err);
      } finally {
        saving = false;
        if (saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.innerHTML = '保存';
        }
      }
    };

    modal.bodyEl.querySelectorAll('[data-channel-type]').forEach((button) => {
      button.addEventListener('click', () => setType(button.dataset.channelType));
    });
    modal.bodyEl.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-clear-secret]');
      if (!button) return;
      const target = button.dataset.clearSecret;
      const labels = {
        url: ['清除已保存的 Webhook 地址', '清除后该渠道将无法发送，直到重新填写地址。'],
        token: ['清除已保存的 Token', '清除后该渠道将无法发送，直到重新填写。'],
        headerValue: ['清除鉴权头值', '清除后该渠道的鉴权头将不再发送，直到重新填写。'],
      };
      const [title, message] = labels[target] || labels.token;
      const ok = await confirmDialog({
        title,
        message,
        confirmText: '清除',
        danger: true,
      });
      if (!ok) return;
      if (target === 'url') clearUrl = true;
      else if (target === 'token') clearToken = true;
      else clearHeaderValue = true;
      const input = inputForField(target);
      if (input) {
        input.value = '';
        input.placeholder = '保存后清除';
      }
      paintSecretState();
    });
    modal.bodyEl.querySelectorAll('[data-channel-event]').forEach((input) => {
      input.addEventListener('change', () => {
        const checked = modal.bodyEl.querySelectorAll('[data-channel-event]:checked');
        if (!checked.length) {
          input.checked = true;
          toast('至少保留一个事件订阅', 'warn');
        }
      });
    });
    fieldsEl.addEventListener('change', (event) => {
      if (event.target?.id === 'channel-allow-private' && event.target.checked) {
        toast('已允许该渠道访问内网/本机地址，请确认目标可信', 'warn', 4200);
      }
    });
    testBtn.addEventListener('click', runDraftTest);
    saveBtn.addEventListener('click', save);
    modal.footerEl
      .querySelector('[data-modal-cancel]')
      ?.addEventListener('click', () => modal.close());
  };

  const setChannelStatus = (id, text, tone = '') => {
    const el = root.querySelector(`[data-channel-status="${id}"]`);
    if (!el) return;
    el.className = `check-channel-status ${tone}`;
    el.textContent = text;
  };

  const testSavedChannel = async (channel, button) => {
    if (!channel || channel.legacy || channel.sendable === false || button.disabled) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = '发送中…';
    setChannelStatus(channel.id, '正在发送测试通知…（最长 10 秒）');
    try {
      const { result } = await api.testNotificationChannel(channel.id);
      if (destroyed) return;
      if (result.ok) {
        setChannelStatus(channel.id, result.message, 'success-text');
        toast(result.message, 'success');
      } else {
        setChannelStatus(channel.id, result.message, 'error-text');
        toast('测试通知发送失败', 'error');
      }
    } catch (err) {
      if (onSessionExpired(err)) return;
      setChannelStatus(channel.id, `失败：${err.message}`, 'error-text');
      toast(err.message || '测试通知发送失败', 'error');
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  };

  const toggleChannel = async (channel, enabled) => {
    if (!channel || channel.legacy) {
      paintChannels();
      return;
    }
    if (enabled) {
      try {
        const { channel: next } = await api.setNotificationChannelEnabled(channel.id, {
          enabled: true,
        });
        Object.assign(channel, next);
        paintChannels();
        toast('通知渠道已启用', 'success');
      } catch (err) {
        if (onSessionExpired(err)) return;
        toast(err.message || '操作失败', 'error');
        paintChannels();
      }
      return;
    }
    const ok = await confirmDialog({
      title: '停用通知渠道',
      message: `「${channel.name}」停用后将不再发送任何通知。确定停用吗？`,
      confirmText: '停用',
    });
    if (!ok) {
      paintChannels();
      return;
    }
    try {
      const { channel: next } = await api.setNotificationChannelEnabled(channel.id, {
        enabled: false,
      });
      Object.assign(channel, next);
      paintChannels();
      toast('通知渠道已停用', 'success');
    } catch (err) {
      if (onSessionExpired(err)) return;
      toast(err.message || '操作失败', 'error');
      paintChannels();
    }
  };

  const removeChannel = async (channel) => {
    const ok = await confirmDialog({
      title: '删除通知渠道',
      message: `删除后该渠道的历史发送记录会保留。确定删除「${channel.name}」吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteNotificationChannel(channel.id);
      if (destroyed) return;
      toast('通知渠道已删除', 'success');
      await loadChannels();
    } catch (err) {
      if (onSessionExpired(err)) return;
      toast(err.message || '删除失败', 'error');
    }
  };

  const onClick = (event) => {
    const add = event.target.closest('[data-channel-add]');
    if (add && !add.disabled) {
      openChannelModal(null);
      return;
    }
    const retryChannels = event.target.closest('[data-channel-retry]');
    if (retryChannels) {
      loadChannels();
      return;
    }
    const openDeliveries = event.target.closest('[data-open-deliveries]');
    if (openDeliveries) {
      context.onOpenDeliveries?.();
      return;
    }
    if (event.target.closest('[data-open-book-checks]')) {
      context.onOpenBookChecks?.();
      return;
    }
    const test = event.target.closest('[data-channel-test]');
    if (test) {
      const channel = channels.find((item) => item.id === Number(test.dataset.channelTest));
      if (channel) testSavedChannel(channel, test);
      return;
    }
    const edit = event.target.closest('[data-channel-edit]');
    if (edit) {
      const channel = channels.find((item) => item.id === Number(edit.dataset.channelEdit));
      if (channel) openChannelModal(channel);
      return;
    }
    const del = event.target.closest('[data-channel-delete]');
    if (del) {
      const channel = channels.find((item) => item.id === Number(del.dataset.channelDelete));
      if (channel) removeChannel(channel);
    }
  };

  const onChange = (event) => {
    const toggle = event.target.closest('[data-channel-toggle]');
    if (!toggle) return;
    const channel = channels.find((item) => item.id === Number(toggle.dataset.channelToggle));
    if (channel) toggleChannel(channel, toggle.checked);
  };

  const onSubmit = (event) => {
    if (event.target.closest('#check-settings-form')) {
      event.preventDefault();
      saveCheckSettings();
      return;
    }
    if (event.target.closest('#notify-policy-form')) {
      event.preventDefault();
      savePolicySettings();
      return;
    }
    if (event.target.closest('#book-check-settings-form')) {
      event.preventDefault();
      saveBookCheckSettings();
    }
  };

  const onAutoChange = (event) => {
    if (event.target.closest('#check-auto')) {
      const interval = root.querySelector('#check-interval');
      if (interval) interval.disabled = !event.target.checked;
    }
    if (event.target.closest('#book-check-auto')) {
      const interval = root.querySelector('#book-check-interval');
      if (interval) interval.disabled = !event.target.checked;
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('change', onAutoChange);
  root.addEventListener('submit', onSubmit);

  renderSection();

  const load = async () => {
    await loadChannels();
  };

  const destroy = () => {
    destroyed = true;
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('change', onAutoChange);
    root.removeEventListener('submit', onSubmit);
    for (const modal of openModals) {
      try {
        modal.close();
      } catch {
        /* ignore */
      }
    }
    openModals = [];
  };

  return { load, destroy, reloadChannels: loadChannels };
}
