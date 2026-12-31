/*
 * 「完整配置模板」弹窗：按客户端类型维护 raw 模板 URL；纯本地状态、不发请求、不写存储。
 * 确定校验通过后由父级写回表单；取消/X/Escape 丢弃未写回编辑并由父级 onCloseAutoFocus 归还焦点。
 */
import * as React from 'react';
import { Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { EmptyState } from '@/components/common/empty-state';
import { Alert, InlineNote } from './ui-bits';
import {
  FULL_CONFIG_CLIENTS,
  clientLabel,
  firstAvailableClient,
  fullConfigRowErrors,
  nextFullConfigRowId,
  setRowClient,
  validateFullConfigUrl,
  type FullConfigClient,
  type FullConfigTemplateRow,
} from './full-config-model';

export interface FullConfigTemplateDialogProps {
  rows: readonly FullConfigTemplateRow[];
  /** 后端 422 回显的行错误（按客户端 id），打开时预置到对应行。 */
  initialErrors?: Record<string, string>;
  onConfirm: (rows: FullConfigTemplateRow[]) => void;
  onCancel: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}

type UrlRefSetter = (rowId: string, node: HTMLInputElement | null) => void;

interface RowActions {
  usedClients: ReadonlySet<string>;
  errors: Record<string, string>;
  onClientChange: (rowId: string, client: FullConfigClient) => void;
  onUrlChange: (rowId: string, url: string) => void;
  onUrlBlur: (rowId: string) => void;
  onDelete: (rowId: string) => void;
  registerUrl: UrlRefSetter;
}

function seedRowErrors(
  rows: readonly FullConfigTemplateRow[],
  initialErrors: Record<string, string>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const row of rows) {
    const message = initialErrors[row.client];
    if (message) errors[row.id] = message;
  }
  return errors;
}

function withoutKey(record: Record<string, string>, key: string): Record<string, string> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function TokenNote() {
  return (
    <InlineNote>
      {'模板内引用带访问密钥的规则聚合地址时，请在 URL 中带 '}
      <code>?token=</code>
      {'；轮换访问密钥后需同步更新模板。'}
    </InlineNote>
  );
}

