/*
 * 资源配置卡片外壳：骨架与槽位保持与真实卡片一致。
 * 纯字符串工具，不读取 DOM，也不依赖页面状态。
 */

export function cardSkeletonHtml(extraClass = '') {
  const classes = ['resource-card', 'card-skeleton', extraClass].filter(Boolean).join(' ');
  return `<article class="${classes}" aria-hidden="true">
    <div class="card-top"><span class="sk-chip"></span></div>
    <div class="card-title sk-title"></div>
    <div class="card-path sk-path"></div>
    <div class="card-desc sk-desc"></div>
    <div class="card-meta"><span class="sk-meta"></span></div>
    <div class="card-foot"><span class="sk-foot"></span></div>
  </article>`;
}

export function cardSkeletonRow(count = 6, extraClass = '') {
  const total = Math.max(1, Number(count) || 1);
  return Array.from({ length: total }, () => cardSkeletonHtml(extraClass)).join('');
}
