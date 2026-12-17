import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function CopyAction({ text, label, success }: { text: string; label: string; success: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const onCopy = async () => {
    const result = await copyText(text, { sensitive: true });
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    toast.success(success);
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <Button type="button" variant="ghost" onClick={() => void onCopy()}>
      {copied ? (
        <Check aria-hidden className="size-4 text-success" />
      ) : (
        <Copy aria-hidden className="size-4" />
      )}
      {label}
    </Button>
  );
}

function ErrorLine({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-meta text-danger">
      {message}
    </p>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-3" data-testid="two-factor-recovery">
      <p role="status" className="text-meta text-warning">
        恢复码只显示这一次，请立即保存到离线位置。
      </p>
      <div className="grid grid-cols-2 gap-1.5 font-mono text-meta text-text">
        {codes.map((code) => (
          <span key={code} data-testid="two-factor-recovery-code">
            {code}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <CopyAction text={codes.join('\n')} label="复制全部" success="恢复码复制完成" />
        <Button type="button" variant="primary" onClick={onDone} data-testid="two-factor-done">
          完成
        </Button>
      </div>
    </div>
  );
}

function CodeInput({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-meta text-muted" htmlFor={id}>
      {label}
      <Input
        id={id}
        data-testid="field-two-factor-code"
        type="text"
        inputMode="text"
        autoComplete="one-time-code"
        spellCheck={false}
        maxLength={20}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function EnableFlow({
  secret,
  otpauthUrl,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  secret: string;
  otpauthUrl: string;
  busy: boolean;
  error: string;
  onConfirm: (code: string) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  return (
    <div className="flex flex-col gap-3" data-testid="two-factor-setup">
      <p className="text-meta text-muted">
        在验证器中手动输入密钥，或复制 otpauth 链接；然后输入验证器当前的 6 位验证码。
      </p>
      <code
        className="break-all rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 font-mono text-meta text-text"
        data-testid="two-factor-secret"
      >
        {secret}
      </code>
      <div className="flex flex-wrap gap-2">
        <CopyAction text={secret} label="复制密钥" success="密钥复制完成" />
        <CopyAction text={otpauthUrl} label="复制 otpauth 链接" success="链接复制完成" />
      </div>
      <CodeInput id="two-factor-code" label="验证码" value={code} onChange={setCode} />
      <ErrorLine message={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="primary"
          loading={busy}
          disabled={!code.trim()}
          onClick={() => onConfirm(code.trim())}
          data-testid="action-enable-two-factor"
        >
          确认启用
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          取消
        </Button>
      </div>
    </div>
  );
}

function DisableFlow({
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  error: string;
  onConfirm: (password: string, code: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <div className="flex flex-col gap-3" data-testid="two-factor-disable">
      <p className="text-meta text-warning">关闭后登录只需密码，恢复码同时失效。</p>
      <label className="flex flex-col gap-1.5 text-meta text-muted" htmlFor="two-factor-password">
        当前密码
        <Input
          id="two-factor-password"
          data-testid="field-two-factor-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <label
        className="flex flex-col gap-1.5 text-meta text-muted"
        htmlFor="two-factor-disable-code"
      >
        验证码或恢复码
        <Input
          id="two-factor-disable-code"
          data-testid="field-two-factor-disable-code"
          autoComplete="one-time-code"
          maxLength={20}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <ErrorLine message={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="danger"
          loading={busy}
          disabled={!password || !code.trim()}
          onClick={() => onConfirm(password, code.trim())}
          data-testid="action-disable-two-factor"
        >
          关闭两步验证
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          取消
        </Button>
      </div>
    </div>
  );
}

function useTwoFactorPanelData() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['settings', 'two-factor'],
    queryFn: ({ signal }) => api.twoFactorStatus(signal),
  });
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['settings', 'two-factor'] });
  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };
  const begin = () =>
    run(async () => {
      const result = await api.setupTwoFactor();
      setSetup({ secret: result.data.secret, otpauthUrl: result.data.otpauthUrl });
    }, '生成两步验证密钥失败');
  const confirm = (code: string) =>
    run(async () => {
      const result = await api.enableTwoFactor(code);
      setCodes(result.data.recoveryCodes);
      setSetup(null);
      await refresh();
    }, '启用两步验证失败');
  const disable = (password: string, code: string) =>
    run(async () => {
      await api.disableTwoFactor(password, code);
      setDisabling(false);
      await refresh();
    }, '关闭两步验证失败');
  return {
    query,
    setup,
    setSetup,
    codes,
    setCodes,
    disabling,
    setDisabling,
    busy,
    error,
    setError,
    begin,
    confirm,
    disable,
  };
}

type PanelData = ReturnType<typeof useTwoFactorPanelData>;

function TwoFactorBody({ data }: { data: PanelData }) {
  const status = data.query.data?.data;
  if (data.query.isPending) return <p className="text-meta text-muted">正在读取状态…</p>;
  if (data.query.isError) {
    return (
      <p role="alert" className="text-meta text-danger">
        状态读取失败，请刷新页面重试。
      </p>
    );
  }
  if (data.codes.length) {
    return <RecoveryCodes codes={data.codes} onDone={() => data.setCodes([])} />;
  }
  if (data.setup) {
    return (
      <EnableFlow
        secret={data.setup.secret}
        otpauthUrl={data.setup.otpauthUrl}
        busy={data.busy}
        error={data.error}
        onConfirm={data.confirm}
        onCancel={() => {
          data.setSetup(null);
          data.setError('');
        }}
      />
    );
  }
  if (data.disabling) {
    return (
      <DisableFlow
        busy={data.busy}
        error={data.error}
        onConfirm={data.disable}
        onCancel={() => {
          data.setDisabling(false);
          data.setError('');
        }}
      />
    );
  }
  return status?.enabled ? (
    <EnabledBody status={status} onDisable={() => data.setDisabling(true)} />
  ) : (
    <DisabledBody
      available={status?.available !== false}
      required={status?.required === true}
      busy={data.busy}
      error={data.error}
      onBegin={data.begin}
    />
  );
}

type TwoFactorStatus = NonNullable<PanelData['query']['data']>['data'];

function EnabledBody({ status, onDisable }: { status: TwoFactorStatus; onDisable: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-text">两步验证开启，登录时需要验证码或恢复码。</p>
      <p className="text-meta text-muted">
        剩余恢复码 {status.recoveryCodesRemaining} 个；全部用完后只能通过验证器登录。
      </p>
      <Button
        type="button"
        variant="secondary"
        onClick={onDisable}
        data-testid="action-open-disable-two-factor"
      >
        关闭两步验证
      </Button>
    </div>
  );
}

function DisabledBody({
  available,
  required,
  busy,
  error,
  onBegin,
}: {
  available: boolean;
  required: boolean;
  busy: boolean;
  error: string;
  onBegin: () => Promise<void>;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-text">未开启两步验证，登录只需密码。</p>
      <p className="text-meta text-muted">
        使用任意 TOTP 验证器（1Password、Google Authenticator 等）生成验证码。
      </p>
      <Button
        type="button"
        variant="primary"
        loading={busy}
        disabled={!available || required}
        onClick={() => void onBegin()}
        data-testid="action-setup-two-factor"
      >
        启用两步验证
      </Button>
      {!available ? (
        <p className="text-meta text-danger">缺少 secret.key，暂时无法启用。</p>
      ) : required ? (
        <p className="text-meta text-danger">两步验证配置异常，请恢复 secret.key。</p>
      ) : null}
      <ErrorLine message={error} />
    </div>
  );
}

export function TwoFactorPanel() {
  const data = useTwoFactorPanelData();
  return (
    <SectionPanel title="两步验证" data-testid="panel-two-factor">
      <TwoFactorBody data={data} />
    </SectionPanel>
  );
}
