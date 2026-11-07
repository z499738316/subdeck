import { api } from './api.js';
import { formatTestFailureMessage } from './notification-test-feedback.js';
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
  { key: 'ntfy', label: 'ntfy', icon: 'send', desc: '官方或自建 ntfy' },
  { key: 'bark', label: 'Bark', icon: 'send', desc: 'iOS Bark 推送' },
  { key: 'gotify', label: 'Gotify', icon: 'link', desc: '自托管 Gotify' },
];

const TYPE_LABELS = Object.fromEntries(TYPES.map((item) => [item.key, item.label]));
const NEW_CHANNEL_TYPES = new Set(['ntfy', 'bark', 'gotify']);
const BARK_LEVELS = ['active', 'timeSensitive', 'passive'];
const EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  ai_budget_alert: 'AI 预算告警',
  test: '测试',
};
const FEISHU_URL_RE = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[^\s/]+$/;
const RESERVED_SIGNATURE_HEADERS = new Set(['x-subdeck-signature', 'x-subdeck-timestamp']);
const SIGNING_SECRET_MIN = 16;
const SIGNING_SECRET_MAX = 256;

function parseHttpUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

function splitTags(value) {
  return String(value || '')
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function appendTestHint(message, result, type) {
  if (!result || result.ok) return message;
  const status = Number(result.status);
  const raw = String(result.message || '');
  if (result.errorKind === 'blocked_private' || raw.includes('内网') || raw.includes('本机')) {
    return `${message} 目标地址在内网/本机，请开启「允许内网」后重试；官方 ntfy.sh / api.day.app 仍会阻断。`;
  }
  if (NEW_CHANNEL_TYPES.has(type) && (status === 401 || status === 403)) {
    return `${message} 请检查 token/密钥是否正确。`;
  }
  if (result.errorKind === 'timeout' || raw.includes('超时')) {
    return `${message} 单次测试最长等待 10 秒，请检查服务器地址与网络。`;
  }
  return message;
}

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
        <h2>通知</h2>
        <p>通知渠道与去重策略。发送记录已移至『统计与日志 → 通知记录』。</p>
      </div>
      <div class="settings-columns">
        <div class="settings-col">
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
              <small>范围 1–60 分钟。订阅阈值另受每订阅 24 小时限制，来源同步失败另受每资源 24 小时限制，AI 网关批量报错另受每聚合/模型 30 分钟限制。</small>
            </label>
            <div class="advanced-box">
              <p><strong>固定限制</strong></p>
              <p>测试通知只尝试 1 次（10 秒）；正式通知失败重试 2 次（1s/4s）；单次最多 5 次重定向。</p>
              <p>未配置通知渠道时，阈值只在看板显示标记，不报错。</p>
              <p>AI 网关批量报错：同一聚合与模型 10 分钟内失败 ≥5 次才提醒，30 分钟内最多一条。</p>
              <p>聚合名与模型名会出现在该通知的标题和正文中，请勿在名称里填写密钥或敏感信息。</p>
            </div>
            <p class="form-note" id="notify-policy-note"></p>
            <div class="panel-actions">
              <button type="button" class="btn ghost" data-open-book-checks>${icon('book', 15)}书源体检设置</button>
              <button type="submit" class="btn primary">${icon('save', 15)}保存通知设置</button>
            </div>
          </form>
        </section>
        </div>

        <div class="settings-col">
        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('scroll', 18)}</div>
            <div class="panel-heading">
              <h2>通知记录</h2>
              <p>最近的发送结果，只读；不在设置页编辑。</p>
            </div>
          </div>
          <div class="panel-body">
            <p class="field-hint">已移到「统计与日志 → 通知记录」，可按事件、渠道和结果查看。</p>
            <div class="panel-actions">
              <button type="button" class="btn ghost small" data-open-deliveries>查看通知记录 →</button>
            </div>
          </div>
        </section>
        </div>
      </div>

      <section class="panel notify-channels-wide">
        <div class="panel-head">
          <div class="panel-icon">${icon('send', 18)}</div>
          <div class="panel-heading">
            <h2>通知渠道</h2>
            <p>飞书 / PushPlus / Webhook / ntfy / Bark / Gotify，最多 10 个；密钥只显示掩码。</p>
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
        <p>添加渠道后，来源同步失败、订阅阈值、书源大面积失效、AI 网关批量报错、TVBox 体检失败和 AI 预算告警可以推送到手机。</p>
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
                  ${channel.meta?.hasSigningSecret ? '<span class="mini-badge">已启用签名</span>' : ''}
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
      const hasSigningSecret = Boolean(saved && channel?.meta?.hasSigningSecret);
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
        <div class="subkey-block signing-block">
          <div class="subkey-head">
            <span>签名（可选）</span>
            <span class="status-pill ${hasSigningSecret ? 'on' : ''}" data-signing-state>${hasSigningSecret ? '已启用签名' : '未启用签名'}</span>
          </div>
          <label class="field">
            <span>签名密钥</span>
            <div class="secret-input-row input-with-btn">
              <input id="channel-signing-secret" type="password" placeholder="${escapeHtml(hasSigningSecret ? '已保存 ****，留空保持不变' : '16–256 个字符，留空表示不签名')}" autocomplete="new-password" spellcheck="false">
              <button type="button" class="icon-btn" data-toggle-secret="channel-signing-secret" aria-label="显示或隐藏签名密钥">${icon('eye', 15)}</button>
            </div>
            ${fieldError('signingSecret')}
          </label>
          <div class="secret-actions">
            <button type="button" class="btn ghost small" data-generate-signing>${icon('key', 14)}随机生成</button>
            ${hasSigningSecret ? `<button type="button" class="link-btn" data-clear-signing>清除签名密钥</button>` : ''}
          </div>
          <small data-signing-note>16–256 个字符；加密保存，只显示掩码。留空且不点击清除时保持原值。</small>
          <details class="signing-help">
            <summary>接收方如何验签</summary>
            <pre>头：X-SubDeck-Signature: sha256=&lt;64 位小写 hex&gt;
