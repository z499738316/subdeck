import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { CLIENT_LABEL_MAX, type ClientLabelRow, type ClientRow } from './services-model';
import { useClientRenameFields, useClientRenameSubmit } from './client-rename-state';

export interface ClientRenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ClientRow | null;
  label: ClientLabelRow | null;
  labels: ClientLabelRow[];
  onSaved: () => void;
}

function ClientRenameHeader() {
  return (
    <DialogHeader>
      <DialogTitle>修改客户端显示名</DialogTitle>
      <DialogDescription>只影响展示名，不改变客户端上报、访问日志或聚合统计。</DialogDescription>
    </DialogHeader>
  );
}

function ClientRenameFooter({
  saving,
  disabled,
  onCancel,
}: {
  saving: boolean;
  disabled: boolean;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button type="submit" variant="primary" loading={saving} disabled={disabled}>
        保存显示名
      </Button>
    </DialogFooter>
  );
}

export function ClientRenameDialog({
  open,
  onOpenChange,
  target,
  label,
  labels,
  onSaved,
}: ClientRenameDialogProps) {
  const fields = useClientRenameFields({ open, target, label });
  const submit = useClientRenameSubmit({
    target,
    labels,
    displayName: fields.displayName,
    confirmed: fields.confirmed,
    invalid: fields.invalid,
    setError: fields.setError,
    setSaving: fields.setSaving,
    onSaved,
    onOpenChange,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        className="max-w-[480px]"
        data-testid="dialog-client-rename"
        aria-describedby={undefined}
      >
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <ClientRenameHeader />
          <DialogBody>
            <ClientRenameFields
              family={target?.family || ''}
              defaultLabel={fields.defaultLabel}
              displayName={fields.displayName}
              error={fields.error}
              confirmed={fields.confirmed}
              onDisplayName={fields.changeName}
              onRestore={fields.restoreDefault}
              onConfirmed={fields.changeConfirmed}
            />
          </DialogBody>
          <ClientRenameFooter
            saving={fields.saving}
            disabled={!fields.confirmed || fields.invalid}
            onCancel={() => onOpenChange(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClientRenameMeta({ family, defaultLabel }: { family: string; defaultLabel: string }) {
  return (
    <div className="grid grid-cols-2 gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-meta">
      <div>
        <div className="text-dim">客户端类型码</div>
        <code className="font-mono text-text-soft">{family || '—'}</code>
      </div>
      <div>
        <div className="text-dim">默认名称</div>
        <span className="text-text-soft">{defaultLabel || '—'}</span>
      </div>
    </div>
  );
}

function ClientRenameFields({
  family,
  defaultLabel,
  displayName,
  error,
  confirmed,
  onDisplayName,
  onRestore,
  onConfirmed,
}: {
  family: string;
  defaultLabel: string;
  displayName: string;
  error: string | null;
  confirmed: boolean;
  onDisplayName: (value: string) => void;
  onRestore: () => void;
  onConfirmed: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <ClientRenameMeta family={family} defaultLabel={defaultLabel} />
      <FormField
        label="显示名"
        required
        counter={`${displayName.trim().length}/${CLIENT_LABEL_MAX}`}
        error={error}
      >
        <Input
          value={displayName}
          maxLength={CLIENT_LABEL_MAX}
          placeholder="例如：客厅电视"
          onChange={(event) => onDisplayName(event.target.value)}
        />
      </FormField>
      <div>
        <Button variant="ghost" size="sm" onClick={onRestore}>
          恢复默认
        </Button>
      </div>
      <label
        htmlFor="client-rename-confirm"
        className="flex items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
      >
        <Checkbox
          id="client-rename-confirm"
          checked={confirmed}
          onCheckedChange={(checked) => onConfirmed(checked === true)}
        />
        <span className="text-body leading-snug text-text-soft">我已确认这是自己的设备</span>
      </label>
      {confirmed ? null : <p className="text-meta text-warn">勾选确认后才能保存显示名。</p>}
    </div>
  );
}
