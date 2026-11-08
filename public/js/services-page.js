import { mountFamilySection } from './family.js';
import { mountClientsSection } from './client-guide.js';

/*
 * 接入与状态（1.32.0：两个一级标签）。
 *
 * MCP 服务与 MCP 聚合已移到「资源配置」和「聚合配置」；
 * 这里只保留家庭服务与客户端接入，共用同一个 services-stage。
 */

export const SERVICES_TABS = [
  { id: 'family', label: '家庭服务' },
  { id: 'clients', label: '客户端接入' },
];

const TAB_IDS = SERVICES_TABS.map((tab) => tab.id);
const TAB_HASH = {
  family: '#/services/family',
  clients: '#/services/clients',
};

export function normalizeServicesSection(value) {
  return TAB_IDS.includes(value) ? value : 'family';
}

/*
 * 与其它页面渲染器保持一致：第一个参数是容器（DOM 元素或选择器），第二个参数是
 * 选项。同时兼容旧的单对象调用形态 { page, section, onSessionExpired }。
 */
export async function renderServicesPage(
  page,
  { section = 'family', onSessionExpired } = {}
) {
  if (page && typeof page === 'object' && page.page !== undefined) {
    ({ page, section = 'family', onSessionExpired } = page);
  }
  const root = typeof page === 'string' ? document.querySelector(page) : page;
  if (!root) return null;

  let active = normalizeServicesSection(section);
  document.title = '接入与状态 · Sub-Deck';

  root.innerHTML = `
    <div class="page-inner services-page">
      <header class="page-head services-head">
        <div class="page-title">
          <h1>接入与状态</h1>
          <p>管理家庭服务与客户端接入。</p>
        </div>
      </header>
      <div class="services-tabs" role="tablist" aria-label="接入与状态">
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

  function mountTab() {
    if (instance && typeof instance.destroy === 'function') instance.destroy();
    instance = null;
    if (!stage.isConnected) return;
    if (active === 'clients') {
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
    if (target === active) return;
    active = target;
    syncTabs();
    mountTab();
  }

  tabsEl.addEventListener('click', (event) => {
    const button = event.target?.closest?.('[data-services-tab]');
    if (!button) return;
    setActive(button.dataset.servicesTab);
    // 只更新地址栏，不触发整页重渲染。
    replaceHash();
  });

  mountTab();

  return {
    section: active,
    refresh: () => instance?.refresh?.(),
    destroy: () => {
      if (instance && typeof instance.destroy === 'function') instance.destroy();
      instance = null;
      root.innerHTML = '';
    },
  };
}
