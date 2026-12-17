import * as React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import type * as EditorUtils from './editor-utils';
import { useEditorContentActions } from './hooks/use-editor-content-actions';
import { EditorToolbar, type EditorToolbarProps } from './editor-toolbar';
import { EditorWorkspace } from './editor-workspace';
import { OpmlEditor } from './opml-editor';
import { OpmlPreviewDialog } from './opml-preview-dialog';
import { emptyOpml, opmlToXml, serializeOpml, type OpmlDoc } from './opml-content';

const downloadMocks = vi.hoisted(() => ({ downloadText: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/pages/resources/editor/editor-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof EditorUtils>();
  return { ...actual, downloadText: downloadMocks.downloadText };
});
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: ({ value, ariaLabel }: { value: string; ariaLabel?: string }) => (
    <pre data-testid="opml-preview-code" aria-label={ariaLabel}>
      {value}
    </pre>
  ),
}));

const IMPORT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>导入清单</title></head>
  <body>
    <outline text="科技"><outline text="A &amp; B" xmlUrl="https://a.example/feed" htmlUrl="https://a.example"/></outline>
    <outline text="重复" xmlUrl="https://a.example/feed"/>
    <outline text="C" xmlUrl="https://c.example/feed"/>
  </body>
</opml>`;

function resource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 1,
    slug: 'opml-demo',
    name: '演示清单',
    kind: 'opml',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    content: '',
    ...overrides,
  };
}

function renderActions(initial: string, overrides: Partial<ResourceView> = {}) {
  const target = resource(overrides);
  return renderHook(() => {
    const [content, setContent] = React.useState(initial);
    const actions = useEditorContentActions({ resource: target, content, setContent });
    return { content, setContent, actions };
  });
}

function toolbarProps(overrides: Partial<EditorToolbarProps> = {}): EditorToolbarProps {
  return {
    resource: resource(),
    content: serializeOpml(emptyOpml('清单')),
    canFormat: false,
    onValidate: vi.fn(),
    onFormat: vi.fn(),
    onImport: vi.fn(),
    onDownload: vi.fn(),
    onOpenVersions: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides,
  };
}

function selectFile(container: HTMLElement, file: File) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
}

beforeEach(() => {
  downloadMocks.downloadText.mockReturnValue(true);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('OPML 导入（useEditorContentActions）', () => {
  it('导入 XML 写入规范 JSON、提示未保存与去重，不自动保存或外联', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { result } = renderActions('{"version":1,"title":"旧","feeds":[]}');
    act(() => result.current.actions.importContent(IMPORT_XML));
    const parsed = JSON.parse(result.current.content) as OpmlDoc;
    expect(parsed).toEqual({
      version: 1,
      title: '导入清单',
      feeds: [
        {
          title: 'A & B',
          xmlUrl: 'https://a.example/feed',
          htmlUrl: 'https://a.example',
          category: '科技',
        },
        { title: 'C', xmlUrl: 'https://c.example/feed' },
      ],
    });
    expect(result.current.content).toBe(serializeOpml(parsed));
    expect(result.current.content).not.toContain('<opml');
    expect(result.current.actions.importErrors).toEqual([]);
    expect(toastMocks.success).toHaveBeenCalledWith(
      '导入完成',
      '内容尚未保存；跳过 1 条重复 Feed，保留首次出现',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('导入 content JSON 同样归一且无重复时不追加去重说明', () => {
    const { result } = renderActions('');
    const json = JSON.stringify({
      version: 1,
      title: 'JSON 清单',
      feeds: [{ title: ' A ', xmlUrl: ' https://a.example/feed ', htmlUrl: ' ' }],
    });
    act(() => result.current.actions.importContent(json));
    expect(JSON.parse(result.current.content)).toEqual({
      version: 1,
      title: 'JSON 清单',
      feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed' }],
    });
    expect(toastMocks.success).toHaveBeenCalledWith('导入完成', '内容尚未保存');
  });
});

describe('OPML 导入失败与兼容（useEditorContentActions）', () => {
  it('导入失败保持原内容、不弹成功提示并记录固定错误，可关闭或随内容变化清除', () => {
    const initial = '{"version":1,"title":"原","feeds":[]}';
    const { result } = renderActions(initial);
    act(() => result.current.actions.importContent('<!DOCTYPE opml><opml/>'));
    expect(result.current.content).toBe(initial);
    expect(result.current.actions.importErrors).toEqual(['文件包含 DTD 或 ENTITY，无法导入']);
    expect(toastMocks.success).not.toHaveBeenCalled();
    act(() => result.current.actions.clearImportErrors());
    expect(result.current.actions.importErrors).toEqual([]);
    act(() => result.current.actions.importContent('<opml><body>'));
    expect(result.current.actions.importErrors).toEqual(['无法解析 OPML XML，请检查文件格式']);
    act(() => result.current.setContent('{"version":1,"title":"新","feeds":[]}'));
    expect(result.current.actions.importErrors).toEqual([]);
  });

  it('读取错误回调写入错误块，下一次成功导入清除错误', () => {
    const { result } = renderActions('');
    act(() => result.current.actions.reportImportError('文件超过 4 MB，请先在本地精简后再导入'));
    expect(result.current.actions.importErrors).toEqual(['文件超过 4 MB，请先在本地精简后再导入']);
    act(() => result.current.actions.importContent(IMPORT_XML));
    expect(result.current.actions.importErrors).toEqual([]);
    expect(result.current.content).toContain('导入清单');
  });

  it('非 OPML 资源导入保持原样写入行为', () => {
    const { result } = renderActions('', { kind: 'raw', slug: 'demo.txt' });
    act(() => result.current.actions.importContent('<opml><body/></opml>'));
    expect(result.current.content).toBe('<opml><body/></opml>');
    expect(result.current.actions.importErrors).toEqual([]);
    expect(toastMocks.success).toHaveBeenCalledWith('已导入到编辑器', '内容尚未保存');
  });
});

describe('OPML 下载（useEditorContentActions）', () => {
  it('导出 OPML 2.0 XML：MIME、.opml 文件名与开始下载提示', () => {
    const doc: OpmlDoc = {
      version: 1,
      title: '导出清单',
      feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed', category: '科技' }],
    };
    const { result } = renderActions(serializeOpml(doc));
    act(() => result.current.actions.download());
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'opml-demo.opml',
      opmlToXml(doc),
      'application/xml',
    );
    expect(toastMocks.success).toHaveBeenCalledWith('开始下载');
  });

  it('空 OPML 仍导出合法 XML；无 slug/name 回退 subscriptions.opml', () => {
    const { result } = renderActions('', { slug: '', name: '' });
    act(() => result.current.actions.download());
    const [filename, xml, mime] = downloadMocks.downloadText.mock.calls[0] as string[];
    expect(filename).toBe('subscriptions.opml');
    expect(mime).toBe('application/xml');
    expect(xml).toContain('<title>订阅清单</title>');
    expect(xml.endsWith('</opml>\n')).toBe(true);
  });

  it('当前内容无法解析为 OPML 时阻止下载并提示，下载不支持时给出固定错误', () => {
    const broken = renderActions('{broken');
    act(() => broken.result.current.actions.download());
    expect(downloadMocks.downloadText).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith(
      '无法下载',
      'OPML 内容无法解析，先修正或恢复版本',
    );
    downloadMocks.downloadText.mockReturnValue(false);
    const valid = renderActions(serializeOpml(emptyOpml('清单')));
    act(() => valid.result.current.actions.download());
    expect(toastMocks.error).toHaveBeenCalledWith('浏览器不支持下载');
  });

  it('其他资源类型下载内容与扩展名不变', () => {
    const { result } = renderActions('plain content', { kind: 'raw', slug: 'demo' });
    act(() => result.current.actions.download());
    expect(downloadMocks.downloadText).toHaveBeenCalledWith('demo.txt', 'plain content');
    expect(toastMocks.success).toHaveBeenCalledWith('已开始下载');
  });
});

describe('导入错误块（OpmlEditor）', () => {
  const errors = Array.from({ length: 10 }, (_, index) => `第 ${index + 1} 条原因`);

  it('显示前 8 条与剩余条数，自动聚焦并可关闭', () => {
    const onDismiss = vi.fn();
    render(
      <OpmlEditor
        doc={emptyOpml('清单')}
        issues={[]}
        importErrors={errors}
        onDismissImportError={onDismiss}
        onChange={vi.fn()}
      />,
    );
    const alert = screen.getByTestId('opml-import-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveAttribute('tabindex', '-1');
    expect(alert.className).toContain('border-danger');
    expect(alert.className).toContain('bg-danger');
    expect(alert).toHaveFocus();
    expect(alert).toHaveTextContent('第 1 条原因');
    expect(alert).toHaveTextContent('第 9 条原因');
    expect(alert).not.toHaveTextContent('第 10 条原因');
    expect(alert).toHaveTextContent('另有 1 条…');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('无导入错误时不渲染错误块，服务端 contentError 保持可用', () => {
    render(
      <OpmlEditor
        doc={emptyOpml('清单')}
        issues={[]}
        contentError="至少保留 1 个 Feed；现有清单不能清空。"
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('opml-import-error')).toBeNull();
    expect(screen.getByTestId('opml-content-error')).toHaveTextContent('至少保留 1 个 Feed');
  });
});

function OpmlActionsHarness({ target, initial }: { target: ResourceView; initial: string }) {
  const [content, setContent] = React.useState(initial);
  const actions = useEditorContentActions({ resource: target, content, setContent });
  return (
    <>
      <EditorToolbar
        {...toolbarProps({
          resource: target,
          content,
          onValidate: actions.validate,
          onFormat: actions.format,
          onImport: actions.importContent,
          onImportError: actions.reportImportError,
          onDownload: actions.download,
        })}
      />
      <EditorWorkspace
        resource={target}
        content={content}
        setContent={setContent}
        stats={{ lines: 1, bytes: 1, entries: 0 }}
        importErrors={actions.importErrors}
        onDismissImportError={actions.clearImportErrors}
        onOpenVersions={vi.fn()}
        onSave={vi.fn()}
      />
    </>
  );
}

describe('OPML 编辑器导入错误集成', () => {
  it('工具栏导入失败在 editor-opml 顶部内联报错并聚焦，内容变化后清除', async () => {
    const view = render(
      <MemoryRouter initialEntries={['/r/1']}>
        <OpmlActionsHarness target={resource()} initial={serializeOpml(emptyOpml('清单'))} />
      </MemoryRouter>,
    );
    const bad = {
      size: 20,
      text: () => Promise.resolve('<!DOCTYPE opml><opml/>'),
    } as unknown as File;
    selectFile(view.container, bad);
    const alert = await screen.findByTestId('opml-import-error');
    expect(screen.getByTestId('editor-opml')).toContainElement(alert);
    expect(alert).toHaveTextContent('文件包含 DTD 或 ENTITY，无法导入');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(toastMocks.success).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('field-opml-title'), { target: { value: '新标题' } });
    await waitFor(() => expect(screen.queryByTestId('opml-import-error')).toBeNull());
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('OPML 工具栏导入/下载交互', () => {
  it('OPML 导入接受 .opml/.xml/.json，按钮说明与下载文件名标题正确', () => {
    const view = render(<EditorToolbar {...toolbarProps()} />);
    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain('.opml');
    expect(input.accept).toContain('.xml');
    expect(input.accept).toContain('.json');
    const importButton = screen.getByTestId('action-import');
    expect(importButton.getAttribute('title')).toContain('OPML XML');
    expect(importButton.getAttribute('title')).toContain('content JSON');
    expect(importButton.getAttribute('aria-label')).toContain('OPML XML');
    const download = screen.getByTestId('action-download');
    expect(download.getAttribute('title')).toBe('下载 opml-demo.opml');
    expect(download.getAttribute('aria-label')).toBe('下载 opml-demo.opml');
  });

  it('读取中按钮 loading 并禁用，完成后回调文本并恢复', async () => {
    let resolveText: (value: string) => void = () => {};
    const file = {
      size: 10,
      text: () =>
        new Promise<string>((resolve) => {
          resolveText = resolve;
        }),
    } as unknown as File;
    const onImport = vi.fn();
    const view = render(<EditorToolbar {...toolbarProps({ onImport })} />);
    selectFile(view.container, file);
    const button = screen.getByTestId('action-import');
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    await act(async () => resolveText(IMPORT_XML));
    await waitFor(() => expect(onImport).toHaveBeenCalledWith(IMPORT_XML));
    expect(button).not.toBeDisabled();
  });

  it('读取超限或失败被捕获并回调错误，不产生未处理 rejection', async () => {
    const onImportError = vi.fn();
    const onImport = vi.fn();
    const big = { size: 5 * 1024 * 1024, text: vi.fn() } as unknown as File;
    const view = render(<EditorToolbar {...toolbarProps({ onImport, onImportError })} />);
    selectFile(view.container, big);
    await waitFor(() =>
      expect(onImportError).toHaveBeenCalledWith('文件超过 4 MB，请先在本地精简后再导入'),
    );
    expect(onImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('action-import')).not.toBeDisabled();
    const failing = {
      size: 10,
      text: () => Promise.reject(new Error('parsererror raw-content')),
    } as unknown as File;
    selectFile(view.container, failing);
    await waitFor(() => expect(onImportError).toHaveBeenCalledWith('文件读取失败，请重试'));
    expect(JSON.stringify(onImportError.mock.calls)).not.toContain('parsererror');
  });
});

describe('OPML 预览弹窗下载', () => {
  const doc: OpmlDoc = {
    version: 1,
    title: '预览清单',
    feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed' }],
  };

  it('使用资源 slug 文件名与共享导出器，按钮为下载 .opml', () => {
    render(
      <OpmlPreviewDialog
        open
        onOpenChange={vi.fn()}
        doc={doc}
        resource={{ slug: 'my-list', name: '清单' }}
      />,
    );
    const button = screen.getByTestId('action-download-opml-preview');
    expect(button).toHaveTextContent('下载 .opml');
    expect(button.getAttribute('title')).toBe('my-list.opml');
    fireEvent.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'my-list.opml',
      opmlToXml(doc, { fallbackTitle: '清单' }),
      'application/xml',
    );
    expect(toastMocks.success).toHaveBeenCalledWith('开始下载');
    expect(screen.getByText('复制 XML')).toBeInTheDocument();
  });

  it('无资源时回退 subscriptions.opml，下载失败给出固定提示', () => {
    downloadMocks.downloadText.mockReturnValue(false);
    render(<OpmlPreviewDialog open onOpenChange={vi.fn()} doc={doc} />);
    const button = screen.getByTestId('action-download-opml-preview');
    expect(button.getAttribute('title')).toBe('subscriptions.opml');
    fireEvent.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'subscriptions.opml',
      opmlToXml(doc),
      'application/xml',
    );
    expect(toastMocks.error).toHaveBeenCalledWith('浏览器不支持下载');
  });
});

describe('OPML 空清单导入与保存口径一致', () => {
  const EMPTY_XML =
    '<?xml version="1.0"?><opml version="2.0"><head><title></title></head><body></body></opml>';

  it('空资源导入空 XML / 空文件 / 空 feeds JSON 均归一为空内容并提示成功', () => {
    for (const raw of [
      '',
      '  \n',
      EMPTY_XML,
      JSON.stringify({ version: 1, title: '空', feeds: [] }),
    ]) {
      const { result } = renderActions('', { content: '' });
      act(() => result.current.actions.importContent(raw));
      expect(result.current.content, raw).toBe('');
      expect(result.current.actions.importErrors, raw).toEqual([]);
      expect(toastMocks.success).toHaveBeenCalledWith('导入完成', '内容尚未保存');
    }
  });

  it('已有非空清单导入空 XML 按清空规则拒绝，内容不变且不弹成功', () => {
    const existing = JSON.stringify({
      version: 1,
      title: '原清单',
      feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed' }],
    });
    const { result } = renderActions(existing, { content: existing });
    act(() => result.current.actions.importContent(EMPTY_XML));
    expect(result.current.content).toBe(existing);
    expect(result.current.actions.importErrors).toEqual(['至少保留 1 个 Feed；现有清单不能清空。']);
    expect(toastMocks.success).not.toHaveBeenCalled();
    act(() => result.current.actions.importContent(''));
    expect(result.current.content).toBe(existing);
    expect(result.current.actions.importErrors).toEqual(['至少保留 1 个 Feed；现有清单不能清空。']);
  });
});
