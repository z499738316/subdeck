import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import type { AggregateKeyView } from '@/lib/contracts/generated';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import { asProfileConfig } from './profile-model';
import { ProfileBaseSection } from './profile-sections';
import {
  ProfileEditorFooter,
  ProfileEditorDialogs,
  ProfileEditorHeader,
} from './profile-editor-parts';

const apiMocks = vi.hoisted(() => ({
  aggregateLink: vi.fn(),
  aggregateKeys: vi.fn(),
  aggregateVersions: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  apiMocks.aggregateLink.mockReset();
  apiMocks.aggregateKeys.mockReset();
  apiMocks.aggregateVersions.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

/*
 * 整包固定保存条（01 AC-F3 · 02-ui §2）：portal 到 document.body，
 * 脱离 `.sd-page-enter` 的 transform 包含块，动画期间与结束后都相对视口定位。
 */
function makeDraft() {
  return {
    name: 'R5-T-整包配置',
    enabled: true,
    config: asProfileConfig({
      subscriptions: [{ name: 'R5-T-订阅', interval: 3600 }],
      rules: [],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      final: 'PROXY',
    }),
  };
}

describe('整包固定保存条 portal', () => {
  it('渲染到 document.body，不在页面子树内，保留固定定位与层级', () => {
    const { container } = render(
      <ProfileEditorFooter
        draft={makeDraft()}
        dirty={false}
        errors={[]}
        saving={false}
        onSave={vi.fn()}
      />,
    );
    const bar = screen.getByTestId('profile-save-bar');

    expect(container.contains(bar), '保存条不在页面子树内').toBe(false);
    expect(bar.parentElement, '保存条直接挂在 body 上').toBe(document.body);
    expect(bar.className).toContain('fixed');
    expect(bar.className).toContain('z-[var(--z-sticky)]');
    expect(bar.className).toContain(
      'bottom-[calc(var(--layout-bottomnav)+var(--layout-footer-mobile-max)+env(safe-area-inset-bottom))]',
    );
    expect(bar.className).toContain(
      'lg:bottom-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    expect(bar.className).toContain('lg:left-[var(--layout-shell-content-left)]');
    expect(bar.className).toContain('lg:right-[var(--layout-shell-content-right)]');
    expect(bar.className).not.toContain('lg:left-[var(--layout-shell)]');
    expect(bar.className, '不提高层级掩盖包含块问题').not.toContain('z-[var(--z-footer)]');
    expect(screen.getByText(/所有修改已保存/)).toBeTruthy();
    expect(screen.getByText(/订阅 1 · 规则集 0 · 策略组 1/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeDisabled();
  });

  it('有未保存修改时可保存，保存中禁止重复提交', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <ProfileEditorFooter draft={makeDraft()} dirty errors={[]} saving={false} onSave={onSave} />,
    );
    expect(screen.getByText(/有未保存的修改/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeEnabled();

    rerender(<ProfileEditorFooter draft={makeDraft()} dirty errors={[]} saving onSave={onSave} />);
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeDisabled();
    expect(screen.getByTestId('profile-save-bar').parentElement).toBe(document.body);
  });
});

describe('整包编辑器页头返回与禁用', () => {
  it('返回链接的 to 固定为 /aggregates?kind=profile', () => {
    renderHeader(profileAggregate());
    expect(screen.getByRole('link', { name: '返回聚合列表' })).toHaveAttribute(
      'href',
      '/aggregates?kind=profile',
    );
  });
});

describe('整包编辑器页头版本入口', () => {
  it('页头动作区的版本历史入口替换旧「历史」按钮并触发回调', () => {
    const onHistory = vi.fn();
    render(
      <MemoryRouter>
        <ProfileEditorHeader
          aggregate={profileAggregate()}
          draft={makeDraft()}
          saving={false}
          onHistory={onHistory}
          onPreview={vi.fn()}
          onSave={vi.fn()}
        />
      </MemoryRouter>,
    );
    const button = screen.getByTestId('action-open-versions');
    expect(button).toHaveAccessibleName('版本历史');
    expect(button).toHaveTextContent('版本历史');
    expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.click(button);
    expect(onHistory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '历史' })).toBeNull();
  });
});

describe('整包编辑器页头版本弹窗', () => {
  it('页面层弹窗使用通用版本弹窗并传递 draftDirty 与 onRestored', async () => {
    const version = (overrides: Record<string, unknown> = {}) => ({
      id: 11,
      versionNo: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      actor: 'admin',
      source: 'manual',
      sourceLabel: '保存',
      contentBytes: 10,
      contentHash: 'hash',
      summary: {},
      restoredFromVersionNo: null,
      isCurrent: false,
      ...overrides,
    });
    apiMocks.aggregateVersions.mockResolvedValue({
      data: [version({ id: 12, versionNo: 2, isCurrent: true }), version()],
      pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1, hasMore: false },
      meta: {
        currentVersionId: 12,
        currentVersionNo: 2,
        retention: { count: 50, days: 180 },
        note: '',
      },
    });
    const onRestored = vi.fn();
    renderWithProviders(
      <ProfileEditorDialogs
        aggregate={profileAggregate()}
        historyOpen
        onHistoryOpenChange={vi.fn()}
        draftDirty
        downloadOpen={false}
        onDownloadOpenChange={vi.fn()}
        conflictOpen={false}
        onConflictOpenChange={vi.fn()}
        saving={false}
        onRestored={onRestored}
        onConfirmDownload={vi.fn()}
        onForceSave={vi.fn()}
      />,
    );
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(within(dialog).getByRole('heading', { name: '测试整包 版本历史' })).toBeInTheDocument();
    fireEvent.click(await within(dialog).findByRole('button', { name: '恢复 v1' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('编辑器里未保存的修改会丢失。')).toBeInTheDocument();
  });
});

describe('整包编辑器页头复制禁用', () => {
  it('无启用密钥时禁用复制并给出原因，不发起请求', () => {
    renderHeader(profileAggregate({ keyCount: 1, enabledKeyCount: 0 }));
    const button = screen.getByRole('button', { name: '复制受保护链接' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '没有启用的密钥');
    const reasonId = button.getAttribute('aria-describedby')!;
    expect(document.getElementById(reasonId)?.textContent).toBe('没有启用的密钥');
    fireEvent.click(button);
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('整包编辑器页头受保护复制', () => {
  it('复制受保护链接需确认，确认为敏感复制且不回显 token', async () => {
    const url = 'https://deck.example.com/profile/test.yaml?token=header-secret-token';
    apiMocks.aggregateLink.mockResolvedValue({
      data: {
        url,
        publicPath: '/profile/test.yaml',
        kind: 'profile',
        hasAccessToken: true,
      },
    });
    renderHeader(profileAggregate());
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('复制受保护的链接？');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(apiMocks.aggregateLink).toHaveBeenCalledWith(1, {}));
    expect(copyText).toHaveBeenCalledWith(url, { sensitive: true });
    expect(toast.success).toHaveBeenCalledWith('已复制');
    expect(document.body.textContent).not.toContain('header-secret-token');
  });
});

describe('整包编辑器页头与基础分区一致', () => {
  it('无启用密钥时页头与基础分区一致禁用并给出原因', async () => {
    apiMocks.aggregateKeys.mockResolvedValue({
      data: [profileKeyView()],
      meta: { max: 20, keyCount: 1, enabledKeyCount: 0 },
    });
    const aggregate = profileAggregate({ keyCount: 1, enabledKeyCount: 0 });
    renderWithProviders(
      <>
        <ProfileEditorHeader
          aggregate={aggregate}
          draft={makeDraft()}
          saving={false}
          onHistory={vi.fn()}
          onPreview={vi.fn()}
          onSave={vi.fn()}
        />
        <ProfileBaseSection
          aggregate={aggregate}
          name={makeDraft().name}
          enabled
          onName={vi.fn()}
          onEnabled={vi.fn()}
        />
      </>,
    );
    const alert = await screen.findByTestId('keys-none-enabled');
    expect(alert.textContent).toContain('没有启用的密钥，公开链接不可用。');
    const headerCopy = screen.getByRole('button', { name: '复制受保护链接' });
    expect(headerCopy).toBeDisabled();
    expect(headerCopy).toHaveAttribute('title', '没有启用的密钥');
    const reasonId = headerCopy.getAttribute('aria-describedby')!;
    expect(document.getElementById(reasonId)?.textContent).toBe('没有启用的密钥');
    const rowCopy = screen.getByTestId('key-copy-1');
    expect(rowCopy).toBeDisabled();
    expect(rowCopy).toHaveAttribute('title', '启用密钥后可复制');
    expect(screen.queryByRole('button', { name: /复制公开地址（不含密钥）/ })).toBeNull();
  });
});

function profileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 1,
    slug: 'profile-test',
    name: '测试整包',
    kind: 'profile',
    collection: '',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    createdAt: '',
    updatedAt: '2026-11-30T00:00:00.000Z',
    subscriptions: [],
    publicPath: '/profile/test.yaml',
    hasAccessToken: true,
    keyCount: 1,
    enabledKeyCount: 1,
    stats: {},
    ...overrides,
  } as Aggregate;
}

function profileKeyView(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 1,
    name: '手机',
    remark: '',
    mask: 'sk-…abcd',
    enabled: false,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: null,
    budget: null,
    ...overrides,
  };
}

function renderHeader(aggregate: Aggregate) {
  return render(
    <MemoryRouter>
      <ProfileEditorHeader
        aggregate={aggregate}
        draft={makeDraft()}
        saving={false}
        onHistory={vi.fn()}
        onPreview={vi.fn()}
        onSave={vi.fn()}
      />
    </MemoryRouter>,
  );
}
