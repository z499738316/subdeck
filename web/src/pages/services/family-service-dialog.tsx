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
import {
  FAMILY_GROUP_MAX,
  FAMILY_INTERVAL_DEFAULT,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_MIN,
  FAMILY_NAME_MAX,
  familyHostLabel,
  type FamilyFormErrors,
  type FamilyFormValues,
  type FamilyServiceRow,
} from './services-model';
import { useFamilyServiceForm } from './family-service-form-state';

export interface FamilyServiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  service: FamilyServiceRow | null;
  onSaved: () => void;
}

export function FamilyServiceDialog({
  open,
  onOpenChange,
  service,
  onSaved,
}: FamilyServiceDialogProps) {
  const form = useFamilyServiceForm({ open, service, onSaved, onOpenChange });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="dialog-family-service" aria-describedby={undefined}>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{form.editing ? '编辑家庭服务' : '新建家庭服务'}</DialogTitle>
            <DialogDescription>
              定期探测局域网服务状态；列表与历史只显示主机掩码，不回显完整地址。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <FamilyServiceFields
              values={form.values}
              patch={form.patch}
              errors={form.errors}
              editing={form.editing}
              host={service ? familyHostLabel(service.host) : ''}
              serverError={form.serverError}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={form.saving}>
              取消
            </Button>
            <Button type="submit" variant="primary" loading={form.saving}>
              {form.editing ? '保存修改' : '创建服务'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FamilyServiceFields({
  values,
  patch,
  errors,
  editing,
  host,
  serverError,
}: {
  values: FamilyFormValues;
  patch: (next: Partial<FamilyFormValues>) => void;
  errors: FamilyFormErrors;
  editing: boolean;
  host: string;
  serverError: string | null;
}) {
  return (
    <div className="flex flex-col gap-3">
      {serverError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {serverError}
        </p>
      ) : null}
      <FamilyServiceInputs
        values={values}
        patch={patch}
        errors={errors}
        editing={editing}
        host={host}
      />
      <FamilyServiceToggles values={values} patch={patch} />
      <p className="text-meta text-dim">
        云元数据地址（169.254.169.254、metadata.google.internal 等）始终阻断。
      </p>
    </div>
  );
}

function FamilyNameGroupFields({
  values,
  patch,
  errors,
}: {
  values: FamilyFormValues;
  patch: (next: Partial<FamilyFormValues>) => void;
  errors: FamilyFormErrors;
}) {
  return (
    <>
      <FormField
        label="名称"
        required
        counter={`${values.name.trim().length}/${FAMILY_NAME_MAX}`}
        error={errors.name}
      >
        <Input
          value={values.name}
          maxLength={FAMILY_NAME_MAX}
          placeholder="例如：NAS 面板"
          onChange={(event) => patch({ name: event.target.value })}
        />
      </FormField>
      <FormField
        label="分组"
        counter={`${values.group.trim().length}/${FAMILY_GROUP_MAX}`}
        error={errors.group}
        hint="留空归入「未分组」。"
      >
        <Input
          value={values.group}
          maxLength={FAMILY_GROUP_MAX}
          placeholder="例如：家庭网络"
          onChange={(event) => patch({ group: event.target.value })}
        />
      </FormField>
    </>
  );
}

function FamilyServiceInputs({
  values,
  patch,
  errors,
  editing,
  host,
}: {
  values: FamilyFormValues;
  patch: (next: Partial<FamilyFormValues>) => void;
  errors: FamilyFormErrors;
  editing: boolean;
  host: string;
}) {
  return (
    <>
      <FamilyNameGroupFields values={values} patch={patch} errors={errors} />
      <FormField
        label="服务 URL"
        required={!editing}
        error={errors.url}
        hint={
          editing && host
            ? `留空保持不变；当前主机：${host}`
            : '仅支持 http/https；云元数据地址始终阻断。'
        }
      >
        <Input
          value={values.url}
          type="url"
          spellCheck={false}
          placeholder={editing ? host || 'https://192.168.1.10:9090' : 'https://192.168.1.10:9090'}
          onChange={(event) => patch({ url: event.target.value })}
        />
      </FormField>
      <FormField
        label="检查间隔（秒）"
        required
        error={errors.intervalSeconds}
        hint={`${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒，默认 ${FAMILY_INTERVAL_DEFAULT} 秒。`}
      >
        <Input
          value={values.intervalSeconds}
          type="number"
          min={FAMILY_INTERVAL_MIN}
          max={FAMILY_INTERVAL_MAX}
          step={60}
          onChange={(event) => patch({ intervalSeconds: event.target.value })}
        />
      </FormField>
    </>
  );
}

function FamilyServiceToggles({
  values,
  patch,
}: {
  values: FamilyFormValues;
  patch: (next: Partial<FamilyFormValues>) => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <label htmlFor="family-allow-private" className="flex items-start gap-2">
        <Checkbox
          id="family-allow-private"
          checked={values.allowPrivate}
          onCheckedChange={(checked) => patch({ allowPrivate: checked === true })}
        />
        <span className="text-body text-text-soft">
          允许内网
          <span className="mt-0.5 block text-meta text-muted">
            关闭时仅探测公网地址；局域网服务需要开启。
          </span>
        </span>
      </label>
      <label htmlFor="family-enabled" className="flex items-start gap-2">
        <Checkbox
          id="family-enabled"
          checked={values.enabled}
          onCheckedChange={(checked) => patch({ enabled: checked === true })}
        />
        <span className="text-body text-text-soft">启用定时探测</span>
      </label>
    </div>
  );
}
