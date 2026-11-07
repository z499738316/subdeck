import { mountFamilySection } from './family.js';
import { mountMcpSection } from './mcp.js';
import { mountMcpAggregationSection } from './mcp-aggregations.js';
import { mountClientsSection } from './client-guide.js';

/*
 * 接入与状态（1.32.0：四个一级标签）。
 *
 * 家庭服务 / MCP 服务 / MCP 聚合 / 客户端接入共用同一个 services-stage。
 * 切换标签时销毁上一个区块，避免定时器 / 事件监听残留；每个区块自己
 * 负责加载、空态与错误态。
 */

export const SERVICES_TABS = [
  { id: 'family', label: '家庭服务' },
  { id: 'mcp', label: 'MCP 服务' },
  { id: 'mcp-aggregations', label: 'MCP 聚合' },
  { id: 'clients', label: '客户端接入' },
];

const TAB_IDS = SERVICES_TABS.map((tab) => tab.id);
const TAB_TITLES = {
  family: '接入与状态 · Sub-Deck',
  mcp: 'MCP 服务 · Sub-Deck',
  'mcp-aggregations': 'MCP 聚合 · Sub-Deck',
  clients: '接入与状态 · Sub-Deck',
};
const TAB_HASH = {
  family: '#/services/family',
  mcp: '#/services/mcp',
  'mcp-aggregations': '#/services/mcp-aggregations',
  clients: '#/services/clients',
};

export function normalizeServicesSection(value) {
  return TAB_IDS.includes(value) ? value : 'family';
}

/*
 * 与其它页面渲染器保持一致：第一个参数是容器（DOM 元素或选择器），第二个参数是
 * 选项。同时兼容旧的单对象调用形态 { page, section, id, onSessionExpired }。
 */
export async function renderServicesPage(
  page,
  { section = 'family', id, onSessionExpired } = {}
) {
  if (page && typeof page === 'object' && page.page !== undefined) {
    ({ page, section = 'family', id, onSessionExpired } = page);
  }
  const root = typeof page === 'string' ? document.querySelector(page) : page;
  if (!root) return null;

  let active = normalizeServicesSection(section);
  const parsedId = Number(id);
  let activeId =
    active === 'mcp-aggregations' && Number.isSafeInteger(parsedId) && parsedId > 0
      ? parsedId
      : 0;
  document.title = TAB_TITLES[active] || '接入与状态 · Sub-Deck';

  root.innerHTML = `
    <div class="page-inner services-page">
      <header class="page-head services-head">
        <div class="page-title">
          <h1>接入与状态</h1>
          <p>管理家庭服务、MCP 服务、MCP 聚合与客户端接入。</p>
        </div>
      </header>
      <div class="services-tabs mcp-services-tabs" role="tablist" aria-label="接入与状态">
        ${SERVICES_TABS.map(
          (tab) => `<button type="button" role="tab" class="services-tab${
            tab.id === active ? ' is-active' : ''
          }" data-services-tab="${tab.id}" aria-selected="${tab.id === active}">${tab.label}</button>`
        ).join('')}
      </div>
      <div class="services-stage" data-services-stage></div>
    </div>`;

  const tabsEl = root.querySelector('.services-tabs');
  const stage = root.querySelector('[data-services-stage]');
  if (!tabsEl || !stage) return null;

  let instance = null;

  function syncDocumentTitle() {
    document.title = TAB_TITLES[active] || '接入与状态 · Sub-Deck';
  }

  function mountTab() {
    if (instance && typeof instance.destroy === 'function') instance.destroy();
    instance = null;
    if (!stage.isConnected) return;
    if (active === 'mcp') {
      instance = mountMcpSection(stage, { onSessionExpired });
    } else if (active === 'mcp-aggregations') {
      instance = mountMcpAggregationSection(stage, {
        id: activeId || undefined,
        onSessionExpired,
      });
    } else if (active === 'clients') {
      instance = mountClientsSection(stage, { onSessionExpired });
    } else {
      instance = mountFamilySection(stage, { onSessionExpired });
    }
  }

  function syncTabs() {
    for (const button of tabsEl.querySelectorAll('[data-services-tab]')) {
      const selected = button.dataset.servicesTab === active;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
    }
  }

  function replaceHash() {
    const hash = TAB_HASH[active] || '#/services/family';
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
  }

  function setActive(next) {
    const target = normalizeServicesSection(next);
    if (target === active) {
      // 详情页点击当前“MCP 聚合”标签：回到列表，不保留详情。
      if (target === 'mcp-aggregations' && activeId) {
        activeId = 0;
        syncDocumentTitle();
        mountTab();
      }
      return;
    }
    active = target;
    activeId = 0;
    syncTabs();
    syncDocumentTitle();
    mountTab();
  }

  tabsEl.addEventListener('click', (event) => {
    const button = event.target?.closest?.('[data-services-tab]');
    if (!button) return;
    setActive(button.dataset.servicesTab);
    // 只更新地址栏，不触发整页重渲染；详情切标签落到列表。
    replaceHash();
  });

  mountTab();

  return {
    section: active,
    id: activeId || undefined,
    refresh: () => instance?.refresh?.(),
    destroy: () => {
      if (instance && typeof instance.destroy === 'function') instance.destroy();
      instance = null;
      root.innerHTML = '';
    },
  };
}
