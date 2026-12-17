import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newSubscriptionForm,
  type SubscriptionFieldErrors,
  type SubscriptionFormState,
} from './subscription-model';
import { SubscriptionBasicFields, SubscriptionSourceFields } from './subscription-editor-form';
import { SubscriptionEditorSheet } from './subscription-editor-sheet';

const apiMocks = vi.hoisted(() => ({
  subscription: vi.fn(),
  updateSubscription: vi.fn(),
  createSubscription: vi.fn(),
  previewSubscription: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function sourceForm(overrides: Partial<SubscriptionFormState> = {}): SubscriptionFormState {
  const form = newSubscriptionForm();
  form.displayName = '团队 A';
  form.tokenEnabled = false;
  return { ...form, ...overrides };
}

function SourceHarness({
  initial,
  fieldErrors = {},
  onPreview = vi.fn(),
}: {
  initial: SubscriptionFormState;
  fieldErrors?: SubscriptionFieldErrors;
  onPreview?: () => void;
}) {
  const [form, setForm] = useState(initial);
  return (
    <SubscriptionSourceFields
      form={form}
      patch={(next) => setForm((current) => ({ ...current, ...next }))}
      preview=""
      previewing={false}
      onPreview={onPreview}
      fieldErrors={fieldErrors}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.createSubscription.mockResolvedValue({
    data: {
      subscription: {
        id: 'sub-new',
        name: 'sub-new',
        displayName: 'Sheet 订阅',
        source: 'remote',
        host: '',
        tag: [],
        noCache: false,
        noFlow: false,
        mergeSources: 'localFirst',
        processCount: 0,
        enabled: true,
        link: null,
        hasAccessToken: false,
      },
    },
  });
});

it('来源为三列单选组，选中项含 Check 与 aria-checked，390 结构类成立', async () => {
  const user = userEvent.setup();
  render(<SourceHarness initial={sourceForm()} />);
  const group = screen.getByRole('radiogroup', { name: '来源' });
  expect(group).toHaveAttribute('id', 'subscription-source');
  expect(group.className).toContain('grid-cols-3');
  const radios = within(group).getAllByRole('radio');
  expect(radios).toHaveLength(3);
  for (const radio of radios) {
    expect(radio.className).toContain('min-h-11');
    expect(radio.className).toContain('whitespace-nowrap');
  }
  expect(radios.map((radio) => radio.textContent)).toEqual(['远程订阅', '本地内容', '合并来源']);
  const remote = screen.getByRole('radio', { name: '远程订阅' });
  expect(remote).toHaveAttribute('aria-checked', 'true');
  expect(remote.querySelector('svg')).not.toBeNull();
  expect(screen.getByText('只使用远程订阅地址')).toBeInTheDocument();
  expect(screen.getByLabelText(/订阅地址/)).toBeInTheDocument();
  expect(screen.getByLabelText(/User-Agent/)).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: '本地内容' }));
  expect(screen.getByRole('radio', { name: '本地内容' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.queryByLabelText(/订阅地址/)).toBeNull();
  expect(screen.queryByLabelText(/User-Agent/)).toBeNull();
  expect(screen.getByText('只使用本地内容')).toBeInTheDocument();
});

it('来源与合并优先级支持方向键切换并移动焦点', async () => {
  const user = userEvent.setup();
  render(
    <SourceHarness initial={sourceForm({ sourceKind: 'merge', mergeSources: 'localFirst' })} />,
  );
  const localFirst = screen.getByRole('radio', { name: '本地优先' });
  localFirst.focus();
  await user.keyboard('{ArrowRight}');
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveFocus();
  const merge = screen.getByRole('radio', { name: '合并来源' });
  merge.focus();
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('radio', { name: '本地内容' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '本地内容' })).toHaveFocus();
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('radio', { name: '远程订阅' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '远程订阅' })).toHaveFocus();
  await user.keyboard('{End}');
  expect(screen.getByRole('radio', { name: '合并来源' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '合并来源' })).toHaveFocus();
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveAttribute('aria-checked', 'true');
});

it('按来源只渲染条件字段，合并本地内容必填且默认本地优先', async () => {
  const user = userEvent.setup();
  render(<SourceHarness initial={sourceForm()} />);
  await user.click(screen.getByRole('radio', { name: '本地内容' }));
  expect(screen.queryByRole('radiogroup', { name: '合并优先级' })).toBeNull();
  expect(document.querySelector('label[for="subscription-content"]')?.textContent).not.toContain(
    '*',
  );
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  expect(screen.getByLabelText(/订阅地址/)).toBeInTheDocument();
  expect(screen.getByLabelText(/本地内容/)).toBeInTheDocument();
  expect(screen.getByLabelText(/User-Agent/)).toBeInTheDocument();
  expect(document.querySelector('label[for="subscription-content"]')?.textContent).toContain('*');
  expect(document.querySelector('label[for="subscription-url"]')?.textContent).toContain('*');
  const priority = screen.getByRole('radiogroup', { name: '合并优先级' });
  expect(priority.className).toContain('grid-cols-2');
  expect(screen.getByRole('radio', { name: '本地优先' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveAttribute('aria-checked', 'false');
});

it('切换来源保留 url/content/mergeSources，隐藏侧显示保留提示', async () => {
  const user = userEvent.setup();
  render(
    <SourceHarness
      initial={sourceForm({
        url: 'https://example.com/sub',
        content: 'proxies: []',
        mergeSources: 'remoteFirst',
      })}
    />,
  );
  expect(
    screen.getByText('本地内容已保留（11 字符），切换到「合并来源」可用。'),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: '本地内容' }));
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  expect(
    screen.getByText('订阅地址已保留，切换到「远程订阅」或「合并来源」可用。'),
  ).toBeInTheDocument();
  expect(screen.queryByText(/本地内容已保留/)).toBeNull();
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/sub');
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.queryByText(/已保留/)).toBeNull();
  await user.click(screen.getByRole('radio', { name: '远程订阅' }));
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/sub');
  expect(
    screen.getByText('本地内容已保留（11 字符），切换到「合并来源」可用。'),
  ).toBeInTheDocument();
});

