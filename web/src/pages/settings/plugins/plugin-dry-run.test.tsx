import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { PluginsSection } from './plugins-section';
import { PluginDryRunPanel } from './plugin-dry-run-panel';
import { makePluginDetail, makePluginDetailResponse } from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({ testPlugin: vi.fn(), plugin: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  dismissAll: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: (props: {
    value: string;
    diff?: string;
    language?: string;
    readOnly?: boolean;
    ariaLabel?: string;
  }) => (
    <div
      data-testid="mock-code-editor"
      data-language={props.language ?? ''}
      data-diff={props.diff ?? ''}
      data-readonly={String(Boolean(props.readOnly))}
      aria-label={props.ariaLabel}
    >
      {props.value}
    </div>
  ),
}));

function renderPanel(onNotFound?: () => void) {
  const spy = onNotFound ?? vi.fn();
  return {
    ...renderWithProviders(<PluginDryRunPanel pluginId="demo-plugin" onNotFound={spy} />, {
      route: '/settings?section=plugins&plugin=demo-plugin',
    }),
    onNotFound: spy,
  };
}

function okResponse(data: {
  output?: string;
  inputBytes?: number;
  outputBytes?: number;
  durationMs?: number;
}) {
  return {
    data: {
      ok: true,
      output: data.output ?? '',
      inputBytes: data.inputBytes ?? 0,
      outputBytes: data.outputBytes ?? 0,
      durationMs: data.durationMs ?? 0,
    },
  };
}

function setContent(value: string) {
  fireEvent.change(screen.getByTestId('field-dryrun-content'), { target: { value } });
}

async function chooseOption(
  user: ReturnType<typeof userEvent.setup>,
  comboboxName: string,
  optionName: string,
) {
  await user.click(screen.getByRole('combobox', { name: comboboxName }));
  await user.click(await screen.findByRole('option', { name: optionName }));
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.plugin.mockResolvedValue(
    makePluginDetailResponse(makePluginDetail({ boundCount: 1, bindings: [] })),
  );
});

