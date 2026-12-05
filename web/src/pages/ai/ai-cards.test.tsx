import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { readMemoryDraft } from '@/lib/editor-draft';
import { AiActionCard } from './ai-action-card';
import { AiNewResourceCard } from './ai-new-resource-card';
import { AiProposalCard } from './ai-proposal-card';
import { useAiActions } from './use-ai-actions';
import type { AiAction, AiNewResource, ChatMessage } from './ai-model';

const apiMocks = vi.hoisted(() => ({
  createResource: vi.fn(),
  updateResource: vi.fn(),
  resource: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

const copyMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/lib/copy', () => ({ copyText: copyMock }));

function message(partial: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    role: 'assistant',
    content: '回复',
    createdAt: 0,
    task: 'chat',
    actions: [],
    steps: [],
    ...partial,
  };
}

function updateAction(partial: Partial<AiAction> = {}): AiAction {
  return {
    id: 'a1',
    type: 'update',
    name: '演示规则',
    kind: 'rules',
    ruleType: 'proxy',
    resourceId: 5,
    revision: 3,
    summary: '更新规则',
    content: 'new-content',
    ...partial,
  };
}

function createAction(partial: Partial<AiAction> = {}): AiAction {
  return {
    id: 'a2',
    type: 'create',
    name: '新规则',
    slug: 'new-rules',
    kind: 'rules',
    ruleType: 'proxy',
    summary: '生成规则',
    content: 'payload',
    interval: 3600,
    ...partial,
  };
}

function ActionHarness({ initial, action }: { initial: ChatMessage; action: AiAction }) {
  const [current, setCurrent] = useState(initial);
  const actions = useAiActions({
    updateMessage: (_id, updater) => setCurrent((value) => updater(value)),
  });
  return (
    <AiActionCard messageId={current.id} message={current} action={action} actions={actions} />
  );
}

function NewResourceHarness({
  initial,
  resource = {
    name: '新 TVBox 源',
    slug: 'new-tvbox',
    kind: 'tvbox_json',
    content: '{"sites":[]}',
  },
}: {
  initial: ChatMessage;
  resource?: AiNewResource;
}) {
  const [current, setCurrent] = useState(initial);
  const actions = useAiActions({
    updateMessage: (_id, updater) => setCurrent((value) => updater(value)),
  });
  return (
    <AiNewResourceCard
      messageId={current.id}
      message={current}
      resource={resource}
      actions={actions}
    />
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

beforeEach(() => {
  vi.clearAllMocks();
  copyMock.mockResolvedValue({ ok: true });
  localStorage.clear();
  sessionStorage.clear();
});

describe('AI proposal card', () => {
  it('previews and copies content without persisting anything', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <AiProposalCard proposal={{ summary: '一份配置', content: 'line1\nline2' }} />,
    );
    expect(screen.getByTestId('card-ai-proposal')).toBeInTheDocument();
    expect(screen.getByText('一份配置')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /应用到编辑器/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '预览内容' }));
    expect(screen.getByTestId('ai-preview')).toHaveTextContent('line1');
    await user.click(screen.getByRole('button', { name: '复制内容' }));
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith('line1\nline2'));
    expect(toastMocks.success).toHaveBeenCalledWith('内容已复制');
    expect(localStorage.length).toBe(0);
  });
});

