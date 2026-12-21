import { useEffect, useRef, useState, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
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
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { pluginTitle } from '@/lib/plugin-name';

export interface PluginDisplayNameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 列表中该 id 的当前摘要；为 null（已被卸载/不存在）时只显示「插件不存在」。 */
  plugin: PluginHostSummary | null;
  /** 保存成功后的收尾：由外层按来源回详情或直接关闭（焦点回触发元素）。 */
  onClose: () => void;
}

function displayNameFieldError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const item = error.fieldErrors.find((entry) => entry.path.endsWith('displayName'));
  return (
    item?.message ||
    (error.code === 'validation_failed' || error.code === 'invalid_params' ? error.message : null)
  );
}

function formErrorOf(error: unknown, fieldError: string | null): string | null {
  return error && !fieldError ? errorMessage(error) : null;
}

function useDisplayNameController(
  open: boolean,
  plugin: PluginHostSummary | null,
  onClose: () => void,
) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState('');
  const latest = useRef({ plugin, value, onClose });
  latest.current = { plugin, value, onClose };
  const mutation = useMutation({
    mutationFn: async () => {
      const current = latest.current;
      if (!current.plugin) throw new Error('插件不存在');
      const trimmed = current.value.trim();
      return api.updatePluginHostDisplayName(current.plugin.id, {
        displayName: trimmed === '' ? null : trimmed,
      });
    },
    retry: false,
    onSuccess: () => {
      const current = latest.current;
      const cleared = current.value.trim() === '';
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.success(cleared ? '恢复默认名称' : '显示名更新');
      current.onClose();
    },
    onError: () => {
      /* 字段/表单错误在对话框内展示，输入保留可重试 */
    },
  });
  useEffect(() => {
    if (open) {
      setValue(plugin?.displayName ?? '');
      mutation.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在打开时按当前插件重置
  }, [open]);
  return { value, setValue, mutation };
}

/** 提交按钮三态文案（02-ui §2.4）：保存 / 恢复默认 / 保存中；值未变化时禁用。 */
function submitStateOf(plugin: PluginHostSummary, value: string) {
  const current = plugin.displayName ?? '';
  const trimmed = value.trim();
  const cleared = trimmed === '';
  const changed = cleared ? current !== '' : trimmed !== current;
  return { label: cleared && current !== '' ? '恢复默认' : '保存', disabled: !changed };
}

type FormProps = {
  plugin: PluginHostSummary;
  value: string;
  onValue: (next: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  pending: boolean;
  fieldError: string | null;
  formError: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
};

function DisplayNameInput({ plugin, value, onValue, pending, fieldError, inputRef }: FormProps) {
  return (
    <FormField
      label="显示名"
      htmlFor="plugin-display-name-input"
      error={fieldError}
      errorTestId="plugin-display-name-field-error"
    >
      <Input
        id="plugin-display-name-input"
        ref={inputRef}
        type="text"
        maxLength={60}
        autoComplete="off"
        spellCheck={false}
        placeholder={plugin.name}
        data-testid="plugin-display-name-input"
        disabled={pending}
        value={value}
        onChange={(event) => onValue(event.target.value)}
        onKeyDown={(event) => {
          // 输入法组合态的 Enter 不提交（02-ui §9.6）。
          if (event.key === 'Enter' && (event.nativeEvent as KeyboardEvent).isComposing) {
            event.preventDefault();
          }
        }}
      />
    </FormField>
  );
}

function DisplayNameFooter({ plugin, value, pending, onCancel }: FormProps) {
  const submit = submitStateOf(plugin, value);
  return (
    <DialogFooter>
      <Button
        variant="secondary"
        disabled={pending}
        data-testid="plugin-display-name-cancel"
        onClick={onCancel}
      >
        取消
      </Button>
      <Button
        variant="primary"
        type="submit"
        loading={pending}
        loadingLabel="保存中"
        disabled={pending || submit.disabled}
        data-testid="plugin-display-name-submit"
      >
        {submit.label}
      </Button>
    </DialogFooter>
  );
}

function DisplayNameForm(props: FormProps) {
  const { value, pending, formError } = props;
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !submitStateOf(props.plugin, value).disabled) props.onSubmit();
      }}
    >
      <DialogBody className="space-y-4">
        <DisplayNameInput {...props} />
        {formError ? (
          <div
            role="alert"
            data-testid="plugin-display-name-form-error"
            className="text-meta text-danger"
          >
            保存失败 · {formError}
          </div>
        ) : null}
      </DialogBody>
      <DisplayNameFooter {...props} />
    </form>
  );
}

function NotFoundDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-testid="dialog-plugin-display-name" hideClose>
        <DialogHeader>
          <DialogTitle>插件不存在</DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PluginDisplayNameDialog({
  open,
  onOpenChange,
  plugin,
  onClose,
}: PluginDisplayNameDialogProps) {
  const controller = useDisplayNameController(open, plugin, onClose);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fieldError = displayNameFieldError(controller.mutation.error);
  const formError = formErrorOf(controller.mutation.error, fieldError);
  const pending = controller.mutation.isPending;
  useEffect(() => {
    if (!open) return;
    // 打开即聚焦输入框；有当前显示名时全选可直接替换（02-ui §4.1）。
    const timer = window.setTimeout(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      if (input.value) input.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (!plugin) return <NotFoundDialog open={open} onOpenChange={onOpenChange} />;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent size="sm" data-testid="dialog-plugin-display-name" hideClose={pending}>
        <DialogHeader>
          <DialogTitle>编辑显示名</DialogTitle>
          <DialogDescription>
            {`${pluginTitle(plugin)} · v${plugin.version} · 插件 ID ${plugin.id}`}
          </DialogDescription>
        </DialogHeader>
        <DisplayNameForm
          plugin={plugin}
          value={controller.value}
          onValue={controller.setValue}
          onSubmit={() => controller.mutation.mutate()}
          onCancel={() => {
            if (!pending) onOpenChange(false);
          }}
          pending={pending}
          fieldError={fieldError}
          formError={formError}
          inputRef={inputRef}
        />
      </DialogContent>
    </Dialog>
  );
}
