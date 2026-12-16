import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { NewAiClusterDialog } from './new-ai-cluster-dialog';

const apiMocks = vi.hoisted(() => ({ createResource: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function openDialog(): HTMLElement {
  renderWithProviders(<NewAiClusterDialog open onOpenChange={() => {}} />, {
    route: '/ai-models',
  });
  return screen.getByTestId('dialog-new-ai-cluster');
}

function policySelect(): HTMLSelectElement {
  return screen.getByTestId('field-cluster-thinkingPolicy') as HTMLSelectElement;
}

async function fillRequired(
  user: ReturnType<typeof userEvent.setup>,
  policy?: 'always' | 'never',
): Promise<void> {
  await user.type(screen.getByTestId('field-cluster-name'), '策略测试');
  await user.type(screen.getByTestId('field-cluster-baseUrl'), 'https://api.example.com/v1');
  const keyInput = screen.getByTestId('field-cluster-apiKey').querySelector('input');
  if (!keyInput) throw new Error('缺少密钥输入框');
  await user.type(keyInput, 'sk-test');
  if (policy) await user.selectOptions(policySelect(), policy);
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 42 } } });
});

describe('NewAiClusterDialog · Thinking 策略展示', () => {
  it('默认 auto，位于鉴权/密钥之后、启用开关之前，带 hint 与标签关联', () => {
    const dialog = openDialog();
    const select = policySelect();
    expect(select.value).toBe('auto');
    expect(select.id).toBe('new-cluster-thinking-policy');
    expect(screen.getByLabelText('Thinking 策略')).toBe(select);
    expect(Array.from(select.options).map((item) => [item.value, item.textContent])).toEqual([
      ['auto', '跟随全局阈值（默认）'],
      ['always', '总是注入 disabled'],
      ['never', '从不注入'],
    ]);
    expect(dialog.textContent).toContain('仅对 Anthropic 上游生效');
    const keyField = screen.getByTestId('field-cluster-apiKey');
    const enabled = screen.getByTestId('field-cluster-enabled');
    expect(
      keyField.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(select.compareDocumentPosition(enabled) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('NewAiClusterDialog · Thinking 策略提交与错误', () => {
  it('默认提交 payload.ai.thinkingPolicy 为 auto', async () => {
    const user = userEvent.setup();
    openDialog();
    await fillRequired(user);
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    const payload = apiMocks.createResource.mock.calls[0][0] as {
      ai: Record<string, unknown>;
    };
    expect(payload.ai.thinkingPolicy).toBe('auto');
  });

  it.each(['always', 'never'] as const)('切换策略后按所选值提交：%s', async (policy) => {
    const user = userEvent.setup();
    openDialog();
    await fillRequired(user, policy);
    expect(policySelect().value).toBe(policy);
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    const payload = apiMocks.createResource.mock.calls[0][0] as {
      ai: Record<string, unknown>;
    };
    expect(payload.ai.thinkingPolicy).toBe(policy);
  });

  it('服务端 ai.thinkingPolicy 字段错误显示在字段下方并保留选择', async () => {
    const user = userEvent.setup();
    apiMocks.createResource.mockRejectedValueOnce(
      new ApiError({
        message: '参数错误',
        status: 422,
        fieldErrors: [{ path: 'ai.thinkingPolicy', message: '未知的 thinking 策略' }],
      }),
    );
    openDialog();
    await fillRequired(user, 'never');
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    const message = await screen.findByText('未知的 thinking 策略');
    expect(message).toHaveAttribute('role', 'alert');
    const select = policySelect();
    expect(select.value).toBe('never');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
