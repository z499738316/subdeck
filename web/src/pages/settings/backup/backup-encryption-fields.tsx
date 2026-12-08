import { AlertTriangle } from 'lucide-react';
import { StatusChip } from '@/components/common/status-chip';
import { Switch } from '@/components/ui/switch';
import {
  type BackupFieldErrors,
  type BackupFormValues,
  type PassphraseStatus,
} from './backup-model';

const PASSPHRASE_LABELS: Record<PassphraseStatus, string> = {
  configured: '已配置',
  missing: '未配置',
  invalid: '不满足要求',
};

const PASSPHRASE_TONES: Record<PassphraseStatus, 'success' | 'neutral' | 'warn'> = {
  configured: 'success',
  missing: 'neutral',
  invalid: 'warn',
};

const PASSPHRASE_DISABLED_REASON = '配置 BACKUP_PASSPHRASE 后可开启加密。';
const PASSPHRASE_STRENGTH_HINT = '需 12–128 个字符，不含控制字符。';

function PassphraseRow({ passphrase }: { passphrase: PassphraseStatus }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
        <div className="min-w-0">
          <div className="text-label font-medium text-text-soft">加密口令</div>
          <div className="font-mono text-meta text-text-soft">BACKUP_PASSPHRASE</div>
        </div>
        <StatusChip tone={PASSPHRASE_TONES[passphrase]} testId="backup-passphrase-status">
          {PASSPHRASE_LABELS[passphrase]}
        </StatusChip>
      </div>
      <p className="text-hint text-dim">只读环境变量；不保存、不回显。</p>
    </div>
  );
}

function EncryptionSwitch({
  values,
  passphrase,
  errors,
  disabled,
  onChange,
}: {
  values: BackupFormValues;
  passphrase: PassphraseStatus;
  errors: BackupFieldErrors;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const blocked = !values.encryptionEnabled && passphrase !== 'configured';
  const describedBy = [
    blocked ? 'backup-encryption-reason' : 'backup-encryption-desc',
    errors.encryptionEnabled ? 'backup-encryption-error' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
        <div className="min-w-0">
          <label
            id="backup-encryption-label"
            htmlFor="backup-encryption-enabled"
            className="text-body font-medium text-text"
          >
            备份加密
          </label>
          <p id="backup-encryption-desc" className="text-hint text-dim">
            口令不保存、不回显。
          </p>
          {blocked ? (
            <p id="backup-encryption-reason" className="text-hint text-warn">
              {PASSPHRASE_DISABLED_REASON}
            </p>
          ) : null}
        </div>
        <Switch
          id="backup-encryption-enabled"
          data-testid="field-backup-encryption-enabled"
          checked={values.encryptionEnabled}
          onCheckedChange={onChange}
          disabled={disabled || blocked}
          aria-labelledby="backup-encryption-label"
          aria-describedby={describedBy}
          aria-invalid={errors.encryptionEnabled ? true : undefined}
        />
      </div>
      {errors.encryptionEnabled ? (
        <p id="backup-encryption-error" role="alert" className="text-meta text-danger">
          {errors.encryptionEnabled}
        </p>
      ) : null}
    </>
  );
}

function EncryptionWarning({
  values,
  passphrase,
}: {
  values: BackupFormValues;
  passphrase: PassphraseStatus;
}) {
  return (
    <div className="flex items-start gap-2 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <div className="flex min-w-0 flex-col gap-1 text-meta text-text-soft">
        {values.encryptionEnabled ? (
          <p>口令丢失后备份无法恢复；开关只影响之后生成的包，旧包仍需对应旧口令。</p>
        ) : (
          <p>未加密包包含 secret.key 与密码哈希；泄露即可解密全部凭据。</p>
        )}
        {values.encryptionEnabled && passphrase !== 'configured' ? (
          <p>加密口令不可用：下一次备份会失败，不会降级为未加密。</p>
        ) : null}
        {passphrase === 'invalid' ? (
          <p className="text-hint text-dim">{PASSPHRASE_STRENGTH_HINT}</p>
        ) : null}
      </div>
    </div>
  );
}

export function BackupEncryptionFields({
  values,
  passphrase,
  errors,
  disabled,
  onEncryptionChange,
}: {
  values: BackupFormValues;
  passphrase: PassphraseStatus;
  errors: BackupFieldErrors;
  disabled: boolean;
  onEncryptionChange: (value: boolean) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
      <legend className="text-label font-medium text-text">加密</legend>
      <PassphraseRow passphrase={passphrase} />
      <EncryptionSwitch
        values={values}
        passphrase={passphrase}
        errors={errors}
        disabled={disabled}
        onChange={onEncryptionChange}
      />
      <EncryptionWarning values={values} passphrase={passphrase} />
    </fieldset>
  );
}
