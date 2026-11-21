/*
 * family 状态页渲染域（S4-19，owner=src/family.js，prep §0.2）。
 *
 * renderFamilyStatusPageHtml 自 src/family.js 原样移出并按 render<Section>
 * 分段（renderGroupSection / renderServiceCard / renderDocument），模板字符串
 * 逐字节等价；求值顺序不变（updated → groupsHtml → overallLabel → 文档模板）。
 * 安全语义零改动（R7）：全部插值过 escapeHtml，只输出名称/分组/状态/耗时，
 * 无 URL/密钥/错误详情，noindex/nofollow 保留。
 *
 * 接线：familyStatusPageData、FAMILY_STATUSES、FAMILY_STATUS_LABELS 由根门面
 * 以冻结 deps 注入（根单主）；escapeHtml/formatPublicTime 为本域私有。
 * 本目录不反向 import src/family.js，不引用 normalize/ 或 probe/。
 */
import { escapeHtml, formatPublicTime } from './format.js';

function renderServiceCard(deps, service) {
  const status = deps.FAMILY_STATUSES.includes(service.lastStatus) ? service.lastStatus : 'unknown';
  const label = deps.FAMILY_STATUS_LABELS[status];
  const checked = service.lastCheckedAt ? formatPublicTime(service.lastCheckedAt) : '尚未检查';
  const elapsed =
    status !== 'unknown' && service.lastElapsedMs
      ? `<span class="meta">耗时 ${service.lastElapsedMs} ms</span>`
      : '';
  return `
              <article class="card">
                <div class="card-head">
                  <span class="name">${escapeHtml(service.name)}</span>
                  <span class="pill pill-${status}">${label}</span>
                </div>
                <div class="meta">${escapeHtml(checked)}</div>
                ${elapsed}
              </article>`;
}

function renderGroupSection(deps, group) {
  return `
        <section class="group">
          <h2>${escapeHtml(group.name)}</h2>
          <div class="cards">
            ${group.items.map((service) => renderServiceCard(deps, service)).join('')}
          </div>
        </section>`;
}

function renderDocument({ groupsHtml, overallLabel, updated }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>家庭服务状态</title>
<style>
  :root { color-scheme: light dark; --bg:#f5f6f8; --card:#fff; --text:#1d2129; --muted:#64708a; --line:#e3e7ee;
          --online:#178a4c; --auth:#9a6200; --error:#c43131; --offline:#6b7280; --unknown:#64708a; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#14171c; --card:#1d222a; --text:#e8ecf2; --muted:#98a3b5; --line:#2d3440;
            --online:#3ddc84; --auth:#f2b544; --error:#ff6b6b; --offline:#9aa4b2; --unknown:#98a3b5; }
  }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text);
         font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
         line-height:1.5; }
  main { max-width:960px; margin:0 auto; padding:32px 20px 48px; }
  header { margin-bottom:24px; }
  h1 { font-size:22px; margin:0 0 6px; }
  .brand { font-size:12px; letter-spacing:.08em; color:var(--muted); margin-bottom:8px; } .brand-sub { margin-left:8px; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; font-size:10px; letter-spacing:.08em; color:var(--muted); }
  .summary { display:flex; flex-wrap:wrap; gap:12px 20px; align-items:center; color:var(--muted); font-size:14px; }
  .overall { font-weight:600; color:var(--text); }
  section.group { margin-top:24px; }
  h2 { font-size:15px; margin:0 0 10px; color:var(--muted); font-weight:600; }
  .cards { display:grid; gap:10px; grid-template-columns:1fr; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
  .card-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .name { font-weight:600; word-break:break-word; }
  .meta { color:var(--muted); font-size:13px; margin-top:4px; }
  .pill { border-radius:999px; padding:2px 10px; font-size:12px; white-space:nowrap; border:1px solid currentColor; }
  .pill-online { color:var(--online); }
  .pill-auth { color:var(--auth); }
  .pill-error { color:var(--error); }
  .pill-offline { color:var(--offline); }
  .pill-unknown { color:var(--unknown); }
  .empty { color:var(--muted); }
  footer { margin-top:32px; color:var(--muted); font-size:12px; }
  @media (min-width:720px) { .cards { grid-template-columns:repeat(2, minmax(0,1fr)); } }
  @media (max-width:390px) { main { padding:20px 14px 36px; } h1 { font-size:19px; } }
</style>
</head>
<body>
<main>
  <header>
    <div class="brand">订阅控制台<span class="brand-sub">Sub-Deck</span></div>
    <h1>家庭服务状态</h1>
    <div class="summary">
      <span class="overall">整体：${overallLabel}</span>
      <span>更新于 ${escapeHtml(updated)}</span>
    </div>
  </header>
  ${groupsHtml}
  <footer>只读状态页 · 不包含服务地址、密钥或错误详情</footer>
</main>
</body>
</html>`;
}

function renderFamilyStatusPageHtml(deps) {
  const data = deps.familyStatusPageData();
  const updated = data.updatedAt ? formatPublicTime(data.updatedAt) : '尚未检查';
  const groupsHtml = data.groups.length
    ? data.groups.map((group) => renderGroupSection(deps, group)).join('')
    : '<p class="empty">暂无已启用的家庭服务</p>';
  const overallLabel = deps.FAMILY_STATUS_LABELS[data.overall] || '未检查';
  return renderDocument({ groupsHtml, overallLabel, updated });
}

export function createFamilyRender(deps) {
  return {
    renderFamilyStatusPageHtml: () => renderFamilyStatusPageHtml(deps),
  };
}
