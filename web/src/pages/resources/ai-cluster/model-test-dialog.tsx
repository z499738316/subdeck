/*
 * 模型卡片「测试连接」结果弹窗（P1a 1a）：受 editor.test.targetIndex 控制。
 * 使用当前草稿与选中模型行（baseUrl/auth/第一个启用密钥/该行端点）；不显示密钥明文；不保存。
 */
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LoadingState } from '@/components/common/loading-state';
import type { ResourceAi } from '@/lib/contracts/generated';
import { AI_MODEL_TYPE_SHORT } from '@/lib/ai-models';
import { clusterBaseHost } from '@/lib/ai-cluster';
import { TestResultSummary } from '../ai-model/test-result-panel';
import { formModelRows } from '../ai-model/form-models';
import type { ClusterRowView } from './row-view';
import { sortKeys } from './key-actions';
import { modelTestDisabledReason } from './model-test-state';
import type { ClusterEditor } from './use-cluster-editor';

interface TestRowView {
  index: number;
  modelLabel: string;
  typeShort: string;
  enabled: boolean;
  effectiveType: string;
  endpointCount: number;
}

/** 兼容卡片行视图（ClusterRowView）与表单行视图（AiModelRowView）。 */
function testRowView(row: ClusterEditor['rows'][number], index: number): TestRowView {
  const raw: Record<string, unknown> = { ...row };
  const effectiveType = String(raw.effectiveType ?? '');
  const endpoints = raw.endpoints as { count?: unknown } | undefined;
  const effectiveEndpoints = raw.effectiveEndpoints;
  const fallbackLabel = String(raw.model ?? '').trim();
  return {
    index,
    modelLabel:
      typeof raw.modelLabel === 'string' && raw.modelLabel
        ? raw.modelLabel
        : fallbackLabel || '未命名模型',
    typeShort:
      typeof raw.typeShort === 'string' && raw.typeShort
        ? raw.typeShort
        : (AI_MODEL_TYPE_SHORT[effectiveType] ?? effectiveType),
    enabled: raw.enabled !== false,
    effectiveType,
    endpointCount:
      typeof endpoints?.count === 'number'
        ? endpoints.count
        : Array.isArray(effectiveEndpoints)
          ? effectiveEndpoints.length
          : 0,
  };
}

function authLabel(editor: ClusterEditor): string {
  return editor.values.auth === 'none' ? '无需鉴权' : '自动';
}

function keyLabel(editor: ClusterEditor): string {
  if (editor.values.auth === 'none') return '密钥：无需密钥';
  const first = sortKeys(editor.keys.data?.items ?? []).find((item) => item.enabled);
  return first ? `密钥：第一个启用（${first.name}）` : '密钥：第一个启用';
}

function interfaceLabel(editor: ClusterEditor): string {
  const host = clusterBaseHost({ baseUrl: editor.values.baseUrl } as ResourceAi);
  return `${host} · 鉴权：${authLabel(editor)} · ${keyLabel(editor)}`;
}

interface EndpointLine {
  key: string;
  label: string;
  method: string;
  path: string;
}

function endpointLines(editor: ClusterEditor, index: number): EndpointLine[] {
  // 端点可选：行端点为空时按有效类型默认端点展示并测试（与保存/网关一致）。
  const rawEndpoints = editor.values.models?.[index]?.endpoints ?? [];
  const endpoints = rawEndpoints.length
    ? rawEndpoints
    : (formModelRows(editor.values)[index]?.effectiveEndpoints ?? []);
  return endpoints.map((endpoint, endpointIndex) => {
    const name = String(endpoint.name ?? '').trim();
    return {
      key: `${endpointIndex}-${name}`,
      label: name || `端点 ${endpointIndex + 1}`,
      method: String(endpoint.method ?? 'POST').toUpperCase(),
      path: String(endpoint.path ?? ''),
    };
  });
}

function endpointsInherited(editor: ClusterEditor, index: number): boolean {
  return !(editor.values.models?.[index]?.endpoints ?? []).length;
}

/** 弹窗打开时评估阻断原因；用户点击按钮时 testing 已为 true，需排除自身。 */
function blockerOf(editor: ClusterEditor, row: TestRowView): string | undefined {
  const disabledView = {
    index: row.index,
    effectiveType: row.effectiveType,
    endpoints: { count: row.endpointCount },
  } as ClusterRowView;
  return modelTestDisabledReason(
    { ...editor, test: { ...editor.test, testing: false } },
    disabledView,
  );
}

type FixTarget = 'basic' | 'model' | null;

function fixTargetOf(reason: string | undefined): FixTarget {
  if (!reason) return null;
  if (reason.includes('视频') || reason.includes('端点')) return 'model';
  if (reason.includes('接口地址') || reason.includes('密钥')) return 'basic';
  return null;
}

