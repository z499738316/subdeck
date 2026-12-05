import * as React from 'react';
import { Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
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
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { TestCallFields } from './tool-test-call-fields';
import { TestCallResult } from './tool-test-call-result';
import { submitTestCall, useTestCallForm, useTestCallRunner } from './tool-test-call-hooks';
import { analyzeSchema, type SchemaModel } from './test-call-model';
import type { TestCallOutcome } from './test-call-outcome';
import { readOnlyHintOf, type ToolEntry } from './tools-model';
import type { McpEndpointRef } from './types';

export interface McpToolTestCallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
  tool: ToolEntry | null;
  serverEnabled: boolean;
}

type TestCallForm = ReturnType<typeof useTestCallForm>;

interface TestCallContentProps {
  model: SchemaModel;
  supported: boolean;
  serverEnabled: boolean;
  readOnly: boolean;
  pending: boolean;
  result: TestCallOutcome | null;
  form: TestCallForm;
}

function TestCallContent(props: TestCallContentProps) {
  const { model, supported, serverEnabled, readOnly, pending, result, form } = props;
  return (
    <>
      {!supported ? (
        <p role="alert" className="text-meta text-danger">
          该端点暂不支持试调用。
        </p>
      ) : null}
      {!serverEnabled ? (
        <p className="rounded-sm bg-warn-soft px-2.5 py-2 text-meta text-warn">
          服务器当前停用；试调用会直接请求上游，验证成功后请先启用服务器。
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 text-meta text-text-soft">
        <Badge tone={readOnly ? 'success' : 'warn'}>
          {readOnly ? '上游声明只读' : '未声明只读'}
        </Badge>
        <span>{readOnly ? '可直接执行。' : '执行前需要二次确认；名称推断不参与免确认。'}</span>
      </div>
      <TestCallFields
        model={model}
        mode={form.mode}
        onModeChange={form.changeMode}
        formValues={form.formValues}
        errors={form.fieldErrors}
        onFormValue={form.onFormValue}
        jsonText={form.jsonText}
        jsonError={form.jsonError}
        onJsonChange={form.onJsonChange}
        timeoutSeconds={form.timeoutSeconds}
        timeoutError={form.timeoutError}
        onTimeoutChange={form.onTimeoutChange}
        disabled={pending || !supported}
        modeError={form.modeError}
      />
      {pending ? (
        <p className="text-meta text-muted">关闭不会取消已在执行的上游调用；结果不会保存。</p>
      ) : null}
      <TestCallResult result={result} loading={pending} />
    </>
  );
}

function TestCallDialogFooter(props: {
  pending: boolean;
  supported: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={props.onClose}>
        关闭
      </Button>
      <Button
        variant="primary"
        loading={props.pending}
        disabled={!props.supported || props.pending}
        onClick={props.onSubmit}
      >
        <Play aria-hidden className="size-3.5" />
        执行调用
      </Button>
    </DialogFooter>
  );
}

interface TestCallDialogRenderProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  tool: ToolEntry;
  model: SchemaModel;
  supported: boolean;
  serverEnabled: boolean;
  readOnly: boolean;
  result: TestCallOutcome | null;
  form: TestCallForm;
  submit: () => void;
  confirmOpen: boolean;
  setConfirmOpen: (open: boolean) => void;
  pendingArgs: Record<string, unknown> | null;
  runner: ReturnType<typeof useTestCallRunner>;
}

function renderTestCallConfirm({
  confirmOpen,
  setConfirmOpen,
  pendingArgs,
  runner,
}: {
  confirmOpen: boolean;
  setConfirmOpen: (open: boolean) => void;
  pendingArgs: Record<string, unknown> | null;
  runner: ReturnType<typeof useTestCallRunner>;
}) {
  return (
    <ConfirmDialog
      open={confirmOpen}
      onOpenChange={setConfirmOpen}
      title="确认执行写操作工具？"
      description="该工具未声明只读，可能修改上游数据；将使用当前参数真实调用一次。"
      confirmLabel="确认执行"
      tone="danger"
      onConfirm={() => {
        setConfirmOpen(false);
        if (pendingArgs) runner.run(pendingArgs);
      }}
    />
  );
}

function renderTestCallDialog({
  open,
  onOpenChange,
  pending,
  tool,
  model,
  supported,
  serverEnabled,
  readOnly,
  result,
  form,
  submit,
  confirmOpen,
  setConfirmOpen,
  pendingArgs,
  runner,
}: TestCallDialogRenderProps) {
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
        <DialogContent size="lg" className="max-w-[840px]" data-testid="dialog-mcp-test-call">
          <DialogHeader>
            <DialogTitle>试调用 · {tool.title || tool.name}</DialogTitle>
            <DialogDescription>
              会真实调用上游工具；结果不保存、不写入通知。审计只记录参数键名。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">
            <TestCallContent
              model={model}
              supported={supported}
              serverEnabled={serverEnabled}
              readOnly={readOnly}
              pending={pending}
              result={result}
              form={form}
            />
          </DialogBody>
          <TestCallDialogFooter
            pending={pending}
            supported={supported}
            onClose={() => onOpenChange(false)}
            onSubmit={submit}
          />
        </DialogContent>
      </Dialog>
      {renderTestCallConfirm({ confirmOpen, setConfirmOpen, pendingArgs, runner })}
    </>
  );
}

export function McpToolTestCallDialog(props: McpToolTestCallDialogProps) {
  const { open, onOpenChange, endpoint, tool, serverEnabled } = props;
  const supported = endpoint.type === 'server' && Number(endpoint.id) !== 0 && Boolean(tool);
  const readOnly = readOnlyHintOf(tool?.annotations) === true;
  const model = React.useMemo(() => analyzeSchema(tool?.inputSchema), [tool]);
  const form = useTestCallForm(model, open);
  const runner = useTestCallRunner(endpoint, tool, readOnly, form.timeoutSeconds);
  const { setResult } = runner;
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [pendingArgs, setPendingArgs] = React.useState<Record<string, unknown> | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setResult(null);
    setConfirmOpen(false);
    setPendingArgs(null);
  }, [open, setResult]);

  if (!tool) return null;
  const submit = () =>
    submitTestCall({
      model,
      form,
      readOnly,
      runner,
      requestConfirm: (args) => {
        setPendingArgs(args);
        setConfirmOpen(true);
      },
    });
  const pending = runner.pending;
  return renderTestCallDialog({
    open,
    onOpenChange,
    pending,
    tool,
    model,
    supported,
    serverEnabled,
    readOnly,
    result: runner.result,
    form,
    submit,
    confirmOpen,
    setConfirmOpen,
    pendingArgs,
    runner,
  });
}
