import { escapeHtml } from './ui.js';

/*
 * 代理订阅状态：启停与发布是两个独立维度。
 * - 启停只由订阅自身 enabled 决定，用于 footer 左侧主状态；
 * - 发布只由独立链接 / 启用的订阅聚合引用决定，用于只读发布徽标。
 * 本模块只做纯计算，不读取全局 state，两页共用同一套判断。
 */

export function aggregateSubscriptionSelection(aggregate) {
  const direct = Array.isArray(aggregate?.subscriptions)
    ? aggregate.subscriptions.map(String).filter(Boolean)
    : [];
  if (direct.length) return direct;
  return Array.isArray(aggregate?.config?.subscriptions)
    ? aggregate.config.subscriptions.map(String).filter(Boolean)
    : [];
}

export function subscriptionEnabledState(item) {
  const enabled = item?.enabled !== false;
  return {
    enabled,
    label: enabled ? '已启用' : '已停用',
    title: enabled
      ? '点击停用；停用后不参与任何聚合，但仍可手动体检'
      : '点击启用；启用后可重新参与聚合',
  };
}

export function subscriptionPublishState(item, aggregates = []) {
  const name = String(item?.name || '');
  const linked = (Array.isArray(aggregates) ? aggregates : []).filter(
    (aggregate) =>
      aggregate?.kind === 'substore' &&
      aggregateSubscriptionSelection(aggregate).includes(name)
  );
  const link = item?.link || null;
  if (!linked.length && !link) {
    return {
      published: false,
      label: '未发布',
      title: '尚未被任何订阅聚合引用，也没有独立公开链接',
    };
  }
  const active =
    linked.filter((aggregate) => aggregate.enabled).length + (link?.enabled ? 1 : 0);
  if (active) {
    return {
      published: true,
      label: '已发布',
      title: `共有 ${active} 个可用的发布链接${link ? '（含该订阅的独立链接）' : ''}`,
    };
  }
  return {
    published: false,
    label: '未发布',
    title: '引用该订阅的链接均已停用',
  };
}

export function publishBadgeHtml(state) {
  if (!state || !state.label) return '';
  const tone = state.published ? 'on' : 'off';
  const title = state.title ? ` title="${escapeHtml(state.title)}"` : '';
  return `<span class="publish-badge ${tone}"${title}>${escapeHtml(state.label)}</span>`;
}