it('字段错误就近展示并标记 aria-invalid 与字段 id', () => {
  render(
    <SourceHarness
      initial={sourceForm({ sourceKind: 'merge', mergeSources: '' })}
      fieldErrors={{
        url: '合并来源必须填写订阅地址',
        content: '合并来源必须填写本地内容',
        mergeSources: '合并来源需选择本地优先或远程优先',
      }}
    />,
  );
  expect(screen.getByText('合并来源必须填写订阅地址')).toBeInTheDocument();
  expect(screen.getByText('合并来源必须填写本地内容')).toBeInTheDocument();
  expect(screen.getByText('合并来源需选择本地优先或远程优先')).toBeInTheDocument();
  const urlInput = screen.getByLabelText(/订阅地址/);
  expect(urlInput).toHaveAttribute('id', 'subscription-url');
  expect(urlInput).toHaveAttribute('aria-invalid', 'true');
  const contentInput = screen.getByLabelText(/本地内容/);
  expect(contentInput).toHaveAttribute('id', 'subscription-content');
  expect(contentInput).toHaveAttribute('aria-invalid', 'true');
  const priority = screen.getByRole('radiogroup', { name: '合并优先级' });
  expect(priority).toHaveAttribute('id', 'subscription-merge-sources');
  expect(priority).toHaveAttribute('aria-invalid', 'true');
});

describe('订阅访问密钥文案（F13）', () => {
  it('开关副标题与新密钥提示统一 16–128，无一次性链接文案', () => {
    render(
      <SubscriptionBasicFields form={newSubscriptionForm()} patch={vi.fn()} hasStored={false} />,
    );
    expect(screen.getByText('16–128 个字符；关闭开关会在保存时清除。')).toBeInTheDocument();
    expect(screen.getByText(/保存后仅显示掩码，请先复制保存。/)).toBeInTheDocument();
    expect(screen.getByText(/16–128 个字符；丢失只能重新生成并保存。/)).toBeInTheDocument();
    expect(screen.queryByText(/(^|[^1])6–128/)).toBeNull();
    expect(screen.queryByText(/一次性链接|一次性面板/)).toBeNull();
    const tokenInput = document.querySelector(
      '[data-subscription-token-input] input',
    ) as HTMLInputElement;
    expect(tokenInput.value).toMatch(/^sk-[A-Za-z0-9]{48}$/);
    expect(tokenInput.value).toHaveLength(51);
    expect(screen.getByLabelText('启用订阅访问密钥')).toBeInTheDocument();
  });

  it('已存密钥提示不可回显，不出现一次性文案', () => {
    const form = { ...newSubscriptionForm(), tokenKind: 'keep' as const, tokenValue: '' };
    render(<SubscriptionBasicFields form={form} patch={vi.fn()} hasStored />);
    expect(screen.getByText('密钥不可回显；丢失只能重新生成并保存。')).toBeInTheDocument();
    expect(screen.queryByText(/(^|[^1])6–128/)).toBeNull();
    expect(screen.queryByText(/一次性链接|一次性面板/)).toBeNull();
  });
});

describe('聚合订阅 Sheet 与独立页共享三态', () => {
  it('Sheet 新建合并订阅：统计/徽标随来源变化，保存发送完整 payload', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <SubscriptionEditorSheet
          open
          onOpenChange={vi.fn()}
          subscription={null}
          onSaved={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('16–128 个字符；关闭开关会在保存时清除。')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^名称/), 'Sheet 订阅');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.click(screen.getByRole('radio', { name: '合并来源' }));
    expect(screen.getByText('合并 · 0 个流程')).toBeInTheDocument();
    expect(screen.getByTitle('合并来源 · 本地优先')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/remote');
    fireEvent.change(screen.getByLabelText(/本地内容/), { target: { value: 'proxies: []' } });
    await user.click(screen.getByRole('button', { name: '创建订阅' }));
    await waitFor(() => expect(apiMocks.createSubscription).toHaveBeenCalledTimes(1));
    expect(apiMocks.createSubscription.mock.calls[0][0]).toMatchObject({
      displayName: 'Sheet 订阅',
      source: 'remote',
      mergeSources: 'localFirst',
      url: 'https://example.com/remote',
      content: 'proxies: []',
    });
  });
});
