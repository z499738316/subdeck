import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FormField } from '@/components/common/form-field';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { UpstreamKeyInput, UpstreamKeyItem } from './types';
import { useKeyDialog } from './use-key-dialog';

function KeySecretInput({
  mode,
  state,
}: {
  mode: 'create' | 'edit';
  state: ReturnType<typeof useKeyDialog>;
}) {
  const { key, setKey, visible, setVisible } = state;
  return (
    <FormField
      label="Key"
      required={mode === 'create'}
      hint={mode === 'edit' ? '留空保持原 Key；填写新值即替换，保存后不回显' : '保存后只显示掩码'}
    >
      <div className="relative">
        <Input
          type={visible ? 'text' : 'password'}
          value={key}
          autoComplete="new-password"
          spellCheck={false}
          onChange={(event) => setKey(event.target.value)}
          className="pr-9 font-mono"
          data-testid="field-upstream-key-value"
        />
        <button
          type="button"
          aria-label={visible ? '隐藏 Key 输入' : '显示 Key 输入'}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
          className="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-xs text-muted hover:bg-surface-hover hover:text-text"
        >
          {visible ? (
            <EyeOff aria-hidden className="size-4" />
          ) : (
            <Eye aria-hidden className="size-4" />
          )}
        </button>
      </div>
    </FormField>
  );
}

function KeyMetaFields({ state }: { state: ReturnType<typeof useKeyDialog> }) {
  return (
    <div className="grid grid-cols-2 items-end gap-3">
      <FormField label="权重" hint="1–100，越高越常被选中">
        <Input
          value={state.weight}
          inputMode="numeric"
          onChange={(event) => state.setWeight(event.target.value)}
          data-testid="field-upstream-key-weight"
        />
      </FormField>
      <div className="flex items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
        <Label htmlFor="upstream-key-enabled" className="text-label text-text-soft">
          启用
        </Label>
        <Switch
          id="upstream-key-enabled"
          checked={state.enabled}
          onCheckedChange={state.setEnabled}
          data-testid="field-upstream-key-enabled"
        />
      </div>
    </div>
  );
}

export function UpstreamKeyDialog({
  open,
  mode,
  item,
  pending,
  actionError,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  mode: 'create' | 'edit';
  item?: UpstreamKeyItem;
  pending: boolean;
  actionError: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: UpstreamKeyInput) => Promise<boolean>;
}) {
  const state = useKeyDialog({ open, mode, item, onOpenChange, onSubmit });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next && !pending ? onOpenChange(false) : undefined)}
    >
      <DialogContent size="md" data-testid="dialog-upstream-key">
        <DialogHeader>
          <DialogTitle>{mode === 'create' ? '新增上游密钥' : '编辑上游密钥'}</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <FormField label="名称" required error={state.error}>
            <Input
              value={state.name}
              maxLength={state.nameMax}
              onChange={(event) => state.setName(event.target.value)}
              placeholder="例如 主账号 / 备用账号"
              data-testid="field-upstream-key-name"
            />
          </FormField>
          <KeySecretInput mode={mode} state={state} />
          <KeyMetaFields state={state} />
          {actionError ? (
            <p
              role="alert"
              className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
            >
              {actionError}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" loading={pending} onClick={() => void state.submit()}>
            保存密钥
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
