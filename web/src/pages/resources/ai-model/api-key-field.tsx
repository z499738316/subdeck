import { useState } from 'react';
import { KeyRound, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import { useController } from 'react-hook-form';
import type { ControllerFieldState, ControllerRenderProps } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SecretField } from '@/components/common/secret-field';
import { KEY_MAX_LENGTH } from './constants';
import type { AiModelFormValues } from './schema';
import type { AiModelEditor } from './use-ai-model-editor';

type ApiKeyRenderProps = ControllerRenderProps<AiModelFormValues, 'apiKey'>;

function KeyError({ state }: { state: ControllerFieldState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-meta text-danger">
      {state.error.message}
    </p>
  );
}

function RotatingKeyInput({
  field,
  fieldState,
  onCancel,
}: {
  field: ApiKeyRenderProps;
  fieldState: ControllerFieldState;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <SecretField
        id="field-apiKey"
        mode="new"
        label="新的 API Key"
        value={field.value}
        onChange={field.onChange}
        minLength={1}
        autoComplete="new-password"
        hint="保存后只显示掩码。留空并取消轮换可保留原 Key。"
      />
      <KeyError state={fieldState} />
      <div>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          取消轮换
        </Button>
      </div>
    </div>
  );
}

function ClearArmedPanel({ onUndo }: { onUndo: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-warn/40 bg-warn-soft p-3">
      <div className="flex items-center gap-1.5 text-label font-medium text-warn">
        <KeyRound aria-hidden className="size-4" />
        API Key 将在保存后清除
      </div>
      <p className="text-meta text-text-soft">
        保存后资源不再向上游发送 Key，上游密钥池中的默认密钥也会失效。清除前请确认上游不需要鉴权。
      </p>
      <div>
        <Button variant="secondary" size="sm" onClick={onUndo}>
          <Undo2 aria-hidden className="size-3.5" />
          撤销清除
        </Button>
      </div>
    </div>
  );
}

function storedKeyHeader({
  editor,
  authNone,
  onClear,
}: {
  editor: AiModelEditor;
  authNone: boolean;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="text-label font-medium text-text-soft">API Key</div>
        <div className="mt-1 flex items-center gap-2">
          <span
            aria-label="API Key 已设置，已隐藏"
            className="font-mono text-body tracking-[0.2em] text-muted"
          >
            ••••••••
          </span>
          <span className="rounded-xs border border-success/40 bg-success-soft px-1.5 py-0.5 text-meta text-success">
            已设置
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button variant="secondary" size="sm" onClick={editor.startKeyRotation}>
          <RefreshCw aria-hidden className="size-3.5" />
          轮换
        </Button>
        <Button
          variant="danger-outline"
          size="sm"
          disabled={!authNone}
          title={authNone ? undefined : '请先把鉴权方式改为「上游不需要鉴权」'}
          onClick={onClear}
        >
          <Trash2 aria-hidden className="size-3.5" />
          清除
        </Button>
      </div>
    </div>
  );
}

function StoredKeyPanel({
  editor,
  authNone,
  fieldState,
}: {
  editor: AiModelEditor;
  authNone: boolean;
  fieldState: ControllerFieldState;
}) {
  const [clearOpen, setClearOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      {storedKeyHeader({ editor, authNone, onClear: () => setClearOpen(true) })}
      {authNone ? (
        <p className="text-meta text-warn">
          上游不需要鉴权；清除后保存生效，已保存的 Key 不会回显。
        </p>
      ) : (
        <p className="text-meta text-muted">已保存的 Key 不会回显；留空保存保持原 Key。</p>
      )}
      <KeyError state={fieldState} />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="清除已保存的 API Key？"
        description="保存后资源不再向上游发送 Key，上游密钥池中的默认密钥也会失效；此操作不可恢复。"
        tone="danger"
        confirmLabel="清除 Key"
        onConfirm={() => {
          setClearOpen(false);
          editor.clearSavedKey();
        }}
      />
    </div>
  );
}

function UnsetKeyInput({
  field,
  fieldState,
  authNone,
}: {
  field: ApiKeyRenderProps;
  fieldState: ControllerFieldState;
  authNone: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <SecretField
        id="field-apiKey"
        mode="unset"
        label="API Key"
        value={field.value}
        onChange={field.onChange}
        minLength={1}
        disabledReason={authNone ? '上游不需要鉴权，保存时不会发送 Key。' : undefined}
        autoComplete="new-password"
        hint={`最多 ${KEY_MAX_LENGTH} 个字符；保存后只显示掩码。`}
      />
      <KeyError state={fieldState} />
    </div>
  );
}

export function ApiKeyField({ editor }: { editor: AiModelEditor }) {
  const { form, values, hasKey, keyRotating } = editor;
  const controller = useController({ name: 'apiKey', control: form.control });
  const { field, fieldState } = controller;
  const authNone = values.auth === 'none';
  if (keyRotating) {
    return (
      <RotatingKeyInput field={field} fieldState={fieldState} onCancel={editor.cancelKeyRotation} />
    );
  }
  if (values.clearKey && hasKey) {
    return <ClearArmedPanel onUndo={editor.undoClearKey} />;
  }
  if (hasKey) {
    return <StoredKeyPanel editor={editor} authNone={authNone} fieldState={fieldState} />;
  }
  return <UnsetKeyInput field={field} fieldState={fieldState} authNone={authNone} />;
}
