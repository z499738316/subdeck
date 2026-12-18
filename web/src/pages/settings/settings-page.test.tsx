import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import SettingsPage from './settings-page';
import { makeSettingsResponse } from './settings-fixtures';

const apiMocks = vi.hoisted(() => ({ settings: vi.fn(), me: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('./settings-section-content', () => ({
  SettingsSectionContent: ({ section }: { section: string }) => (
    <div data-testid="section-mock">{section}</div>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <span data-testid="location">{`${location.pathname}${location.search}`}</span>
      <button type="button" onClick={() => navigate(-1)}>
        back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        forward
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.settings.mockResolvedValue(makeSettingsResponse());
  apiMocks.me.mockResolvedValue({
    data: {
      authenticated: true,
      initialized: true,
      version: '2.6.0-test',
      username: 'admin',
      icpNumber: '',
      policeNumber: '',
    },
  });
});

describe('设置页分区导航', () => {
  it('默认打开服务与集成，并支持 8 个无序号的分区导航', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings' },
    );

    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');
    expect(screen.getByTestId('location')).toHaveTextContent('/settings');
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    const cases = [
      ['通知', 'notify'],
      ['AI 计费', 'ai-billing'],
      ['AI 预算', 'ai-budget'],
      ['访问令牌', 'access-tokens'],
      ['插件', 'plugins'],
      ['外观与安全', 'appearance'],
      ['关于', 'about'],
      ['服务与集成', 'service'],
    ] as const;
    for (const [label, section] of cases) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }));
      await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent(section));
    }

    // 2.6.0 §7.10：分区导航标签不再带「01 」序号。
    const nav = screen.getByTestId('settings-nav');
    for (const button of within(nav).getAllByRole('button')) {
      expect(button.textContent).not.toMatch(/^0[1-6]\s/);
    }
    // 2026-11-30 界面批：每项只有名称，不再拼入说明小字；插件位于访问令牌之后、关于最后。
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(labels).toEqual([
      '服务与集成',
      '通知',
      'AI 计费',
      'AI 预算',
      '访问令牌',
      '插件',
      '外观与安全',
      '关于',
    ]);
  });
});

describe('设置页分区导航（2）', () => {
  it('插件深链保留 plugin 参数；切换其他分区时清除 plugin', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings?section=plugins&plugin=demo' },
    );
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('plugins');
    expect(screen.getByTestId('location')).toHaveTextContent('?section=plugins&plugin=demo');

    await user.click(screen.getByRole('button', { name: /^通知/ }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('notify'));
    expect(screen.getByTestId('location')).toHaveTextContent('?section=notify');
    expect(screen.getByTestId('location')).not.toHaveTextContent('plugin=');
  });

  it('直接访问非 plugins 分区时忽略并清理 plugin 参数', async () => {
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings?section=notify&plugin=x' },
    );
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('notify');
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=notify'),
    );
    expect(screen.getByTestId('location')).not.toHaveTextContent('plugin=');
  });

  it('深链 ?section=notify 直接打开通知分区', async () => {
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings?section=notify' },
    );

    expect(await screen.findByTestId('section-mock')).toHaveTextContent('notify');
    expect(screen.getByTestId('location')).toHaveTextContent('?section=notify');
  });
});

describe('设置页双栏滚动', () => {
  it('≥1200 才双栏；右栏独立滚动、左菜单满高，切换分区只回顶右栏', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage />, { route: '/settings' });
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');

    const pane = screen.getByTestId('settings-pane');
    const nav = screen.getByTestId('settings-nav');
    expect(pane.className).toContain('min-[1200px]:overflow-y-auto');
    expect(pane.className).toContain('min-[1200px]:overscroll-contain');
    expect(pane.className).toContain('[scrollbar-gutter:stable]');
    expect(pane.className).not.toContain('min-[1024px]');
    expect(nav.className).toContain('min-[1200px]:static');
    expect(nav.className).toContain('min-[1200px]:h-full');
    expect(nav.className).toContain('min-[1200px]:overflow-y-auto');
    expect(nav.className).not.toContain('min-[1024px]');

    pane.scrollTop = 320;
    await user.click(screen.getByRole('button', { name: /^通知/ }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('notify'));
    expect(pane.scrollTop, '切换分区后右栏回顶，窗口位置不变').toBe(0);
    expect(screen.getByTestId('settings-workspace').className).toContain(
      'min-[1200px]:grid-cols-[240px_minmax(0,1fr)]',
    );
    // 2.6.3：设置页由页面容器 flex 撑满固定内容框，不再自算 100dvh 高度。
    const pageClass = screen.getByTestId('page-settings').className;
    expect(pageClass).toContain('min-[1200px]:flex-1');
    expect(pageClass).toContain('min-[1200px]:min-h-0');
    expect(pageClass).toContain('min-[1200px]:overflow-hidden');
    expect(pageClass).not.toContain('100dvh');
    expect(pageClass).not.toContain('--layout-sticky-top');
  });
});

describe('设置页历史导航与回落', () => {
  it('分区切换可后退与前进，URL 同步变化', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings' },
    );

    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');
    await user.click(screen.getByRole('button', { name: /^通知/ }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('notify'));
    expect(screen.getByTestId('location')).toHaveTextContent('?section=notify');

    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('service'));
    expect(screen.getByTestId('location')).toHaveTextContent('/settings');

    await user.click(screen.getByRole('button', { name: 'forward' }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('notify'));
  });

  it('未知 section 回落到 service', async () => {
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings?section=unknown' },
    );
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');
  });
});

describe('设置页不再渲染迁移提示', () => {
  it('页面里没有「设置已迁移」提示条', async () => {
    renderWithProviders(<SettingsPage />, { route: '/settings' });
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');
    expect(screen.queryByTestId('settings-migration-notice')).toBeNull();
    expect(screen.queryByText(/设置已迁移/)).toBeNull();
  });
});