function TargetSummary({
  editor,
  row,
  lines,
  inherited,
}: {
  editor: ClusterEditor;
  row: TestRowView;
  lines: EndpointLine[];
  inherited: boolean;
}) {
  return (
    <section
      aria-label="测试目标"
      data-testid="model-test-target"
      className="flex flex-col gap-1.5 rounded-sm border border-border-soft bg-surface-sunken p-3"
    >
      {row.enabled ? null : (
        <p role="status" className="text-meta text-warn">
          停用，网关不会使用它。
        </p>
      )}
      <p className="text-meta text-text-soft">
        模型：
        <span className="font-mono" data-testid="model-test-target-model">
          {row.modelLabel}
        </span>
        （{row.typeShort}）· {row.enabled ? '启用' : '停用'}
      </p>
      <p
        className="min-w-0 break-words text-meta text-text-soft"
        data-testid="model-test-target-interface"
      >
        接口：{interfaceLabel(editor)}
      </p>
      {inherited ? <p className="text-meta text-muted">未配置端点，将使用默认端点。</p> : null}
      {lines.length ? (
        <ul
          className="flex flex-col gap-0.5 text-meta text-text-soft"
          data-testid="model-test-target-endpoints"
        >
          {lines.map((line, index) => (
            <li key={line.key} className="min-w-0 break-words">
              端点 {index + 1}/{lines.length}：{line.label} · {line.method} {line.path}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-warn">没有可用端点。</p>
      )}
    </section>
  );
}

function BlockerNotice({ blocker, onFix }: { blocker: string; onFix: () => void }) {
  const fixTarget = fixTargetOf(blocker);
  return (
    <div className="flex flex-col items-start gap-2">
      <p
        role="alert"
        data-testid="model-test-blocked"
        className="w-full rounded-sm border border-warn/40 bg-warn-soft px-2.5 py-2 text-meta text-warn"
      >
        {blocker}
      </p>
      {fixTarget ? (
        <Button variant="secondary" size="sm" onClick={onFix} data-testid="model-test-fix">
          {fixTarget === 'basic' ? '去基础信息' : '编辑模型'}
        </Button>
      ) : null}
    </div>
  );
}

function TestResultPanel({ test }: { test: ClusterEditor['test'] }) {
  return (
    <>
      {test.error ? (
        <p
          role="alert"
          data-testid="model-test-error"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
        >
          连接失败：{test.error}
        </p>
      ) : null}
      <div
        role="status"
        aria-live="polite"
        data-testid="model-test-result"
        className="flex min-h-10 flex-col gap-2"
      >
        {test.testing ? <LoadingState variant="line" label="正在测试…" /> : null}
        {!test.testing && test.result ? (
          <TestResultSummary
            result={test.result}
            warnings={test.warnings}
            testedAt={test.testedAt}
          />
        ) : null}
      </div>
    </>
  );
}

function TestBody({
  editor,
  row,
  blocker,
  lines,
  inherited,
  onFix,
}: {
  editor: ClusterEditor;
  row: TestRowView;
  blocker: string | undefined;
  lines: EndpointLine[];
  inherited: boolean;
  onFix: () => void;
}) {
  return (
    <>
      <TargetSummary editor={editor} row={row} lines={lines} inherited={inherited} />
      {blocker ? (
        <BlockerNotice blocker={blocker} onFix={onFix} />
      ) : (
        <TestResultPanel test={editor.test} />
      )}
    </>
  );
}

function focusTestTrigger(index: number): void {
  window.setTimeout(() => {
    const target =
      document.querySelector<HTMLElement>(`[data-testid="model-test-${index}"]`) ??
      document.querySelector<HTMLElement>(
        `li[data-row-index="${index}"] [data-testid^="model-test"]`,
      );
    target?.focus();
  }, 0);
}

function createCloseHandler(editor: ClusterEditor, index: number | null): () => void {
  return () => {
    editor.test.close();
    if (index === null) return;
    focusTestTrigger(index);
  };
}

function createFixHandler(options: {
  editor: ClusterEditor;
  blocker: string | undefined;
  fix: FixTarget;
  close: () => void;
  index: number;
}): () => void {
  const { editor, blocker, fix, close, index } = options;
  return () => {
    close();
    if (fix === 'basic') {
      editor.goToField(blocker?.includes('接口地址') ? 'baseUrl' : 'auth');
      return;
    }
    if (fix === 'model') {
      editor.drawer.open({
        index,
        mode: 'edit',
        section: blocker?.includes('端点') ? 'endpoints' : 'basic',
      });
    }
  };
}

function TestDialogFooter({
  test,
  blocker,
  onClose,
}: {
  test: ClusterEditor['test'];
  blocker: string | undefined;
  onClose: () => void;
}) {
  return (
    <DialogFooter>
      <Button
        variant="secondary"
        className="max-md:w-full"
        onClick={onClose}
        data-testid="model-test-close"
      >
        关闭
      </Button>
      <Button
        variant="primary"
        className="max-md:w-full"
        loading={test.testing}
        disabled={Boolean(blocker) || test.testing}
        onClick={() => void test.retry()}
        data-testid="model-test-retry"
      >
        重试
      </Button>
    </DialogFooter>
  );
}

export function ModelTestDialog({ editor }: { editor: ClusterEditor }) {
  const index = editor.test.targetIndex;
  const rawRow = index === null ? undefined : editor.rows[index];
  const open = index !== null && Boolean(rawRow);
  const close = createCloseHandler(editor, index);
  if (!open || !rawRow || index === null) return null;
  const row = testRowView(rawRow, index);
  const blocker = blockerOf(editor, row);
  const lines = endpointLines(editor, row.index);
  const inherited = endpointsInherited(editor, row.index);
  const fix = fixTargetOf(blocker);
  const onFix = createFixHandler({ editor, blocker, fix, close, index });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent size="md" className="max-w-[840px]" data-testid="model-test-dialog">
        <DialogHeader>
          <DialogTitle>测试连接</DialogTitle>
          <DialogDescription>使用当前表单值，不会保存。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <TestBody
            editor={editor}
            row={row}
            blocker={blocker}
            lines={lines}
            inherited={inherited}
            onFix={onFix}
          />
        </DialogBody>
        <TestDialogFooter test={editor.test} blocker={blocker} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}