describe('试运行：默认值与请求契约', () => {
  it('默认 proxy-list + text/plain，只读规则类型，只发送三键并展示差异与统计', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockResolvedValue(
      okResponse({ output: 'hello\nnew', inputBytes: 5, outputBytes: 9, durationMs: 12 }),
    );
    renderPanel();
    expect(screen.getByTestId('panel-plugin-dryrun')).toHaveTextContent('不影响公开输出');
    expect(screen.getByRole('combobox', { name: '输出格式' })).toHaveTextContent('代理规则 · 文本');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('纯文本');
    expect(screen.getByText('默认纯文本，可选 YAML')).toBeInTheDocument();
    const ruleType = screen.getByTestId('plugin-dryrun-rule-type');
    expect(ruleType).toHaveTextContent('规则类型：');
    expect(ruleType).toHaveTextContent('代理规则（proxy）');
    expect(ruleType).toHaveTextContent('由输出格式推导');
    expect(within(ruleType).queryByRole('textbox')).toBeNull();
    expect(within(ruleType).queryByRole('combobox')).toBeNull();
    expect(screen.getByText('填写样例后运行；结果只在本页显示。')).toBeInTheDocument();

    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    await waitFor(() => expect(apiMocks.testPlugin).toHaveBeenCalledTimes(1));
    const [id, body] = apiMocks.testPlugin.mock.calls[0];
    expect(id).toBe('demo-plugin');
    expect(Object.keys(body).sort()).toEqual(['content', 'contentType', 'format']);
    expect(body).toEqual({ content: 'hello', contentType: 'text/plain', format: 'proxy-list' });
    expect(body).not.toHaveProperty('ruleType');

    expect(await screen.findByTestId('plugin-dryrun-change')).toHaveTextContent('有变化');
    expect(screen.getByText('输入 5 B')).toHaveAttribute('title', '5 字节');
    expect(screen.getByText('输出 9 B')).toHaveAttribute('title', '9 字节');
    expect(screen.getByText('耗时 12 ms')).toHaveAttribute('title', '12 ms');
    const tabs = screen.getByRole('tablist', { name: '试运行结果视图' });
    expect(within(tabs).getByRole('tab', { name: '差异' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByText('删除行带 −，新增行带 +')).toBeInTheDocument();
    const diffWrap = screen.getByTestId('plugin-dryrun-diff');
    const diffEditor = within(diffWrap).getByTestId('mock-code-editor');
    expect(diffEditor).toHaveAttribute('data-diff', 'hello');
    expect(diffEditor.textContent).toBe('hello\nnew');
    expect(diffEditor).toHaveAttribute('data-language', 'text');
    expect(diffEditor).toHaveAttribute('data-readonly', 'true');
    expect(diffEditor).toHaveAttribute('aria-label', '试运行差异（只读）');

    await user.click(screen.getByRole('tab', { name: '输出' }));
    const outputWrap = await screen.findByTestId('plugin-dryrun-output');
    const outputEditor = within(outputWrap).getByTestId('mock-code-editor');
    expect(outputEditor.textContent).toBe('hello\nnew');
    expect(outputEditor).toHaveAttribute('aria-label', '试运行输出（只读）');
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});

describe('试运行：默认值与请求契约（2）', () => {
  it('空内容合法，仍发送 content: ""；无变化默认输出 tab', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockResolvedValue(
      okResponse({ output: '', inputBytes: 0, outputBytes: 0, durationMs: 0 }),
    );
    renderPanel();
    await user.click(screen.getByTestId('action-run-dryrun'));
    await waitFor(() => expect(apiMocks.testPlugin).toHaveBeenCalled());
    expect(apiMocks.testPlugin.mock.calls[0][1]).toEqual({
      content: '',
      contentType: 'text/plain',
      format: 'proxy-list',
    });
    expect(await screen.findByTestId('plugin-dryrun-change')).toHaveTextContent('无变化');
    expect(screen.getByText('输出 0 B')).toBeInTheDocument();
    expect(screen.getByText('耗时 0 ms')).toHaveAttribute('title', '0 ms');
    expect(screen.getByTestId('plugin-dryrun-output')).toBeInTheDocument();
    expect(screen.queryByTestId('plugin-dryrun-diff')).toBeNull();
    await user.click(screen.getByRole('tab', { name: '差异' }));
    expect(screen.getByText('输出与输入相同。')).toBeInTheDocument();
  });

  it('256 KiB 字节预检：262144 可运行，262145 本地报错并禁用', async () => {
    renderPanel();
    const textarea = screen.getByTestId('field-dryrun-content');
    fireEvent.change(textarea, { target: { value: 'a'.repeat(262144) } });
    expect(screen.getByText('256 KB / 256 KiB')).toBeInTheDocument();
    expect(screen.queryByText('样例内容超过 256 KiB 上限')).toBeNull();
    expect(screen.getByTestId('action-run-dryrun')).toBeEnabled();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(262145) } });
    expect(screen.getByText('样例内容超过 256 KiB 上限')).toBeInTheDocument();
    expect(screen.getByTestId('action-run-dryrun')).toBeDisabled();
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('试运行：格式/内容类型联动', () => {
  it('内容类型选项随格式限定，切换格式保持或回落默认，规则类型只读更新', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('combobox', { name: '内容类型' }));
    expect(await screen.findByRole('option', { name: '纯文本' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'YAML' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'YAML' }));
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('YAML');

    await chooseOption(user, '输出格式', '代理规则 · sing-box');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('JSON');
    expect(screen.getByText('由输出格式决定')).toBeInTheDocument();
    expect(screen.getByTestId('plugin-dryrun-rule-type')).toHaveTextContent('代理规则（proxy）');
    await user.click(screen.getByRole('combobox', { name: '内容类型' }));
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'JSON' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await chooseOption(user, '输出格式', '代理规则 · AdGuard');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('纯文本');
    await user.click(screen.getByRole('combobox', { name: '内容类型' }));
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: '纯文本' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await chooseOption(user, '输出格式', '书源净化 · Legado');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('JSON');
    expect(screen.getByTestId('plugin-dryrun-rule-type')).toHaveTextContent(
      '书源净化（replacerule）',
    );
    await chooseOption(user, '输出格式', '书源目录 · Legado');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('JSON');
    expect(screen.getByTestId('plugin-dryrun-rule-type')).toHaveTextContent('书源目录（tocrule）');
    await chooseOption(user, '输出格式', '代理规则 · 文本');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveTextContent('纯文本');
  });

  it('修改表单清空旧结果与错误摘要', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockResolvedValue(
      okResponse({ output: 'changed', inputBytes: 5, outputBytes: 7, durationMs: 1 }),
    );
    renderPanel();
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByTestId('plugin-dryrun-change')).toBeInTheDocument();
    setContent('hello2');
    expect(screen.queryByTestId('plugin-dryrun-change')).toBeNull();
    expect(screen.getByText('填写样例后运行；结果只在本页显示。')).toBeInTheDocument();
  });
});

