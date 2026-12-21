import { describe, expect, it } from 'vitest';
import { breadcrumbFor, currentNavKey, currentPageLabel, NAV_GROUPS } from './navigation';

describe('代理订阅编辑页导航', () => {
  it('编辑/新建路由归到资源导航，页面短名可区分', () => {
    expect(currentNavKey('/subscriptions/new')).toBe('resources');
    expect(currentPageLabel('/subscriptions/new')).toBe('新建代理订阅');
    expect(currentNavKey('/subscriptions/sub-home')).toBe('resources');
    expect(currentPageLabel('/subscriptions/sub-home')).toBe('编辑代理订阅');
  });

  it('编辑/新建面包屑为 首页/资源/代理订阅/新建或编辑', () => {
    const base = [
      { label: '首页', to: '/' },
      { label: '资源', to: '/' },
      { label: '代理订阅', to: '/subscriptions' },
    ];
    expect(breadcrumbFor('/subscriptions/new', '')).toEqual([...base, { label: '新建' }]);
    expect(breadcrumbFor('/subscriptions/sub-home', '')).toEqual([...base, { label: '编辑' }]);
  });

  it('订阅列表面包屑不变', () => {
    expect(breadcrumbFor('/subscriptions', '')).toEqual([
      { label: '首页', to: '/' },
      { label: '资源', to: '/' },
      { label: '代理订阅' },
    ]);
  });
});

describe('插件内容页面包屑', () => {
  it('末级跟随显示名；未传或无数据回退「插件」，/plugins 管理页不变', () => {
    expect(breadcrumbFor('/plugins/demo', '', '自定义显示名')).toEqual([
      { label: '首页', to: '/' },
      { label: '扩展' },
      { label: '插件管理', to: '/plugins' },
      { label: '自定义显示名' },
    ]);
    expect(breadcrumbFor('/plugins/demo', '')).toEqual([
      { label: '首页', to: '/' },
      { label: '扩展' },
      { label: '插件管理', to: '/plugins' },
      { label: '插件' },
    ]);
    expect(breadcrumbFor('/plugins', '')).toEqual([
      { label: '首页', to: '/' },
      { label: '扩展' },
      { label: '插件管理' },
    ]);
  });
});

describe('主菜单导航项', () => {
  it('每项只有名称，不再保留 description 字段', () => {
    for (const group of NAV_GROUPS) {
      for (const item of group.items) {
        expect(item).not.toHaveProperty('description');
        expect(item.label.length).toBeGreaterThan(0);
      }
    }
  });
});