X-SubDeck-Timestamp: &lt;10 位秒级 Unix 时间戳&gt;
签名串：&lt;X-SubDeck-Timestamp 十进制值&gt; + "." + 实际发送的原始 body 字节
算法：HMAC-SHA256，输出小写 hex（64 字符）
校验：用收到的 Timestamp 与原始 body 复算；建议 5 分钟窗口防重放
注意：不要重新序列化、排序字段或压缩空白</pre>
          </details>
        </div>
        <label class="switch-row">
          <input type="checkbox" id="channel-allow-private" ${channel?.type === 'webhook' && channel.allowPrivate ? 'checked' : ''}>
          <span>允许内网/本机（高风险）</span>
        </label>
        <p class="form-note check-risk-note">飞书与 PushPlus 行为不变；签名仅通用 Webhook 支持。白名单和关键词由接收方或平台配置，Sub-Deck 不提供。</p>
        <p class="form-note check-risk-note">开启内网后该渠道可访问本机、RFC1918 内网、link-local 等地址；请确认目标地址可信。每次重定向仍会重新校验。</p>`;
    }
    if (type === 'ntfy') {
      const saved = channel?.type === 'ntfy' && channel.configAvailable;
      const meta = saved ? channel.meta || {} : {};
      const priority =
        Number.isInteger(meta.priority) && meta.priority >= 1 && meta.priority <= 5
          ? meta.priority
          : 3;
      const tags = Array.isArray(meta.tags) ? meta.tags.join(', ') : '';
      return `
        <div class="form-grid">
          <label class="field">
            <span>服务器地址</span>
            <input id="channel-url" type="url" inputmode="url" maxlength="2048" value=""
              placeholder="${escapeHtml(saved && channel.maskedTarget ? `已保存 ${channel.maskedTarget}，留空保持不变` : 'https://ntfy.sh')}"
              spellcheck="false" autocomplete="off">
            ${fieldError('url')}
            <small>默认 https://ntfy.sh；自建服务器支持 http/https。</small>
          </label>
          <label class="field">
            <span>topic *</span>
            <input id="channel-topic" maxlength="64" value=""
              placeholder="${saved ? '已保存，留空保持不变' : '例如：subdeck-alerts'}"
              autocomplete="off" spellcheck="false">
            ${fieldError('topic')}
            <small>1–64 个字符，仅字母、数字、下划线、短横线。</small>
          </label>
        </div>
        <label class="field">
          <span>Token</span>
          <div class="input-with-btn">
            <input id="channel-token" type="password" maxlength="512"
              placeholder="${secretPlaceholder(channel, '可选，私有 topic 的访问令牌', saved)}"
              autocomplete="new-password" spellcheck="false">
            ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="token" title="清除已保存的 Token">${icon('trash', 15)}</button>` : ''}
          </div>
          ${fieldError('token')}
          <small data-secret-note="token">${saved && channel.hasSecret ? '已保存的 token 只显示掩码；留空保持不变，点击右侧按钮可清除。' : '可选；填写后会以 Authorization: Bearer 发送。'}</small>
        </label>
        <div class="form-grid">
          <label class="field">
            <span>优先级</span>
            <input id="channel-priority" type="number" min="1" max="5" step="1" value="${priority}">
            ${fieldError('priority')}
            <small>1–5，默认 3。</small>
          </label>
          <label class="field">
            <span>tags</span>
            <input id="channel-tags" maxlength="400" value="${escapeHtml(tags)}"
              placeholder="备份,体检" autocomplete="off" spellcheck="false">
            ${fieldError('tags')}
            <small>逗号分隔，最多 10 个，每个 1–32 字符。</small>
          </label>
        </div>
        <label class="switch-row">
          <input type="checkbox" id="channel-allow-private" ${saved && channel.allowPrivate ? 'checked' : ''}>
          <span>允许访问内网/本机（高风险）</span>
        </label>
        <p class="form-note check-risk-note">官方 ntfy.sh 始终阻断内网/本机地址；自建服务器可按需开启，每次重定向仍会重新校验。</p>`;
    }
    if (type === 'bark') {
      const saved = channel?.type === 'bark' && channel.configAvailable;
      const meta = saved ? channel.meta || {} : {};
      const level = BARK_LEVELS.includes(meta.level) ? meta.level : 'active';
      return `
        <div class="form-grid">
          <label class="field">
            <span>服务器地址</span>
            <input id="channel-url" type="url" inputmode="url" maxlength="2048" value=""
              placeholder="${escapeHtml(saved && channel.maskedTarget ? `已保存 ${channel.maskedTarget}，留空保持不变` : 'https://api.day.app')}"
              spellcheck="false" autocomplete="off">
            ${fieldError('url')}
            <small>默认 https://api.day.app；支持自建 Bark 服务。</small>
          </label>
          <label class="field">
            <span>device key *</span>
            <div class="input-with-btn">
              <input id="channel-key" type="password" maxlength="256"
                placeholder="${secretPlaceholder(channel, 'Bark App 中的设备 key', saved)}"
                autocomplete="new-password" spellcheck="false">
              ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="key" title="清除已保存的 device key">${icon('trash', 15)}</button>` : ''}
            </div>
            ${fieldError('key')}
            <small data-secret-note="key">${saved && channel.hasSecret ? '已保存的 device key 只显示掩码；留空保持不变，点击右侧按钮可清除。' : '在 Bark App 首页复制设备 key。'}</small>
          </label>
        </div>
        <div class="form-grid">
          <label class="field">
            <span>group</span>
            <input id="channel-group" maxlength="64" value="${escapeHtml(meta.group || '')}"
              placeholder="可选，例如 Sub-Deck" autocomplete="off">
            ${fieldError('group')}
          </label>
          <label class="field">
            <span>sound</span>
            <input id="channel-sound" maxlength="64" value="${escapeHtml(meta.sound || '')}"
              placeholder="可选，例如 alarm" autocomplete="off">
            ${fieldError('sound')}
          </label>
        </div>
        <label class="field">
          <span>level</span>
          <select id="channel-level">
            ${BARK_LEVELS.map((item) => `<option value="${item}" ${item === level ? 'selected' : ''}>${item}</option>`).join('')}
          </select>
          ${fieldError('level')}
          <small>active（默认）/ timeSensitive / passive。</small>
        </label>
        <label class="switch-row">
          <input type="checkbox" id="channel-allow-private" ${saved && channel.allowPrivate ? 'checked' : ''}>
          <span>允许访问内网/本机（高风险）</span>
        </label>
        <p class="form-note check-risk-note">官方 api.day.app 始终阻断内网/本机地址；自建服务器可按需开启，每次重定向仍会重新校验。</p>`;
    }
    if (type === 'gotify') {
      const saved = channel?.type === 'gotify' && channel.configAvailable;
      const meta = saved ? channel.meta || {} : {};
      const priority =
        Number.isInteger(meta.priority) && meta.priority >= 0 && meta.priority <= 10
          ? meta.priority
          : 5;
      return `
        <div class="form-grid">
          <label class="field">
            <span>服务器地址 *</span>
            <input id="channel-url" type="url" inputmode="url" maxlength="2048" value=""
              placeholder="${escapeHtml(saved && channel.maskedTarget ? `已保存 ${channel.maskedTarget}，留空保持不变` : 'https://gotify.example')}"
              spellcheck="false" autocomplete="off">
            ${fieldError('url')}
            <small>Gotify 服务根地址，不要带 /message。</small>
          </label>
          <label class="field">
            <span>app token *</span>
            <div class="input-with-btn">
              <input id="channel-token" type="password" maxlength="512"
                placeholder="${secretPlaceholder(channel, 'Gotify 应用 token', saved)}"
                autocomplete="new-password" spellcheck="false">
              ${saved && channel.hasSecret ? `<button type="button" class="icon-btn" data-clear-secret="token" title="清除已保存的 app token">${icon('trash', 15)}</button>` : ''}
            </div>
            ${fieldError('token')}
            <small data-secret-note="token">${saved && channel.hasSecret ? '已保存的 app token 只显示掩码；留空保持不变，点击右侧按钮可清除。' : '在 Gotify 的 Apps 中创建应用后复制 token。'}</small>
          </label>
        </div>
        <label class="field">
          <span>优先级</span>
          <input id="channel-priority" type="number" min="0" max="10" step="1" value="${priority}">
          ${fieldError('priority')}
          <small>0–10，默认 5。</small>
        </label>
        <label class="switch-row">
          <input type="checkbox" id="channel-allow-private" ${saved && channel.allowPrivate ? 'checked' : ''}>
          <span>允许访问内网/本机（高风险）</span>
        </label>
        <p class="form-note check-risk-note">自托管 Gotify 常部署在内网；仅在你信任目标时开启，每次重定向仍会重新校验。</p>`;
    }
    return '<p class="field-hint">请选择新类型后填写连接信息</p>';
  };

  const openChannelModal = (channel = null) => {
    const editing = Boolean(channel);
    let type = channel ? (channel.legacy ? '' : channel.type) : 'feishu';
    let clearUrl = false;
    let clearToken = false;
    let clearKey = false;
    let clearHeaderValue = false;
    let clearSigningSecret = false;
    let saving = false;
    let testing = false;

    const legacyWarning = channel?.legacy
      ? `<div class="legacy-warning">
          <span class="legacy-warning-icon">${icon('alert', 17)}</span>
          <div>
            <strong>该渠道为旧类型（已下线）</strong>
            <p>该渠道类型已下线，不会发送通知；可删除或编辑转换为新类型。保存前请改选飞书群机器人 / PushPlus / Webhook / ntfy / Bark / Gotify，并重新填写连接信息；转换后默认停用。</p>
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
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="ai_gateway_error_burst" ${!channel || channel.events.includes('ai_gateway_error_burst') ? 'checked' : ''}>
            <span>AI 网关批量报错</span>
          </label>
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="tvbox_check_failed" ${!channel || channel.events.includes('tvbox_check_failed') ? 'checked' : ''}>
            <span>TVBox 体检失败</span>
          </label>
          <label class="switch-row compact">
            <input type="checkbox" data-channel-event="ai_budget_alert" ${!channel || channel.events.includes('ai_budget_alert') ? 'checked' : ''}>
            <span>AI 预算告警</span>
          </label>
          <small>AI 网关批量报错：同一聚合与模型在 10 分钟内失败 ≥5 次时提醒，30 分钟内最多一条；仅统计最终失败的请求，不含客户端错误。</small>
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
      trapFocus: true,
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
      if (field === 'signingSecret') return modal.bodyEl.querySelector('#channel-signing-secret');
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
      const keyNote = modal.bodyEl.querySelector('[data-secret-note="key"]');
      if (keyNote && clearKey) keyNote.textContent = '保存后将清除已保存的 device key，请重新填写。';
      const signingState = modal.bodyEl.querySelector('[data-signing-state]');
      if (signingState) {
        const hasSaved = Boolean(editing && channel?.meta?.hasSigningSecret);
        signingState.textContent = clearSigningSecret
          ? '保存后清除'
          : hasSaved
            ? '已启用签名'
            : '未启用签名';
        signingState.classList.toggle('on', hasSaved && !clearSigningSecret);
      }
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
      clearKey = false;
      clearHeaderValue = false;
      clearSigningSecret = false;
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
        const signingSecret = modal.bodyEl
          .querySelector('#channel-signing-secret')
          ?.value.trim();
        if (signingSecret) payload.signingSecret = signingSecret;
        if (clearSigningSecret) payload.clearSigningSecret = true;
      } else if (type === 'ntfy') {
        const topic = modal.bodyEl.querySelector('#channel-topic')?.value.trim();
        if (topic) payload.topic = topic;
        const token = modal.bodyEl.querySelector('#channel-token')?.value.trim();
        if (token) payload.token = token;
        if (clearToken) payload.clearToken = true;
        const priority = modal.bodyEl.querySelector('#channel-priority')?.value.trim();
        if (priority) payload.priority = Number(priority);
        payload.tags = splitTags(modal.bodyEl.querySelector('#channel-tags')?.value);
      } else if (type === 'bark') {
        const key = modal.bodyEl.querySelector('#channel-key')?.value.trim();
        if (key) payload.key = key;
        if (clearKey) payload.clearKey = true;
        payload.group = (modal.bodyEl.querySelector('#channel-group')?.value || '').trim();
        payload.sound = (modal.bodyEl.querySelector('#channel-sound')?.value || '').trim();
        payload.level = modal.bodyEl.querySelector('#channel-level')?.value || 'active';
      } else if (type === 'gotify') {
        const token = modal.bodyEl.querySelector('#channel-token')?.value.trim();
        if (token) payload.token = token;
        if (clearToken) payload.clearToken = true;
        const priority = modal.bodyEl.querySelector('#channel-priority')?.value.trim();
        if (priority) payload.priority = Number(priority);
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
        if (
          payload.headerName &&
          RESERVED_SIGNATURE_HEADERS.has(payload.headerName.toLowerCase())
        ) {
          errors.push({
            field: 'headerName',
            message:
              '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）',
          });
        }
        if (
          payload.signingSecret &&
          (payload.signingSecret.length < SIGNING_SECRET_MIN ||
            payload.signingSecret.length > SIGNING_SECRET_MAX)
        ) {
          errors.push({
            field: 'signingSecret',
            message: `签名密钥需为 ${SIGNING_SECRET_MIN}–${SIGNING_SECRET_MAX} 个字符`,
          });
        }
      } else if (type === 'ntfy') {
        if (payload.url && !parseHttpUrl(payload.url)) {
          errors.push({
            field: 'url',
            message: '服务器地址必须是 http/https URL，且不能包含账号密码',
          });
        }
        if (!payload.topic && !sameSavedConfig) {
          errors.push({ field: 'topic', message: 'ntfy topic 不能为空' });
        } else if (payload.topic && !/^[A-Za-z0-9_-]{1,64}$/.test(payload.topic)) {
          errors.push({
            field: 'topic',
            message: 'ntfy topic 只能包含字母、数字、下划线、短横线，长度 1–64',
          });
        }
        if (
          payload.token &&
          (payload.token.length > 512 ||
            /\s/.test(payload.token) ||
            /[\u0000-\u001f\u007f]/.test(payload.token))
        ) {
          errors.push({
            field: 'token',
            message: 'ntfy Token 需为 1–512 个字符，且不能包含空白或控制字符',
          });
        }
        if (
          payload.priority !== undefined &&
          (!Number.isInteger(payload.priority) ||
            payload.priority < 1 ||
            payload.priority > 5)
        ) {
          errors.push({ field: 'priority', message: 'ntfy 优先级需为 1–5 的整数' });
        }
        if (Array.isArray(payload.tags)) {
          if (payload.tags.length > 10) {
            errors.push({ field: 'tags', message: 'tags 最多 10 个' });
          } else if (
            payload.tags.some(
              (tag) =>
                tag.length < 1 || tag.length > 32 || /[\u0000-\u001f\u007f]/.test(tag)
            )
          ) {
            errors.push({
              field: 'tags',
              message: '每个 tag 需为 1–32 个字符，且不能包含控制字符',
            });
          }
        }
      } else if (type === 'bark') {
        if (payload.url && !parseHttpUrl(payload.url)) {
          errors.push({
            field: 'url',
            message: '服务器地址必须是 http/https URL，且不能包含账号密码',
          });
        }
        if (!payload.key && !sameSavedConfig) {
          errors.push({ field: 'key', message: 'Bark device key 不能为空' });
        } else if (
          payload.key &&
          (payload.key.length > 256 ||
            /\s/.test(payload.key) ||
            /[\u0000-\u001f\u007f]/.test(payload.key))
        ) {
          errors.push({
            field: 'key',
            message: 'Bark device key 需为 1–256 个字符，且不能包含空白或控制字符',
          });
        }
        if (payload.group && payload.group.length > 64) {
          errors.push({ field: 'group', message: 'Bark group 不能超过 64 个字符' });
        }
        if (payload.sound && payload.sound.length > 64) {
          errors.push({ field: 'sound', message: 'Bark sound 不能超过 64 个字符' });
        }
        if (!BARK_LEVELS.includes(payload.level)) {
          errors.push({
            field: 'level',
            message: 'Bark level 只能是 active、timeSensitive 或 passive',
          });
        }
      } else if (type === 'gotify') {
        if (!payload.url && !sameSavedConfig) {
          errors.push({ field: 'url', message: 'Gotify 服务器地址不能为空' });
        } else if (payload.url && !parseHttpUrl(payload.url)) {
          errors.push({
            field: 'url',
            message: '服务器地址必须是 http/https URL，且不能包含账号密码',
          });
        }
        if (!payload.token && !sameSavedConfig) {
          errors.push({ field: 'token', message: 'Gotify app token 不能为空' });
        } else if (
          payload.token &&
          (payload.token.length > 512 ||
            /\s/.test(payload.token) ||
            /[\u0000-\u001f\u007f]/.test(payload.token))
        ) {
          errors.push({
            field: 'token',
            message: 'Gotify app token 需为 1–512 个字符，且不能包含空白或控制字符',
          });
        }
        if (
          payload.priority !== undefined &&
          (!Number.isInteger(payload.priority) ||
            payload.priority < 0 ||
            payload.priority > 10)
        ) {
          errors.push({ field: 'priority', message: 'Gotify 优先级需为 0–10 的整数' });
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
        else if (message.includes('优先级')) mapped.push({ field: 'priority', message });
        else if (message.includes('device key')) mapped.push({ field: 'key', message });
        else if (message.includes('app token')) mapped.push({ field: 'token', message });
        else if (message.includes('topic')) mapped.push({ field: 'topic', message });
        else if (message.includes('tags') || message.includes('tag ')) {
          mapped.push({ field: 'tags', message });
        } else if (message.includes('level')) mapped.push({ field: 'level', message });
        else if (message.includes('group')) mapped.push({ field: 'group', message });
        else if (message.includes('sound')) mapped.push({ field: 'sound', message });
        else if (message.includes('Token') || message.includes('token')) mapped.push({ field: 'token', message });
        else if (message.includes('签名')) mapped.push({ field: 'signingSecret', message });
        else if (message.includes('鉴权头')) mapped.push({ field: 'headerName', message });
        else if (message.includes('Bark')) mapped.push({ field: 'key', message });
        else if (message.includes('Gotify')) mapped.push({ field: 'token', message });
        else if (message.includes('Webhook') || message.includes('地址') || message.includes('URL') || message.includes('服务器')) mapped.push({ field: 'url', message });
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
      const hasSigningSecret =
        type === 'webhook' &&
        (Boolean(payload.signingSecret) ||
          Boolean(
            editing &&
              channel?.type === 'webhook' &&
              channel?.meta?.hasSigningSecret &&
              !clearSigningSecret
          ));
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
          testStatus.textContent = appendTestHint(
            formatTestFailureMessage(result, {
              type,
              hasSigningSecret,
            }),
            result,
            type
          );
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
      const generateSigning = event.target.closest('[data-generate-signing]');
      if (generateSigning) {
        const input = modal.bodyEl.querySelector('#channel-signing-secret');
        if (!input) return;
        const bytes = new Uint8Array(24);
        crypto.getRandomValues(bytes);
        const secret = btoa(String.fromCharCode(...bytes))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
        input.value = secret;
        input.type = 'text';
        clearSigningSecret = false;
        paintSecretState();
        const state = modal.bodyEl.querySelector('[data-signing-state]');
        if (state) state.textContent = '待保存';
        const note = modal.bodyEl.querySelector('[data-signing-note]');
        if (note) note.textContent = '已生成 32 位随机密钥；保存后加密存储，只显示掩码。';
        return;
      }
      const toggleSecret = event.target.closest('[data-toggle-secret]');
      if (toggleSecret) {
        const input = modal.bodyEl.querySelector(`#${toggleSecret.dataset.toggleSecret}`);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggleSecret.setAttribute('aria-label', show ? '隐藏签名密钥' : '显示签名密钥');
        toggleSecret.innerHTML = icon(show ? 'eyeOff' : 'eye', 15);
        return;
      }
      const clearSigning = event.target.closest('[data-clear-signing]');
      if (clearSigning) {
        const ok = await confirmDialog({
          title: '清除签名密钥',
          message: '清除并保存后，该渠道的后续请求不再带签名头，接收方将无法验签。',
          confirmText: '清除',
          danger: true,
        });
        if (!ok) return;
        clearSigningSecret = true;
        const input = modal.bodyEl.querySelector('#channel-signing-secret');
        if (input) {
          input.value = '';
          input.placeholder = '保存后清除';
        }
        paintSecretState();
        const note = modal.bodyEl.querySelector('[data-signing-note]');
        if (note) note.textContent = '保存后将清除签名密钥；重新输入可取消清除。';
        return;
      }
      const button = event.target.closest('[data-clear-secret]');
      if (!button) return;
      const target = button.dataset.clearSecret;
      const labels = {
        url: ['清除已保存的 Webhook 地址', '清除后该渠道将无法发送，直到重新填写地址。'],
        token: ['清除已保存的 Token', '清除后该渠道将无法发送，直到重新填写。'],
        key: ['清除已保存的 device key', '清除后该渠道将无法发送，直到重新填写。'],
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
      else if (target === 'key') clearKey = true;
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
    fieldsEl.addEventListener('input', (event) => {
      if (event.target?.id !== 'channel-signing-secret') return;
      const hasValue = Boolean(event.target.value.trim());
      if (hasValue) clearSigningSecret = false;
      const state = modal.bodyEl.querySelector('[data-signing-state]');
      const hasSaved = Boolean(editing && channel?.meta?.hasSigningSecret);
      if (state) {
        state.textContent = hasValue
          ? '待保存'
          : clearSigningSecret
            ? '保存后清除'
            : hasSaved
              ? '已启用签名'
              : '未启用签名';
        state.classList.toggle('on', hasValue || (hasSaved && !clearSigningSecret));
      }
      const note = modal.bodyEl.querySelector('[data-signing-note]');
      if (note && hasValue) {
        note.textContent = '保存后加密存储，只显示掩码。';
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
        setChannelStatus(
          channel.id,
          appendTestHint(
            formatTestFailureMessage(result, {
              type: channel.type,
              hasSigningSecret: Boolean(channel.meta?.hasSigningSecret),
            }),
            result,
            channel.type
          ),
          'error-text'
        );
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
    const openBookChecks = event.target.closest('[data-open-book-checks]');
    if (openBookChecks) {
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
    if (event.target.closest('#notify-policy-form')) {
      event.preventDefault();
      savePolicySettings();
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);

  renderSection();

  const load = async () => {
    await loadChannels();
  };

  const destroy = () => {
    destroyed = true;
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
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
