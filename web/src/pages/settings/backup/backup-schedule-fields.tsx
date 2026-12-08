import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { timezoneLabel } from './backup-format';
import type { BackupFieldErrors, BackupFormValues, ServerTimezone } from './backup-model';

type TextField = 'scheduleTime' | 'localRetention' | 'localDir';

function AutoEnabledRow({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
      <div className="min-w-0">
        <label
          id="backup-auto-enabled-label"
          htmlFor="backup-auto-enabled"
          className="text-body font-medium text-text"
        >
          自动备份
        </label>
        <p id="backup-auto-enabled-hint" className="text-hint text-dim">
          每天执行一次；默认关闭。
        </p>
      </div>
      <Switch
        id="backup-auto-enabled"
        data-testid="field-backup-auto-enabled"
        checked={checked}
        onCheckedChange={onChange}
        aria-labelledby="backup-auto-enabled-label"
        aria-describedby="backup-auto-enabled-hint"
      />
    </div>
  );
}

function TimeField({
  value,
  error,
  timezone,
  onChange,
}: {
  value: string;
  error?: string;
  timezone: ServerTimezone;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="执行时间"
      htmlFor="backup-schedule-time"
      hint={
        <span className="flex flex-col gap-0.5">
          <span>24 小时制；服务器时区。</span>
          <span className="break-words">服务器时区：{timezoneLabel(timezone)}</span>
        </span>
      }
      error={error}
    >
      <Input
        id="backup-schedule-time"
        data-testid="field-backup-schedule-time"
        type="time"
        step={60}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function RetentionField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="本地保留份数"
      htmlFor="backup-local-retention"
      hint="1–30；下次运行生效。"
      error={error}
    >
      <Input
        id="backup-local-retention"
        data-testid="field-backup-local-retention"
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function LocalDirField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="本地目录"
      htmlFor="backup-local-dir"
      hint="须为绝对路径；留空用默认目录。"
      error={error}
      className="md:col-span-2"
    >
      <Input
        id="backup-local-dir"
        data-testid="field-backup-local-dir"
        type="text"
        placeholder="默认 DATA_DIR/backups"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

export function BackupScheduleFields({
  values,
  errors,
  disabled,
  timezone,
  onAutoEnabledChange,
  onTextChange,
}: {
  values: BackupFormValues;
  errors: BackupFieldErrors;
  disabled: boolean;
  timezone: ServerTimezone;
  onAutoEnabledChange: (value: boolean) => void;
  onTextChange: (field: TextField, value: string) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
      <legend className="text-label font-medium text-text">计划与保留</legend>
      <AutoEnabledRow checked={values.autoEnabled} onChange={onAutoEnabledChange} />
      <div className="grid gap-3 md:grid-cols-2">
        <TimeField
          value={values.scheduleTime}
          error={errors.scheduleTime}
          timezone={timezone}
          onChange={(value) => onTextChange('scheduleTime', value)}
        />
        <RetentionField
          value={values.localRetention}
          error={errors.localRetention}
          onChange={(value) => onTextChange('localRetention', value)}
        />
        <LocalDirField
          value={values.localDir}
          error={errors.localDir}
          onChange={(value) => onTextChange('localDir', value)}
        />
      </div>
      <p className="text-meta text-muted">超出份数的旧包在下次成功后删除。</p>
    </fieldset>
  );
}