describe('试运行：错误与安全展示', () => {
  it('422 fieldErrors 映射中文标签、摘要聚焦、字段关联并清空旧结果', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin
      .mockResolvedValueOnce(
        okResponse({ output: 'x', inputBytes: 5, outputBytes: 1, durationMs: 1 }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          message: '参数校验失败',
          status: 422,
          code: 'validation_failed',
          fieldErrors: [
            { path: 'body.content', message: '内容无效' },
            { path: 'body.contentType', message: '类型不匹配' },
            { path: 'body.format', message: '格式无效' },
            { path: 'body.unknown', message: '未知字段' },
          ],
        }),
      );
    renderPanel();
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByTestId('plugin-dryrun-change')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByText('请修正以下 4 项')).toBeInTheDocument();
    const panel = screen.getByTestId('panel-plugin-dryrun');
    expect(panel).toHaveTextContent('样例内容：内容无效');
    expect(panel).toHaveTextContent('内容类型：类型不匹配');
    expect(panel).toHaveTextContent('输出格式：格式无效');
    expect(panel).toHaveTextContent('其他参数：未知字段');
    expect(panel.textContent).not.toContain('body.');
    expect(screen.getByText('请修正以下 4 项').closest('[role="alert"]')).toHaveFocus();
    expect(document.getElementById('plugin-dryrun-content-error')).toHaveTextContent('内容无效');
    expect(document.getElementById('plugin-dryrun-content-type-error')).toHaveTextContent(
      '类型不匹配',
    );
    expect(document.getElementById('plugin-dryrun-format-error')).toHaveTextContent('格式无效');
    expect(screen.getByRole('combobox', { name: '内容类型' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('combobox', { name: '输出格式' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByTestId('field-dryrun-content')).toHaveValue('hello');
    expect(screen.queryByTestId('plugin-dryrun-change')).toBeNull();
  });
});

describe('试运行：错误与安全展示（2）', () => {
  it.each([
    [
      '413',
      new ApiError({ message: '过大', status: 413, code: 'payload_too_large' }),
      '样例内容超过 256 KiB 上限',
    ],
    [
      '415',
      new ApiError({ message: '类型错误', status: 415, code: 'unsupported_media_type' }),
      '仅支持 JSON 请求',
    ],
    [
      '429',
      new ApiError({ message: '频繁', status: 429, code: 'rate_limited', retryAfterSeconds: 4 }),
      '操作过于频繁，请 4 秒后重试',
    ],
  ])('请求错误 %s 显示固定文案并保留表单', async (_name, error, expected) => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockRejectedValue(error);
    renderPanel();
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.getByTestId('field-dryrun-content')).toHaveValue('hello');
    expect(screen.queryByText('填写样例后运行；结果只在本页显示。')).toBeNull();
  });

  it('404 显示固定文案并触发详情刷新', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockRejectedValue(
      new ApiError({ message: '不存在', status: 404, code: 'plugin_not_found' }),
    );
    const { onNotFound } = renderPanel();
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByText('插件不存在，可能在其他页面删除')).toBeInTheDocument();
    expect(onNotFound).toHaveBeenCalled();
  });
});