function ValidationSummary({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="list-disc pl-4">
        {lines.map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function RowClientSelect({ row, actions }: { row: FullConfigTemplateRow; actions: RowActions }) {
  return (
    <div className="min-w-0">
      <label className="sr-only" htmlFor={`full-config-select-${row.id}`}>
        客户端类型
      </label>
      <NativeSelect
        id={`full-config-select-${row.id}`}
        data-row-select="true"
        value={row.client}
        onChange={(event) => actions.onClientChange(row.id, event.target.value as FullConfigClient)}
      >
        {FULL_CONFIG_CLIENTS.map((item) => {
          const occupied = item.id !== row.client && actions.usedClients.has(item.id);
          return (
            <option key={item.id} value={item.id} disabled={occupied}>
              {occupied ? `${item.label}（已配置）` : item.label}
            </option>
          );
        })}
      </NativeSelect>
    </div>
  );
}

function RowUrlField({
  row,
  error,
  actions,
}: {
  row: FullConfigTemplateRow;
  error?: string;
  actions: RowActions;
}) {
  const label = clientLabel(row.client);
  const errorId = `full-config-row-error-${row.id}`;
  return (
    <div className="min-w-0">
      <Input
        type="text"
        autoComplete="off"
        spellCheck={false}
        inputMode="url"
        data-row-url={row.id}
        aria-label={`${label} 模板地址`}
        placeholder="/raw/<slug> 或 https://example.com/template.yaml"
        value={row.url}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        ref={(node) => actions.registerUrl(row.id, node)}
        onChange={(event) => actions.onUrlChange(row.id, event.target.value)}
        onBlur={() => actions.onUrlBlur(row.id)}
      />
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="mt-1 break-words text-meta text-danger"
          data-testid={`full-config-row-error-${row.client}`}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FullConfigRow({ row, actions }: { row: FullConfigTemplateRow; actions: RowActions }) {
  const label = clientLabel(row.client);
  return (
    <div className="rounded-sm border border-border-soft bg-surface p-3">
      <div className="grid grid-cols-1 items-start gap-2 md:grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto]">
        <RowClientSelect row={row} actions={actions} />
        <RowUrlField row={row} error={actions.errors[row.id]} actions={actions} />
        <div className="justify-self-end">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`删除 ${label} 模板`}
            title="删除"
            data-testid={`action-full-config-row-delete-${row.client}`}
            onClick={() => actions.onDelete(row.id)}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function FullConfigRowList({
  rows,
  actions,
}: {
  rows: readonly FullConfigTemplateRow[];
  actions: Omit<RowActions, 'usedClients'>;
}) {
  const usedClients = new Set(rows.map((row) => row.client));
  return (
    <div data-testid="full-config-rows" className="flex flex-col gap-2">
      {rows.length === 0 ? (
        <EmptyState
          compact
          title="未配置完整配置模板"
          description="添加一行，选择客户端类型并填写模板地址。"
        />
      ) : (
        rows.map((row) => (
          <FullConfigRow key={row.id} row={row} actions={{ ...actions, usedClients }} />
        ))
      )}
    </div>
  );
}

function AddRowBar({ full, onAdd }: { full: boolean; onAdd: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        data-testid="action-full-config-add"
        disabled={full}
        onClick={onAdd}
      >
        添加模板
      </Button>
      {full ? <span className="text-hint text-dim">六个客户端均已配置</span> : null}
    </div>
  );
}

interface DialogHandlersOptions {
  rows: FullConfigTemplateRow[];
  setRows: React.Dispatch<React.SetStateAction<FullConfigTemplateRow[]>>;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  pendingFocusRef: { current: string | 'add' | null };
}

function dialogHandlers({ rows, setRows, setErrors, pendingFocusRef }: DialogHandlersOptions) {
  const onClientChange = (rowId: string, client: FullConfigClient) => {
    setRows((prev) => setRowClient(prev, rowId, client));
    setErrors((prev) => withoutKey(prev, rowId));
  };
  const onUrlChange = (rowId: string, url: string) => {
    setRows((prev) => prev.map((row) => (row.id === rowId ? { ...row, url } : row)));
    setErrors((prev) => withoutKey(prev, rowId));
  };
  const onUrlBlur = (rowId: string) => {
    const row = rows.find((item) => item.id === rowId);
    if (!row) return;
    const message = validateFullConfigUrl(row.url);
    setErrors((prev) => (message ? { ...prev, [rowId]: message } : withoutKey(prev, rowId)));
  };
  const onDelete = (rowId: string) => {
    const remaining = rows.filter((row) => row.id !== rowId);
    if (!remaining.length) pendingFocusRef.current = 'add';
    setErrors((prev) => withoutKey(prev, rowId));
    setRows(remaining);
  };
  const handleAdd = () => {
    const client = firstAvailableClient(rows);
    if (!client) return;
    const row: FullConfigTemplateRow = { id: nextFullConfigRowId(rows), client, url: '' };
    pendingFocusRef.current = row.id;
    setRows((prev) => [...prev, row]);
  };
  return { onClientChange, onUrlChange, onUrlBlur, onDelete, handleAdd };
}

function usePendingRowFocus(
  rows: FullConfigTemplateRow[],
  contentRef: { current: HTMLDivElement | null },
  urlRefs: { current: Map<string, HTMLInputElement> },
  pendingFocusRef: { current: string | 'add' | null },
) {
  React.useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    if (pending === 'add') {
      contentRef.current
        ?.querySelector<HTMLElement>('[data-testid="action-full-config-add"]')
        ?.focus();
      return;
    }
    urlRefs.current.get(pending)?.focus();
  }, [rows, contentRef, urlRefs, pendingFocusRef]);
}

type DialogStateOptions = Pick<
  FullConfigTemplateDialogProps,
  'rows' | 'initialErrors' | 'onConfirm'
>;

function useFullConfigDialogState({
  rows: initialRows,
  initialErrors = {},
  onConfirm,
}: DialogStateOptions) {
  const [rows, setRows] = React.useState<FullConfigTemplateRow[]>(() =>
    initialRows.map((row) => ({ ...row })),
  );
  const [errors, setErrors] = React.useState<Record<string, string>>(() =>
    seedRowErrors(initialRows, initialErrors),
  );
  const [submitted, setSubmitted] = React.useState(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const urlRefs = React.useRef(new Map<string, HTMLInputElement>());
  const pendingFocusRef = React.useRef<string | 'add' | null>(null);
  const handlers = dialogHandlers({ rows, setRows, setErrors, pendingFocusRef });
  const registerUrl: UrlRefSetter = (rowId, node) => {
    if (node) urlRefs.current.set(rowId, node);
    else urlRefs.current.delete(rowId);
  };
  usePendingRowFocus(rows, contentRef, urlRefs, pendingFocusRef);
  const confirm = () => {
    const nextErrors = fullConfigRowErrors(rows);
    setErrors(nextErrors);
    setSubmitted(true);
    const firstBad = rows.find((row) => nextErrors[row.id]);
    if (firstBad) {
      urlRefs.current.get(firstBad.id)?.focus();
      return;
    }
    const cleaned = rows
      .filter((row) => row.url.trim() !== '')
      .map((row) => ({ ...row, url: row.url.trim() }));
    onConfirm(cleaned);
  };
  const summaryLines = rows.flatMap((row) => {
    const message = errors[row.id];
    return message ? [`${clientLabel(row.client)}：${message}`] : [];
  });
  const full = firstAvailableClient(rows) === null;
  return {
    rows,
    errors,
    submitted,
    summaryLines,
    full,
    handlers,
    registerUrl,
    confirm,
    contentRef,
  };
}

export function FullConfigTemplateDialog(props: FullConfigTemplateDialogProps) {
  const dialog = useFullConfigDialogState(props);
  const actions = {
    ...dialog.handlers,
    errors: dialog.errors,
    registerUrl: dialog.registerUrl,
  };
  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    const target =
      dialog.contentRef.current?.querySelector<HTMLElement>('[data-row-select]') ??
      dialog.contentRef.current?.querySelector<HTMLElement>(
        '[data-testid="action-full-config-add"]',
      );
    target?.focus();
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onCancel())}>
      <DialogContent
        ref={dialog.contentRef}
        size="lg"
        className="max-w-[720px]"
        data-testid="dialog-full-config"
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>完整配置模板</DialogTitle>
          <DialogDescription>
            按客户端类型配置通用 raw 模板 URL；未配置的客户端访问完整配置链接返回 404。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <TokenNote />
          {dialog.submitted ? <ValidationSummary lines={dialog.summaryLines} /> : null}
          <FullConfigRowList rows={dialog.rows} actions={actions} />
          <AddRowBar full={dialog.full} onAdd={dialog.handlers.handleAdd} />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={props.onCancel}>
            取消
          </Button>
          <Button variant="primary" onClick={dialog.confirm}>
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
