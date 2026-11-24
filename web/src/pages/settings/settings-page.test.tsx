import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import SettingsPage from './settings-page';
import { makeSettingsResponse } from './settings-fixtures';

const apiMocks = vi.hoisted(() => ({ settings: vi.fn() }));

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
  sessionStorage.clear();
  apiMocks.settings.mockResolvedValue(makeSettingsResponse());
});

describe('设置页分区导航', () => {
  it('默认打开 01 服务与集成，并支持 6 个分区导航', async () => {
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
    const cases = [
      ['02 通知', 'notify'],
      ['03 AI 计费', 'ai-billing'],
      ['04 AI 预算', 'ai-budget'],
      ['05 外观与安全', 'appearance'],
      ['06 关于', 'about'],
      ['01 服务与集成', 'service'],
    ] as const;
    for (const [label, section] of cases) {
      await user.click(screen.getByRole('button', { name: new RegExp(label) }));
      await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent(section));
    }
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
  it('渲染独立滚动的右栏与固定左菜单，切换分区只回顶右栏', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage />, { route: '/settings' });
    expect(await screen.findByTestId('section-mock')).toHaveTextContent('service');

    const pane = screen.getByTestId('settings-pane');
    const nav = screen.getByTestId('settings-nav');
    expect(pane.className).toContain('min-[1024px]:overflow-y-auto');
    expect(pane.className).toContain('min-[1024px]:overscroll-contain');
    expect(pane.className).toContain('[scrollbar-gutter:stable]');
    expect(nav.className).toContain('sticky');
    expect(nav.className).toContain('min-[1024px]:h-full');
    expect(nav.className).toContain('min-[1024px]:overflow-y-auto');

    pane.scrollTop = 320;
    await user.click(screen.getByRole('button', { name: /02 通知/ }));
    await waitFor(() => expect(screen.getByTestId('section-mock')).toHaveTextContent('notify'));
    expect(pane.scrollTop, '切换分区后右栏回顶，窗口位置不变').toBe(0);
    expect(screen.getByTestId('settings-workspace').className).toContain(
      'min-[1024px]:grid-cols-[208px_minmax(0,1fr)]',
    );
    expect(screen.getByTestId('page-settings').className).toContain('min-[1024px]:overflow-hidden');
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
    await user.click(screen.getByRole('button', { name: /02 通知/ }));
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

describe('设置页迁移提示可访问名称', () => {
  it('关闭按钮的可访问名称包含可见文本「知道了」且可关闭提示', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage />, { route: '/settings' });
    const close = await screen.findByRole('button', { name: '知道了，关闭设置迁移提示' });
    expect(close).toHaveTextContent('知道了');
    await user.click(close);
    expect(screen.queryByTestId('settings-migration-notice')).toBeNull();
  });
});
