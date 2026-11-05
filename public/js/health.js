import { api } from './api.js';
import {
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';

/*
 * D2 订阅体检看板（1.22.0）
 * 由 app.js 在「代理订阅 → 体检看板」中挂载；本模块自己管理请求、
 * 倒计时与轮询，并在卸载时清理全部定时器。
 */

let active = null;

export function unmountChecksBoard() {
  if (!active) return;
  active.destroy();
  active = null;
}

export function applyChecksSearch(keyword) {
  active?.setSearch(keyword || '');
}

export async function mountChecksBoard(grid, context = {}) {
  unmountChecksBoard();
  const controller = createController(grid, context);
  active = controller;
  await controller.load();
  return controller;
}

function createController(grid, context) {
  let data = null;
  let loading = true;
  let error = '';
  let search = String(context.search || '');
  let destroyed = false;
  let countdownTimer = null;
  let pollTimer = null;
  let detailModal = null;
  let detailName = '';

  const fail = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const fmtDuration = (seconds) => {
    const value = Math.max(0, Math.ceil(Number(seconds) || 0));
    const mins = Math.floor(value / 60);
    const secs = value % 60;
    if (mins <= 0) return `${secs} 秒`;
    return `${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
  };

  const formatTraffic = (bytes) => {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let amount = value;
    let index = 0;
    while (amount >= 1024 && index < units.length - 1) {
      amount /= 1024;
      index += 1;
    }
    const digits = index === 0 ? 0 : 1;
    return `${amount.toFixed(digits)} ${units[index]}`;
  };

  const formatDate = (value) => {
    const date = new Date(Number(value));
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  const countdownText = (iso, fallback) => {
    const until = Date.parse(iso);
    if (!Number.isFinite(until)) return fallback;
    const remain = until - Date.now();
    if (remain <= 0) return fallback;
    return `${fmtDuration(remain / 1000)}后可体检`;
  };

  const filteredItems = () => {
    const items = Array.isArray(data?.items) ? data.items : [];
    const keyword = search.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter((item) =>
      [item.name, item.displayName, item.remark, item.host]
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    );
  };

  const statusPill = (item) => {
    if (item.running || item.checkState === 'running') {
      return `<span class="status-pill pending check-spin">${icon('refresh', 13)}体检中</span>`;
    }
    if (item.checkState === 'config_changed') {
      return `<span class="mini-badge warn-badge">配置已变更</span>`;
    }
    if (item.checkState === 'local' || item.status === 'local') {
      return `<span class="mini-badge">本地</span>`;
    }
    if (item.checkState === 'never') return `<span class="status-pill">尚未体检</span>`;
    if (item.status === 'ok') {
      return `<span class="status-pill on">${icon('check', 13)}正常</span>`;
    }
    if (item.status === 'failed') {
      return `<span class="status-pill bad">${icon('alert', 13)}失败</span>`;
    }
    return `<span class="status-pill">未知</span>`;
  };

  const attentionHtml = (item) => {
    const reasons = item.attention?.reasons || [];
    if (!reasons.length) return '';
    return reasons
      .map((reason) => `<span class="mini-badge warn-badge">${escapeHtml(reason)}</span>`)
      .join('');
  };

  const runButtonHtml = (item) => {
    if (item.status === 'local') return '';
    const limited = item.rateLimit?.limited;
    const disabled =
      loading || !data?.engineReady || item.running || limited || Boolean(data?.activeRun && !data.activeRun.finished);
    const label = item.running
      ? '体检中…'
      : limited
        ? countdownText(item.rateLimit.nextAllowedAt, '稍后可体检')
        : '体检';
    const title = !data?.engineReady
      ? '订阅引擎未就绪，无法发起体检'
      : limited
        ? `限频中，${countdownText(item.rateLimit.nextAllowedAt, '稍后可体检')}`
        : item.enabled === false
          ? '该订阅已停用，仍可手动体检'
          : '立即体检';
    const countdownAttrs = limited
      ? ` data-countdown-until="${escapeHtml(item.rateLimit.nextAllowedAt)}" data-countdown-kind="run"`
      : '';
    return `<button type="button" class="btn ghost small check-run-btn" data-check-run="${escapeHtml(item.name)}"${countdownAttrs}
      ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}">${icon('refresh', 14)}${escapeHtml(label)}</button>`;
  };

  const staleSuffix = (item, sourceAt) => {
    if (!item.traffic?.stale && !item.expire?.stale) return '';
    if (!sourceAt) return '';
    return `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(sourceAt))}）</small>`;
  };

  const trafficHtml = (item) => {
    if (item.noFlow) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">已关闭流量查询</strong></div>`;
    }
    const traffic = item.traffic || {};
    if (!traffic.present && traffic.used === null && traffic.total === null) {
      return `<div class="check-stat"><span>流量</span><strong class="check-muted">上游未提供</strong>${staleSuffix(item, traffic.sourceAt)}</div>`;
    }
    const percent = traffic.percent;
    const percentText = percent === null || percent === undefined ? '—' : `${percent.toFixed(1)}%`;
    const usedText = formatTraffic(traffic.used);
    const totalText =
      traffic.total === null || traffic.total === undefined ? '—' : formatTraffic(traffic.total);
    if (percent === null || percent === undefined) {
      return `<div class="check-stat"><span>流量</span><strong>已用 ${usedText} / ${totalText}</strong><small class="check-muted">总量未知，无法计算百分比</small>${staleSuffix(item, traffic.sourceAt)}</div>`;
    }
    const threshold = Number(data?.settings?.flowThreshold) || 80;
    const tone = percent >= 100 ? 'danger' : percent >= threshold ? 'warn' : 'ok';
    return `
      <div class="check-stat">
        <span>流量 <b class="check-percent">${percentText}</b></span>
        <div class="logs-meter check-flow-meter ${tone}"><i style="width:${Math.min(100, Math.max(0, percent))}%"></i></div>
        <small>${usedText} / ${totalText}</small>
        ${staleSuffix(item, traffic.sourceAt)}
      </div>`;
  };

  const expireHtml = (item) => {
    if (item.noFlow) {
      return `<div class="check-stat"><span>到期</span><strong class="check-muted">已关闭流量查询</strong></div>`;
    }
    const expire = item.expire || {};
    let text = '上游未提供';
    if (expire.known && expire.noExpiry) text = '无到期时间';
    else if (expire.expired) text = '已到期';
    else if (expire.known && expire.daysLeft === 0) text = '今天到期';
    else if (expire.known) text = `${formatDate(expire.value)} · 剩 ${expire.daysLeft} 天`;
    return `<div class="check-stat"><span>到期</span><strong class="${expire.expired ? 'error-text' : ''}">${escapeHtml(text)}</strong>${staleSuffix(item, expire.sourceAt)}</div>`;
  };

  const ttfbHtml = (item) => {
    const ttfb = item.ttfb || {};
    const recent = ttfb.recent === null || ttfb.recent === undefined ? '—' : `${ttfb.recent} ms`;
    const median = ttfb.median === null || ttfb.median === undefined ? '—' : `${ttfb.median} ms`;
    return `<div class="check-stat"><span>TTFB</span><strong>最近 ${recent}</strong><small>中位 ${median} · 样本 ${Number(ttfb.sampleCount) || 0}/10</small></div>`;
  };

  const cardHtml = (item) => {
    const displayName = item.displayName || item.name;
    const sourceLabel = item.source === 'local' ? '本地内容，无上游' : item.multiAddress ? '多地址，仅检测首个地址' : '远程订阅';
    const enabledLabel = item.enabled === false ? '已停用' : '已启用';
    return `
      <article class="resource-card check-card ${item.checkState === 'config_changed' ? 'is-stale' : ''}"
        data-check-name="${escapeHtml(item.name)}" tabindex="0" role="button" aria-label="查看 ${escapeHtml(displayName)} 体检详情">
        <div class="card-top">
          <div class="card-badges">${statusPill(item)}${attentionHtml(item)}</div>
          <div class="check-card-actions">
            <button type="button" class="btn ghost small" data-check-detail="${escapeHtml(item.name)}">详情</button>
            ${runButtonHtml(item)}
          </div>
        </div>
        <h3 class="card-title" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</h3>
        <div class="card-meta check-source-line">
          <span>${escapeHtml(item.host || '—')}</span>
          <span class="mini-badge">${escapeHtml(sourceLabel)}</span>
          <span class="mini-badge ${item.enabled === false ? 'warn-badge' : ''}">${enabledLabel}</span>
        </div>
        ${
          item.status === 'failed' && item.latest
            ? `<p class="check-error-line">${escapeHtml(item.host || '')} · ${escapeHtml(item.latest.errorLabel || '请求失败')}</p>`
            : ''
        }
        <div class="check-stats">
          ${ttfbHtml(item)}
          ${trafficHtml(item)}
          ${expireHtml(item)}
        </div>
        <div class="card-foot">
          <span class="check-time" title="${escapeHtml(formatDateTime(item.latest?.checkedAt || ''))}">
            ${item.latest?.checkedAt ? `上次检查 ${escapeHtml(timeAgo(item.latest.checkedAt))}` : '尚未体检'}
          </span>
          <span class="check-http">${item.latest?.httpStatus ? `HTTP ${item.latest.httpStatus}` : ''}</span>
        </div>
      </article>`;
  };

  const summaryHtml = () => {
    const summary = data?.summary || {};
    const chip = (label, value, tone = '') =>
      `<span class="check-chip ${tone}"><strong>${Number(value) || 0}</strong><small>${label}</small></span>`;
    return `
      <section class="panel check-overview">
        <div class="panel-head">
          <div class="panel-icon">${icon('shield', 18)}</div>
          <div class="panel-heading">
            <h2>订阅体检</h2>
            <p>检查订阅能否拉取、流量与到期；不检测节点可用性。</p>
          </div>
          <span class="status-pill ${data?.auto?.enabled ? 'on' : ''}">
            ${data?.auto?.enabled ? `自动体检 · 每 ${data.auto.intervalHours} 小时` : '自动体检已关闭'}
          </span>
        </div>
        <div class="check-overview-body">
          <div class="check-summary">
            ${chip('正常', summary.ok, 'ok')}
            ${chip('失败', summary.failed, summary.failed ? 'bad' : '')}
            ${chip('未知', summary.unknown)}
            ${chip('本地', summary.local)}
            ${chip('需关注', summary.attention, summary.attention ? 'warn' : '')}
          </div>
          <div class="check-overview-meta">
            <span>${data?.lastCheckedAt ? `上次体检 ${escapeHtml(timeAgo(data.lastCheckedAt))}` : '尚未体检'}</span>
            ${data?.lastCheckedAt ? `<span class="check-muted" title="${escapeHtml(formatDateTime(data.lastCheckedAt))}">${escapeHtml(formatDateTime(data.lastCheckedAt))}</span>` : ''}
          </div>
          <div class="check-overview-actions">
            <button type="button" class="btn primary" data-run-all>${icon('refresh', 15)}<span data-run-all-label>全部体检</span></button>
            <button type="button" class="btn ghost" data-check-settings>${icon('settings', 15)}体检设置</button>
          </div>
        </div>
        <div class="check-run-progress" id="check-run-progress" role="status" aria-live="polite"></div>
        <p class="check-disclaimer">正常只代表订阅地址可拉取，不代表节点可用。</p>
      </section>`;
  };

  const noticesHtml = () => {
    const items = Array.isArray(data?.items) ? data.items : [];
    const notices = [];
    if (data && !data.engineReady) {
      notices.push(`
        <div class="grid-note error" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>订阅引擎未就绪，无法发起体检</strong><small>历史结果仍可查看；引擎恢复后自动继续。</small></span>
          <button type="button" class="btn small ghost" data-check-retry>重试</button>
        </div>`);
    }
    const changed = items.filter((item) => item.configChanged).length;
    if (changed) {
      notices.push(`
        <div class="grid-note" role="status">
          <span class="grid-note-icon">${icon('info', 17)}</span>
          <span class="grid-note-text"><strong>有 ${changed} 条配置已变更，需重新体检</strong><small>旧结果仅供参考，不参与阈值判断。</small></span>
        </div>`);
    }
    const checked = items.filter((item) => item.latest).length;
    const failed = items.filter((item) => item.status === 'failed').length;
    const remote = items.filter((item) => item.status !== 'local').length;
    if (checked && failed && failed === remote) {
      notices.push(`
        <div class="grid-note error" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>本轮体检全部失败（${failed} 条）</strong><small>已保留上次成功结果，请检查网络或订阅地址是否变更。</small></span>
        </div>`);
    } else if (failed) {
      notices.push(`
        <div class="grid-note" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>${failed} 条失败，其他正常</strong><small>失败项保留上次成功值，可单条重试。</small></span>
        </div>`);
    }
    if (items.length && !checked && items.some((item) => item.status !== 'local')) {
      notices.push(`
        <div class="grid-note" role="status">
          <span class="grid-note-icon">${icon('info', 17)}</span>
          <span class="grid-note-text"><strong>还没有体检记录，点「全部体检」开始</strong><small>也可以先打开某条订阅的详情单条体检。</small></span>
        </div>`);
    }
    return notices.join('');
  };

  const emptyHtml = () => {
    if (!data?.engineReady) {
      return `<div class="empty">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>订阅引擎未就绪</h2>
        <p>暂时无法读取订阅列表与体检结果，请稍后重试。</p>
        <div class="empty-actions"><button type="button" class="btn primary" data-check-retry>${icon('refresh', 16)}重试</button></div>
      </div>`;
    }
    const items = data?.items || [];
    if (!items.length) {
      return `<div class="empty">
        <div class="empty-icon">${icon('globe', 26)}</div>
        <h2>还没有代理订阅</h2>
        <p>创建代理订阅后即可体检其可达性、流量与到期时间。</p>
        <div class="empty-actions"><button type="button" class="btn primary" data-check-list>${icon('plus', 16)}去创建代理订阅</button></div>
      </div>`;
    }
    return `<div class="empty">
      <div class="empty-icon">${icon('search', 26)}</div>
      <h2>没有匹配的订阅</h2>
      <p>换个关键词试试。</p>
      <div class="empty-actions"><button type="button" class="btn ghost" data-check-clear-search>清除搜索</button></div>
    </div>`;
  };

  const boardHtml = () => {
    if (loading && !data) {
      return `<div class="check-board">
        <section class="panel check-overview"><div class="check-skeleton"></div></section>
        <div class="empty"><div class="empty-icon">${icon('refresh', 26)}</div><h2>正在读取体检结果…</h2><p>首次进入会读取全部订阅与历史记录。</p></div>
      </div>`;
    }
    if (error && !data) {
      return `<div class="check-board">
        <div class="empty">
          <div class="empty-icon">${icon('alert', 26)}</div>
          <h2>无法读取体检结果</h2>
          <p>${escapeHtml(error)}</p>
          <div class="empty-actions"><button type="button" class="btn primary" data-check-retry>${icon('refresh', 16)}重试</button></div>
        </div>
      </div>`;
    }
    const items = filteredItems();
    return `<div class="check-board">
      ${summaryHtml()}
      ${error ? `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>刷新失败</strong><small>${escapeHtml(error)}</small></span><button type="button" class="btn small ghost" data-check-retry>重试</button></div>` : ''}
      ${noticesHtml()}
      <div class="check-grid" id="check-items">
        ${items.length ? items.map(cardHtml).join('') : emptyHtml()}
      </div>
    </div>`;
  };

  const runProgressHtml = () => {
    const run = data?.activeRun;
    if (!run) return '';
    const elapsed = Math.max(0, Math.round((Date.now() - Date.parse(run.startedAt)) / 1000));
    if (!run.finished) {
      return `正在体检 ${run.done}/${run.total}，已用 ${elapsed} 秒，最多 90 秒${run.skippedRecent ? `；已跳过 ${run.skippedRecent} 条（5 分钟内已体检）` : ''}`;
    }
    const parts = [];
    if (run.total) {
      parts.push(`本轮完成：正常 ${run.ok} / 失败 ${run.failed} / 未完成 ${run.incomplete}`);
    } else {
      parts.push('本轮没有需要体检的订阅');
    }
    if (run.skippedRecent) parts.push(`跳过 ${run.skippedRecent} 条（5 分钟内已体检）`);
    return parts.join('；');
  };

  const paintRunProgress = () => {
    const el = grid.querySelector('#check-run-progress');
    if (el) el.textContent = runProgressHtml();
    const label = grid.querySelector('[data-run-all-label]');
    const button = grid.querySelector('[data-run-all]');
    const run = data?.activeRun;
    const running = Boolean(run && !run.finished);
    if (label) {
      if (running) label.textContent = `体检中 ${run.done}/${run.total}`;
      else if (data?.runAllLimit?.limited) {
        label.textContent = countdownText(data.runAllLimit.nextAllowedAt, '全部体检');
      } else label.textContent = '全部体检';
    }
    if (button) {
      button.disabled =
        loading ||
        !data?.engineReady ||
        running ||
        Boolean(data?.runAllLimit?.limited);
      button.title = !data?.engineReady
        ? '订阅引擎未就绪，无法发起体检'
        : data?.runAllLimit?.limited
          ? `全部体检限频中，${countdownText(data.runAllLimit.nextAllowedAt, '稍后')}`
          : '';
    }
  };

  const render = () => {
    if (destroyed || !grid.isConnected) return;
    grid.innerHTML = boardHtml();
    paintRunProgress();
  };

  const refreshItems = () => {
    const box = grid.querySelector('#check-items');
    if (!box) return render();
    const items = filteredItems();
    box.innerHTML = items.length ? items.map(cardHtml).join('') : emptyHtml();
  };

  const load = async ({ silent = false } = {}) => {
    if (!silent) {
      loading = true;
      if (!data) render();
    }
    try {
      const next = await api.subscriptionChecks();
      if (destroyed) return;
      data = next;
      error = '';
      loading = false;
      render();
      if (data.activeRun && !data.activeRun.finished) schedulePoll();
      else clearTimeout(pollTimer);
    } catch (err) {
      if (fail(err)) return;
      if (destroyed) return;
      error = err.message || '无法读取体检结果';
      loading = false;
      render();
    }
  };

  const patchRun = (run) => {
    if (!data) return;
    data.activeRun = run;
    paintRunProgress();
    for (const item of run.items || []) {
      const card = grid.querySelector(`[data-check-name="${cssEscape(item.name)}"] .card-badges`);
      if (!card) continue;
      const labels = {
        pending: ['status-pill pending', '排队中'],
        running: ['status-pill pending check-spin', '体检中'],
        ok: ['status-pill on', '正常'],
        failed: ['status-pill bad', '失败'],
        incomplete: ['status-pill pending', '未完成'],
        skipped: ['status-pill', '已跳过'],
      };
      const [cls, text] = labels[item.status] || ['status-pill', '未知'];
      card.innerHTML = `<span class="${cls}">${text}</span>`;
    }
    if (run.finished) {
      toast(
        `体检完成：正常 ${run.ok}，失败 ${run.failed}${run.incomplete ? `，未完成 ${run.incomplete}` : ''}`,
        run.failed ? 'warn' : 'success',
        4200
      );
      load({ silent: true });
    }
  };

  const schedulePoll = () => {
    clearTimeout(pollTimer);
    const run = data?.activeRun;
    if (!run || run.finished) return;
    pollTimer = setTimeout(async () => {
      if (destroyed) return;
      try {
        const { run: next } = await api.subscriptionCheckRun(run.runId);
        if (destroyed) return;
        patchRun(next);
        if (!next.finished) schedulePoll();
      } catch (err) {
        if (fail(err)) return;
        schedulePoll();
      }
    }, 1500);
  };

  const setRunAllLimitFromError = (err) => {
    const retryAfter = Number(err?.data?.error?.retryAfterSeconds);
    const nextAllowedAt = err?.data?.error?.nextAllowedAt;
    if (data && retryAfter > 0) {
      data.runAllLimit = {
        limited: true,
        retryAfterSeconds: retryAfter,
        nextAllowedAt: nextAllowedAt || new Date(Date.now() + retryAfter * 1000).toISOString(),
      };
    }
    render();
  };

  const startRunAll = async () => {
    const button = grid.querySelector('[data-run-all]');
    if (button?.disabled) return;
    try {
      const { run } = await api.runAllSubscriptionChecks();
      if (destroyed) return;
      data.activeRun = run;
      toast('已开始体检全部启用中的远程订阅', 'info');
      render();
      if (!run.finished) schedulePoll();
      else load({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 429) {
        setRunAllLimitFromError(err);
        toast(err.message, 'warn');
        return;
      }
      toast(err.message || '无法发起全部体检', 'error');
    }
  };

  const runOne = async (name, button) => {
    if (!name || button?.disabled) return;
    const original = button ? button.innerHTML : '';
    if (button) {
      button.disabled = true;
      button.innerHTML = `${icon('refresh', 14)}体检中…`;
    }
    try {
      const result = await api.runSubscriptionCheck(name);
      if (destroyed) return;
      toast(
        result.ok
          ? `${result.check?.host || name} 可拉取 · ${result.check?.ttfbMs ?? '—'} ms`
          : `体检失败：${result.check?.errorLabel || '请求失败'}`,
        result.ok ? 'success' : 'error',
        4200
      );
      await load({ silent: true });
      if (detailName === name && detailModal) await loadDetail(name);
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 429) {
        const retryAfter = Number(err.data?.error?.retryAfterSeconds) || 0;
        toast(`该订阅限频中，${fmtDuration(retryAfter)}后可再试`, 'warn');
        await load({ silent: true });
        return;
      }
      toast(err.message || '体检失败', 'error');
      if (button?.isConnected) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  };

  const detailHtml = (detail) => {
    const item = detail.item || {};
    const history = detail.history || [];
    const ttfb = item.ttfb || {};
    const traffic = item.traffic || {};
    const expire = item.expire || {};
    const attention = item.attention || {};
    const statusClass =
      item.status === 'ok'
        ? 'on'
        : item.status === 'failed'
          ? 'bad'
          : item.status === 'local'
            ? ''
            : 'pending';
    const statusText =
      item.status === 'ok'
        ? '正常'
        : item.status === 'failed'
          ? '失败'
          : item.status === 'local'
            ? '本地'
            : item.checkState === 'config_changed'
              ? '配置已变更'
              : item.checkState === 'never'
                ? '尚未体检'
                : '未知';
    const trafficText = item.noFlow
      ? '已关闭流量查询'
      : traffic.percent === null || traffic.percent === undefined
        ? traffic.used === null
          ? '上游未提供'
          : `已用 ${formatTraffic(traffic.used)} / ${formatTraffic(traffic.total)}`
        : `${traffic.percent.toFixed(1)}% · ${formatTraffic(traffic.used)} / ${formatTraffic(traffic.total)}`;
    let expireText = '上游未提供';
    if (item.noFlow) expireText = '已关闭流量查询';
    else if (expire.known && expire.noExpiry) expireText = '无到期时间';
    else if (expire.expired) expireText = '已到期';
    else if (expire.known && expire.daysLeft === 0) expireText = '今天到期';
    else if (expire.known) expireText = `${formatDate(expire.value)}（剩 ${expire.daysLeft} 天）`;

    return `
      <div class="check-detail">
        <div class="check-detail-head">
          <span class="status-pill ${statusClass}">${escapeHtml(statusText)}</span>
          ${item.latest?.httpStatus ? `<span class="mini-badge">HTTP ${item.latest.httpStatus}</span>` : ''}
          ${item.latest?.checkedAt ? `<span class="check-muted" title="${escapeHtml(formatDateTime(item.latest.checkedAt))}">${escapeHtml(timeAgo(item.latest.checkedAt))}</span>` : ''}
          ${(attention.reasons || []).map((reason) => `<span class="mini-badge warn-badge">${escapeHtml(reason)}</span>`).join('')}
        </div>
        ${!detail.engineReady ? `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>订阅引擎未就绪</strong><small>历史结果照常展示，暂不能发起体检。</small></span></div>` : ''}
        ${item.enabled === false ? `<div class="grid-note"><span class="grid-note-icon">${icon('info', 16)}</span><span class="grid-note-text"><strong>该订阅已停用；手动体检仍可用。</strong></span></div>` : ''}
        ${item.configChanged ? `<div class="grid-note"><span class="grid-note-icon">${icon('info', 16)}</span><span class="grid-note-text"><strong>配置已变更，需重新体检</strong><small>旧结果仅作参考，不参与阈值判断。</small></span></div>` : ''}
        ${detail.item.htmlWarning ? `<div class="grid-note"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>上游返回网页，可能已失效</strong><small>可用性仍按 HTTP 2xx 记录。</small></span></div>` : ''}
        <p class="check-detail-host">${escapeHtml(item.host || '—')} · ${item.source === 'local' ? '本地内容，无上游' : '远程订阅'} · ${item.enabled === false ? '已停用' : '已启用'}${item.multiAddress ? ' · 多地址，仅检测首个地址' : ''}</p>
        <p class="check-disclaimer">${escapeHtml(detail.hint || '正常只代表订阅地址可拉取，不代表节点可用。')}</p>
        ${
          item.status === 'failed'
            ? `<p class="check-error-line">${escapeHtml(item.host || '')} · ${escapeHtml(item.latest?.errorLabel || '请求失败')}</p>`
            : ''
        }

        <div class="check-detail-tiles">
          <div><span>最近 TTFB</span><strong>${ttfb.recent === null || ttfb.recent === undefined ? '—' : `${ttfb.recent} ms`}</strong></div>
          <div><span>中位数</span><strong>${ttfb.median === null || ttfb.median === undefined ? '—' : `${ttfb.median} ms`}</strong></div>
          <div><span>样本</span><strong>${Number(ttfb.sampleCount) || 0}/10</strong></div>
        </div>

        <div class="check-detail-block">
          <div class="check-detail-row"><span>流量</span><strong>${escapeHtml(trafficText)}</strong></div>
          ${
            traffic.percent !== null && traffic.percent !== undefined && !item.noFlow
              ? `<div class="logs-meter check-flow-meter ${traffic.percent >= 100 ? 'danger' : traffic.percent >= (detail.settings?.flowThreshold || 80) ? 'warn' : 'ok'}"><i style="width:${Math.min(100, Math.max(0, traffic.percent))}%"></i></div>`
              : ''
          }
          ${traffic.stale ? `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(traffic.sourceAt))}）</small>` : ''}
        </div>
        <div class="check-detail-block">
          <div class="check-detail-row"><span>到期</span><strong class="${expire.expired ? 'error-text' : ''}">${escapeHtml(expireText)}</strong></div>
          ${expire.stale ? `<small class="check-stale">上次成功值（${escapeHtml(timeAgo(expire.sourceAt))}）</small>` : ''}
        </div>
        ${
          (attention.reasons || []).length
            ? `<div class="check-detail-block"><div class="check-detail-row"><span>阈值</span><strong>${escapeHtml(attention.reasons.join('；'))}</strong></div><small class="check-muted">流量阈值 ${detail.settings?.flowThreshold || 80}%；到期阈值 ${detail.settings?.expireDays || 7} 天。条件消失后自动移除。</small></div>`
            : ''
        }

        <h3 class="check-detail-subtitle">最近 10 次体检</h3>
        ${chartHtml(history, ttfb.median)}
        <p class="check-chart-caption">最近 10 次（左旧右新）；柱高 = TTFB，× = 失败；中位数取最近 10 次成功体检，${Number(ttfb.sampleCount) || 0}/10。</p>
        <div class="check-history">
          ${
            history.length
              ? history
                  .map((row) => {
                    const label =
                      row.status === 'ok' ? '正常' : row.status === 'failed' ? '失败' : '未知';
                    const detailText =
                      row.status === 'ok'
                        ? `${row.ttfbMs} ms · HTTP ${row.httpStatus}`
                        : row.status === 'failed'
                          ? `${escapeHtml(row.errorLabel || '请求失败')}`
                          : '未完成';
                    return `<div class="check-history-row">
                      <span class="check-muted" title="${escapeHtml(formatDateTime(row.checkedAt))}">${escapeHtml(formatDateTime(row.checkedAt))}</span>
                      <span class="status-pill ${row.status === 'ok' ? 'on' : row.status === 'failed' ? 'bad' : ''}">${label}</span>
                      <span>${detailText}</span>
                      <span class="check-muted">${row.trigger === 'auto' ? '自动' : row.trigger === 'all' ? '全部' : '手动'}</span>
                      ${row.configChanged ? '<span class="mini-badge warn-badge">配置已变更</span>' : ''}
                    </div>`;
                  })
                  .join('')
              : '<p class="check-muted">还没有体检记录。</p>'
          }
        </div>
        <p class="check-detail-note">说明：只读取响应头，不下载订阅内容。失败只显示 host 与错误类别。</p>
      </div>`;
  };

  const chartHtml = (history, medianValue) => {
    const rows = (history || []).slice(0, 10).reverse();
    const values = rows
      .filter((row) => row.status === 'ok' && Number(row.ttfbMs) > 0)
      .map((row) => Number(row.ttfbMs));
    const max = Math.max(1, ...values);
    const bars = rows.map((row) => {
      if (row.status === 'ok') {
        const height = Math.max(4, Math.round((Number(row.ttfbMs) / max) * 36));
        return `<span class="check-bar ok" style="height:${height}px" title="${escapeHtml(formatDateTime(row.checkedAt))} · ${row.ttfbMs} ms"></span>`;
      }
      if (row.status === 'failed') {
        return `<span class="check-bar fail" title="${escapeHtml(formatDateTime(row.checkedAt))} · ${escapeHtml(row.errorLabel || '失败')}">×</span>`;
      }
      return `<span class="check-bar unknown" title="${escapeHtml(formatDateTime(row.checkedAt))} · 未完成"></span>`;
    });
    const placeholders = Array.from({ length: Math.max(0, 10 - bars.length) }, () => '<span class="check-bar placeholder"></span>');
    const medianLine =
      medianValue !== null && medianValue !== undefined && values.length
        ? `<span class="check-median-line" style="bottom:${Math.min(100, Math.round((medianValue / max) * 100))}%"><em>中位</em></span>`
        : '';
    return `<div class="check-chart" aria-hidden="true"><div class="check-bars">${placeholders.join('')}${bars.join('')}${medianLine}</div></div>`;
  };

  const loadDetail = async (name) => {
    detailName = name;
    try {
      const detail = await api.subscriptionCheck(name);
      if (destroyed) return;
      if (detailName !== name || !detailModal) return;
      detailModal.bodyEl.innerHTML = detailHtml(detail);
      const runBtn = detailModal.footerEl?.querySelector('[data-detail-run]');
      if (runBtn) {
        const item = detail.item || {};
        runBtn.disabled =
          !detail.engineReady ||
          item.status === 'local' ||
          Boolean(item.rateLimit?.limited) ||
          Boolean(item.running);
        runBtn.title = !detail.engineReady
          ? '订阅引擎未就绪，无法发起体检'
          : item.rateLimit?.limited
            ? `限频中，${countdownText(item.rateLimit.nextAllowedAt, '稍后')}`
            : '';
        runBtn.dataset.detailRun = name;
      }
      return detail;
    } catch (err) {
      if (fail(err)) return null;
      if (err.status === 404) {
        detailModal?.close();
        detailModal = null;
        detailName = '';
        toast('订阅已不存在，列表已刷新', 'warn');
        load({ silent: true });
        return null;
      }
      if (detailModal) {
        detailModal.bodyEl.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>无法读取体检详情</strong><small>${escapeHtml(err.message || '请求失败')}</small></span></div>`;
      }
      return null;
    }
  };

  const openDetail = async (name) => {
    if (!name) return;
    detailName = name;
    try {
      const modal = mountModal({
        title: '订阅体检详情',
        subtitle: name,
        drawer: true,
        width: 560,
        bodyHtml: `<div class="empty check-detail-loading"><div class="empty-icon">${icon('refresh', 24)}</div><h2>正在读取体检详情…</h2></div>`,
        footerHtml: `<button type="button" class="btn ghost" data-detail-close>关闭</button><button type="button" class="btn primary" data-detail-run="${escapeHtml(name)}" disabled>${icon('refresh', 15)}立即体检</button>`,
        onClose: () => {
          if (detailModal === modal) {
            detailModal = null;
            detailName = '';
          }
        },
      });
      detailModal = modal;
      modal.footerEl.querySelector('[data-detail-close]').addEventListener('click', () => modal.close());
      await loadDetail(name);
    } catch (err) {
      toast(err.message || '无法打开体检详情', 'error');
    }
  };

  const runDetail = async (button) => {
    const name = button?.dataset.detailRun || detailName;
    if (!name || button.disabled) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `${icon('refresh', 15)}体检中…`;
    try {
      const result = await api.runSubscriptionCheck(name);
      if (destroyed) return;
      toast(
        result.ok ? '体检完成，已可拉取' : `体检失败：${result.check?.errorLabel || '请求失败'}`,
        result.ok ? 'success' : 'error'
      );
      await loadDetail(name);
      await load({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      toast(
        err.status === 429
          ? `该订阅限频中，${fmtDuration(err.data?.error?.retryAfterSeconds || 0)}后可再试`
          : err.message || '体检失败',
        err.status === 429 ? 'warn' : 'error'
      );
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  };

  const onGridClick = (event) => {
    const runAll = event.target.closest('[data-run-all]');
    if (runAll) {
      event.preventDefault();
      startRunAll();
      return;
    }
    const settingsBtn = event.target.closest('[data-check-settings]');
    if (settingsBtn) {
      event.preventDefault();
      context.onSettings?.();
      return;
    }
    const retry = event.target.closest('[data-check-retry]');
    if (retry) {
      event.preventDefault();
      load();
      return;
    }
    const listBtn = event.target.closest('[data-check-list]');
    if (listBtn) {
      event.preventDefault();
      context.onList?.();
      return;
    }
    const clear = event.target.closest('[data-check-clear-search]');
    if (clear) {
      event.preventDefault();
      setSearch('');
      context.onClearSearch?.();
      return;
    }
    const detailBtn = event.target.closest('[data-check-detail]');
    if (detailBtn) {
      event.preventDefault();
      openDetail(detailBtn.dataset.checkDetail);
      return;
    }
    const runBtn = event.target.closest('[data-check-run]');
    if (runBtn) {
      event.preventDefault();
      runOne(runBtn.dataset.checkRun, runBtn);
      return;
    }
    const card = event.target.closest('[data-check-name]');
    if (card) openDetail(card.dataset.checkName);
  };

  const onGridKey = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-check-name]');
    if (!card || event.target.closest('button')) return;
    event.preventDefault();
    openDetail(card.dataset.checkName);
  };

  const onDetailClick = (event) => {
    const button = event.target.closest('[data-detail-run]');
    if (button) runDetail(button);
  };

  grid.addEventListener('click', onGridClick);
  grid.addEventListener('keydown', onGridKey);

  const tick = () => {
    if (destroyed) return;
    for (const el of grid.querySelectorAll('[data-countdown-until]')) {
      const until = Date.parse(el.dataset.countdownUntil);
      if (!Number.isFinite(until)) continue;
      const remain = until - Date.now();
      if (remain <= 0) {
        if (el.dataset.countdownKind === 'run') {
          el.disabled = false;
          el.textContent = '体检';
        }
      } else {
        el.textContent = `${fmtDuration(remain / 1000)}后可体检`;
      }
    }
    const runLabel = grid.querySelector('[data-run-all-label]');
    const runButton = grid.querySelector('[data-run-all]');
    const limit = data?.runAllLimit;
    if (runLabel && limit?.limited) {
      const remain = Date.parse(limit.nextAllowedAt) - Date.now();
      if (remain > 0) runLabel.textContent = `${fmtDuration(remain / 1000)}后可体检`;
      else {
        limit.limited = false;
        runLabel.textContent = '全部体检';
        if (runButton) runButton.disabled = false;
      }
    }
    if (data?.activeRun && !data.activeRun.finished) {
      const el = grid.querySelector('#check-run-progress');
      if (el) el.textContent = runProgressHtml();
    }
  };

  function setSearch(keyword) {
    search = String(keyword || '');
    if (!data) return;
    refreshItems();
  }

  const destroy = () => {
    destroyed = true;
    clearInterval(countdownTimer);
    clearTimeout(pollTimer);
    grid.removeEventListener('click', onGridClick);
    grid.removeEventListener('keydown', onGridKey);
    detailModal?.close();
    detailModal = null;
    detailName = '';
  };

  countdownTimer = setInterval(tick, 1000);

  return { load, destroy, setSearch, openDetail };
}

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
  return String(value).replace(/"/g, '\\"');
}