describe('试运行：错误与安全展示（3）', () => {
  it('ok:false 显示安全中文类别与输入/耗时，不泄漏原始枚举', async () => {
    const user = userEvent.setup();
    apiMocks.testPlugin.mockResolvedValue({
      data: { ok: false, errorCategory: 'timeout', inputBytes: 5, durationMs: 2000 },
    });
    renderPanel();
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    const block = await screen.findByTestId('plugin-dryrun-error');
    expect(block).toHaveAttribute('role', 'alert');
    expect(block).toHaveTextContent('试运行失败：执行超时');
    expect(block).toHaveTextContent('输入 5 B · 耗时 2000 ms');
    expect(block.textContent).not.toContain('timeout');
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('试运行：错误与安全展示（4）', () => {
  it('运行中禁用防重复并显示状态；不改写详情缓存或最近错误', async () => {
    const user = userEvent.setup();
    let resolveTest!: (value: unknown) => void;
    apiMocks.testPlugin.mockReturnValue(
      new Promise((resolve) => {
        resolveTest = resolve;
      }),
    );
    const detail = makePluginDetail({
      enabled: false,
      autoDisabled: false,
      boundCount: 1,
      lastError: { category: 'timeout', at: '2026-01-02T09:30:00.000Z' },
      bindings: [],
    });
    apiMocks.plugin.mockResolvedValue(makePluginDetailResponse(detail));
    const { queryClient } = renderWithProviders(<PluginsSection />, {
      route: '/settings?section=plugins&plugin=demo-plugin',
    });
    expect(await screen.findByTestId('plugin-last-error')).toHaveTextContent('最近错误：执行超时');
    const cachedBefore = queryClient.getQueryData(queryKeys.plugin('demo-plugin'));
    setContent('hello');
    await user.click(screen.getByTestId('action-run-dryrun'));
    await waitFor(() => expect(apiMocks.testPlugin).toHaveBeenCalled());
    expect(screen.getByTestId('action-run-dryrun')).toBeDisabled();
    expect(screen.getByTestId('action-run-dryrun')).toHaveTextContent('运行中');
    expect(screen.getByText('正在运行试运行…')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(apiMocks.testPlugin).toHaveBeenCalledTimes(1);
    resolveTest({
      data: { ok: false, errorCategory: 'busy', inputBytes: 5, durationMs: 15 },
    });
    expect(await screen.findByText('试运行失败：并发繁忙')).toBeInTheDocument();
    expect(apiMocks.plugin).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(queryKeys.plugin('demo-plugin'))).toBe(cachedBefore);
    expect(screen.queryByTestId('plugin-auto-disabled-banner')).toBeNull();
    expect(screen.getByTestId('plugin-last-error')).toHaveTextContent('最近错误：执行超时');
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});

describe('试运行：预览截断', () => {
  it('输入/输出超 64 KiB：截断提示、预览不渲染全文、完整有变化但预览相同提示', async () => {
    const user = userEvent.setup();
    const content = `${'a'.repeat(65536)}X`;
    const output = `${'a'.repeat(65536)}Y`;
    apiMocks.testPlugin.mockResolvedValue(
      okResponse({ output, inputBytes: 65537, outputBytes: 65537, durationMs: 5 }),
    );
    renderPanel();
    setContent(content);
    await user.click(screen.getByTestId('action-run-dryrun'));
    const note = await screen.findByTestId('plugin-dryrun-truncation');
    expect(note).toHaveTextContent('内容较大，仅预览前 64 KiB / 400 行');
    expect(note).toHaveTextContent('完整输入 64.0 KB、输出 64.0 KB');
    expect(screen.getByTestId('plugin-dryrun-change')).toHaveTextContent('有变化');
    expect(screen.getByText(/差异位于预览范围之后；完整输出/)).toBeInTheDocument();
    expect(screen.queryByTestId('plugin-dryrun-diff')).toBeNull();
    await user.click(screen.getByRole('tab', { name: '输出' }));
    const outputEditor = within(await screen.findByTestId('plugin-dryrun-output')).getByTestId(
      'mock-code-editor',
    );
    expect(outputEditor.textContent).toHaveLength(65536);
    expect(outputEditor.textContent).not.toContain('Y');
    const resultText = screen.getByTestId('plugin-dryrun-result').textContent ?? '';
    expect(resultText).not.toContain(content);
    expect(resultText).not.toContain(output);
  });
});

describe('试运行：预览截断（2）', () => {
  it('超过 400 行预览截断到 400 行；输出预览可渲染被截断的大内容', async () => {
    const user = userEvent.setup();
    const lines = Array.from({ length: 401 }, (_, index) => `line-${index}`).join('\n');
    apiMocks.testPlugin
      .mockResolvedValueOnce(
        okResponse({
          output: lines,
          inputBytes: lines.length,
          outputBytes: lines.length,
          durationMs: 3,
        }),
      )
      .mockResolvedValueOnce(
        okResponse({
          output: 'b'.repeat(70000),
          inputBytes: 5,
          outputBytes: 70000,
          durationMs: 7,
        }),
      );
    renderPanel();
    setContent(lines);
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByTestId('plugin-dryrun-truncation')).toBeInTheDocument();
    const outputEditor = within(screen.getByTestId('plugin-dryrun-output')).getByTestId(
      'mock-code-editor',
    );
    const previewLines = outputEditor.textContent?.split('\n') ?? [];
    expect(previewLines).toHaveLength(400);
    expect(previewLines.at(-1)).toBe('line-399');
    expect(outputEditor.textContent).not.toContain('line-400');

    setContent('small');
    await user.click(screen.getByTestId('action-run-dryrun'));
    expect(await screen.findByTestId('plugin-dryrun-change')).toHaveTextContent('有变化');
    const diffEditor = within(await screen.findByTestId('plugin-dryrun-diff')).getByTestId(
      'mock-code-editor',
    );
    expect(diffEditor).toHaveAttribute('data-diff', 'small');
    expect(diffEditor.textContent).toHaveLength(65536);
    expect(screen.getByTestId('plugin-dryrun-result').textContent).not.toContain('b'.repeat(70000));
  });
});