describe('AI action cards', () => {
  it('applies an update to the editor as a memory draft without writing', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <ActionHarness initial={message()} action={updateAction()} />
        <LocationProbe />
      </>,
      { route: '/ai' },
    );
    await user.click(screen.getByRole('button', { name: '应用到编辑器' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/r/5');
    expect(readMemoryDraft(5)).toMatchObject({ content: 'new-content', autoApply: true });
    expect(apiMocks.updateResource).not.toHaveBeenCalled();
  });
});

describe('AI action cards · 保存修改', () => {
  it('saves an update with required name + content; revision goes through If-Match', async () => {
    const user = userEvent.setup();
    apiMocks.updateResource.mockResolvedValue({ resource: { id: 5 }, warnings: [] });
    renderWithProviders(<ActionHarness initial={message()} action={updateAction()} />);
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(apiMocks.updateResource).toHaveBeenCalledWith(
        5,
        { name: '演示规则', content: 'new-content' },
        3,
      ),
    );
    expect(apiMocks.resource).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
    expect(toastMocks.success).toHaveBeenCalledWith('修改已保存');
  });

  it('falls back to the resource detail when the proposal lacks name/revision', async () => {
    const user = userEvent.setup();
    apiMocks.resource.mockResolvedValue({
      data: { id: 5, name: '服务端资源名', revision: 7, content: 'old' },
    });
    apiMocks.updateResource.mockResolvedValue({ resource: { id: 5 }, warnings: [] });
    renderWithProviders(
      <ActionHarness
        initial={message()}
        action={updateAction({ name: undefined, revision: undefined })}
      />,
    );
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(apiMocks.updateResource).toHaveBeenCalledWith(
        5,
        { name: '服务端资源名', content: 'new-content' },
        7,
      ),
    );
  });

  it('shows a conflict message when saving against a stale revision', async () => {
    const user = userEvent.setup();
    apiMocks.updateResource.mockRejectedValue(new ApiError({ message: 'conflict', status: 412 }));
    renderWithProviders(<ActionHarness initial={message()} action={updateAction()} />);
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(
      await screen.findByText('该资源已在其他地方被修改，请刷新后重新生成提案'),
    ).toBeInTheDocument();
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('AI action cards · 新建资源', () => {
  it('creates a resource through the explicit create action only', async () => {
    const user = userEvent.setup();
    apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 9 }, warnings: [] } });
    renderWithProviders(<ActionHarness initial={message()} action={createAction()} />);
    expect(apiMocks.createResource).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '创建资源' }));
    await waitFor(() =>
      expect(apiMocks.createResource).toHaveBeenCalledWith({
        name: '新规则',
        slug: 'new-rules',
        kind: 'rules',
        ruleType: 'proxy',
        interval: 3600,
        description: '由 AI 生成',
        content: 'payload',
        enabled: true,
      }),
    );
    expect(await screen.findByRole('button', { name: '已创建' })).toBeDisabled();
  });

  it('omits empty ruleType when the create action proposes a non-rule resource', async () => {
    const user = userEvent.setup();
    apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 10 }, warnings: [] } });
    renderWithProviders(
      <ActionHarness
        initial={message()}
        action={createAction({
          name: '新 TVBox 源',
          slug: 'new-tvbox',
          kind: 'tvbox_json',
          ruleType: '',
          content: '{"sites":[]}',
          interval: 86400,
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: '创建资源' }));
    await waitFor(() =>
      expect(apiMocks.createResource).toHaveBeenCalledWith({
        name: '新 TVBox 源',
        slug: 'new-tvbox',
        kind: 'tvbox_json',
        interval: 86400,
        description: '由 AI 生成',
        content: '{"sites":[]}',
        enabled: true,
      }),
    );
  });
});

describe('AI new resource card', () => {
  it('creates the proposed resource after confirmation', async () => {
    const user = userEvent.setup();
    apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 11 }, warnings: [] } });
    renderWithProviders(<NewResourceHarness initial={message()} />);
    expect(apiMocks.createResource).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '创建资源' }));
    await waitFor(() =>
      expect(apiMocks.createResource).toHaveBeenCalledWith({
        name: '新 TVBox 源',
        slug: 'new-tvbox',
        kind: 'tvbox_json',
        interval: 86400,
        description: '由 AI 生成',
        content: '{"sites":[]}',
        enabled: true,
      }),
    );
    expect(await screen.findByRole('button', { name: '已创建' })).toBeDisabled();
  });

  it('omits empty ruleType from non-rule proposals (server returns ruleType: "")', async () => {
    const user = userEvent.setup();
    apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 12 }, warnings: [] } });
    renderWithProviders(
      <NewResourceHarness
        initial={message()}
        resource={{
          name: '新 TVBox 源',
          slug: 'new-tvbox',
          kind: 'tvbox_json',
          ruleType: '',
          behavior: 'classical',
          format: 'text',
          content: '{"sites":[]}',
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: '创建资源' }));
    await waitFor(() =>
      expect(apiMocks.createResource).toHaveBeenCalledWith({
        name: '新 TVBox 源',
        slug: 'new-tvbox',
        kind: 'tvbox_json',
        interval: 86400,
        description: '由 AI 生成',
        content: '{"sites":[]}',
        enabled: true,
      }),
    );
  });
});
