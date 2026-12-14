import { LogIn } from 'lucide-react';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, PasswordField } from './login-fields';
import type { LoginValues, SetupValues } from './login-schemas';

function useDesktopAutoFocus(): boolean {
  const [finePointer] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(pointer: fine)').matches;
  });
  return finePointer;
}

function setupAccountField({
  autoFocus,
  form,
}: {
  autoFocus: boolean;
  form: UseFormReturn<SetupValues>;
}) {
  return (
    <Field
      label="管理员账号"
      error={form.formState.errors.username?.message}
      hint="3–32 个字符，不能包含空格"
    >
      {(id, describedBy) => (
        <Input
          id={id}
          className="h-11"
          autoComplete="username"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意行为：桌面精细指针（pointer:fine）进入初始化页即聚焦管理员账号；移动/粗指针不聚焦（useDesktopAutoFocus）。去掉 autoFocus 会丢失该行为。
          autoFocus={autoFocus}
          aria-describedby={describedBy}
          aria-invalid={Boolean(form.formState.errors.username) || undefined}
          {...form.register('username')}
        />
      )}
    </Field>
  );
}

function authSubmitButton({
  busy,
  loadingLabel,
  idleLabel,
}: {
  busy: boolean;
  loadingLabel: string;
  idleLabel: string;
}) {
  return (
    <Button
      type="submit"
      variant="primary"
      size="lg"
      loading={busy}
      loadingLabel={loadingLabel}
      className="mt-1 h-11 w-full"
    >
      {busy ? null : <LogIn aria-hidden className="size-4" />}
      {busy ? loadingLabel : idleLabel}
    </Button>
  );
}

export interface LoginPanelProps {
  isSetup: boolean;
  initialized: boolean;
  formError: string | null;
  notice: string | null;
  busy: boolean;
  loginForm: UseFormReturn<LoginValues>;
  setupForm: UseFormReturn<SetupValues>;
  devLogin?: LoginValues | null;
  mfaChallenge?: string | null;
  mfaBusy?: boolean;
  onSwitch: (setup: boolean) => void;
  onLogin: (values: LoginValues) => void;
  onSetup: (values: SetupValues) => void;
  onVerifyMfa?: (code: string) => void;
  onCancelMfa?: () => void;
}

export function LoginPanel(props: LoginPanelProps) {
  const {
    isSetup,
    initialized,
    formError,
    notice,
    busy,
    loginForm,
    setupForm,
    devLogin,
    mfaChallenge,
    mfaBusy,
    onSwitch,
    onLogin,
    onSetup,
    onVerifyMfa,
    onCancelMfa,
  } = props;
  const mfa = Boolean(mfaChallenge && onVerifyMfa && onCancelMfa);
  return (
    <div className="w-full">
      <AuthHeading isSetup={isSetup} mfa={mfa} />
      {mfa && onVerifyMfa && onCancelMfa ? (
        <MfaForm
          busy={Boolean(mfaBusy)}
          formError={formError}
          onSubmit={onVerifyMfa}
          onCancel={onCancelMfa}
        />
      ) : isSetup ? (
        <SetupForm
          form={setupForm}
          busy={busy}
          initialized={initialized}
          notice={notice}
          formError={formError}
          onSwitch={() => onSwitch(false)}
          onSubmit={onSetup}
        />
      ) : (
        <LoginForm
          form={loginForm}
          busy={busy}
          initialized={initialized}
          notice={notice}
          formError={formError}
          devLogin={devLogin}
          onSwitch={() => onSwitch(true)}
          onSubmit={onLogin}
        />
      )}
    </div>
  );
}

function AuthHeading({ isSetup, mfa = false }: { isSetup: boolean; mfa?: boolean }) {
  return (
    <div className="flex flex-col text-left">
      <h1 className="text-[28px] font-semibold leading-[1.15] text-text lg:text-[32px]">
        {mfa ? '两步验证' : isSetup ? '初始化管理员' : '登录'}
      </h1>
      <p className="mt-2 text-body text-muted">
        {mfa
          ? '输入验证器中的 6 位验证码，或使用一个恢复码。'
          : isSetup
            ? '首次部署，请创建管理员账号。'
            : '使用管理员账号登录。'}
      </p>
    </div>
  );
}

function MfaForm({
  busy,
  formError,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  formError: string | null;
  onSubmit: (code: string) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const autoFocus = useDesktopAutoFocus();
  return (
    <form
      className="mt-6 flex flex-col gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const value = code.trim();
        if (value && !busy) onSubmit(value);
      }}
    >
      <FormErrorBanner message={formError} />
      <Field label="验证码" hint="验证器 6 位数字，或首次启用时保存的恢复码。">
        {(id, describedBy) => (
          <Input
            id={id}
            className="h-11 font-mono tracking-[0.2em]"
            data-testid="field-login-mfa-code"
            autoComplete="one-time-code"
            inputMode="numeric"
            spellCheck={false}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意行为：桌面精细指针进入两步验证页即聚焦验证码；移动/粗指针不聚焦（useDesktopAutoFocus）。
            autoFocus={autoFocus}
            aria-describedby={describedBy}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            maxLength={20}
          />
        )}
      </Field>
      {authSubmitButton({ busy, loadingLabel: '验证中…', idleLabel: '验证并登录' })}
      <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
        返回重新登录
      </Button>
    </form>
  );
}

function InfoNotice({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="status"
      className="mt-4 rounded-sm border border-info/40 bg-info-soft px-3 py-2 text-[14px] leading-5 text-info"
    >
      {message}
    </div>
  );
}

function FormErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="mt-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger"
    >
      {message}
    </div>
  );
}

function SecurityLine() {
  return (
    <p className="mt-3 flex items-center justify-center gap-1.5 font-mono text-hint leading-4 text-dim">
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        className="size-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <rect x="4" y="10" width="16" height="11" rx="2" />
        <path d="M8 10V7a4 4 0 1 1 8 0v3" />
      </svg>
      subdeck · 安全登录
    </p>
  );
}

function SwitchLink({ isSetup, onClick }: { isSetup: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="mx-auto mt-2 flex min-h-9 items-center text-label text-muted underline-offset-4 hover:text-text hover:underline max-lg:min-h-10"
      onClick={onClick}
    >
      {isSetup ? '已有管理员？返回登录' : '首次部署？初始化管理员'}
    </button>
  );
}

function DevLoginButton({
  devLogin,
  busy,
  onSubmit,
}: {
  devLogin: LoginValues;
  busy: boolean;
  onSubmit: (values: LoginValues) => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className="h-11 w-full gap-2"
      disabled={busy}
      onClick={() => onSubmit(devLogin)}
    >
      <span className="rounded-sm border border-warn/40 bg-warn-soft px-1.5 py-0.5 font-mono text-meta leading-none tracking-label text-warn">
        DEV
      </span>
      开发环境一键登录
    </Button>
  );
}

export function LoginForm({
  form,
  busy,
  initialized,
  notice,
  formError,
  devLogin,
  onSwitch,
  onSubmit,
}: {
  form: UseFormReturn<LoginValues>;
  busy: boolean;
  initialized: boolean;
  notice: string | null;
  formError: string | null;
  devLogin?: LoginValues | null;
  onSwitch: () => void;
  onSubmit: (values: LoginValues) => void;
}) {
  const autoFocus = useDesktopAutoFocus();
  // `import.meta.env.DEV` 为 false 时整个分支被静态移除，生产构建不包含该按钮。
  const devLoginAction =
    import.meta.env.DEV && devLogin ? (
      <DevLoginButton devLogin={devLogin} busy={busy} onSubmit={onSubmit} />
    ) : null;
  return (
    <form className="mt-6 flex flex-col gap-4" noValidate onSubmit={form.handleSubmit(onSubmit)}>
      <InfoNotice message={notice} />
      <Field label="账号" error={form.formState.errors.username?.message}>
        {(id, describedBy) => (
          <Input
            id={id}
            className="h-11"
            autoComplete="username"
            // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意行为：桌面精细指针（pointer:fine）进入登录页即聚焦账号输入；移动/粗指针不聚焦（useDesktopAutoFocus）。去掉 autoFocus 会丢失该行为。
            autoFocus={autoFocus}
            aria-describedby={describedBy}
            aria-invalid={Boolean(form.formState.errors.username) || undefined}
            {...form.register('username')}
          />
        )}
      </Field>
      <PasswordField
        id="login-password"
        label="密码"
        autoComplete="current-password"
        error={form.formState.errors.password?.message}
        busy={busy}
        registration={form.register('password')}
      />
      {authSubmitButton({ busy, loadingLabel: '登录中…', idleLabel: '登录' })}
      {devLoginAction}
      <FormErrorBanner message={formError} />
      <SecurityLine />
      {!initialized ? <SwitchLink isSetup={false} onClick={onSwitch} /> : null}
    </form>
  );
}

export function SetupForm({
  form,
  busy,
  initialized,
  notice,
  formError,
  onSwitch,
  onSubmit,
}: {
  form: UseFormReturn<SetupValues>;
  busy: boolean;
  initialized: boolean;
  notice: string | null;
  formError: string | null;
  onSwitch: () => void;
  onSubmit: (values: SetupValues) => void;
}) {
  const autoFocus = useDesktopAutoFocus();
  return (
    <form className="mt-6 flex flex-col gap-4" noValidate onSubmit={form.handleSubmit(onSubmit)}>
      <InfoNotice message={notice} />
      {setupAccountField({ autoFocus, form })}
      <PasswordField
        id="setup-password"
        label="密码"
        autoComplete="new-password"
        error={form.formState.errors.password?.message}
        hint="至少 6 个字符"
        busy={busy}
        registration={form.register('password')}
      />
      <PasswordField
        id="setup-confirm"
        label="确认密码"
        autoComplete="new-password"
        error={form.formState.errors.confirmPassword?.message}
        busy={busy}
        registration={form.register('confirmPassword')}
      />
      {authSubmitButton({
        busy,
        loadingLabel: '初始化中…',
        idleLabel: '初始化并进入',
      })}
      <FormErrorBanner message={formError} />
      <SecurityLine />
      {!initialized ? <SwitchLink isSetup onClick={onSwitch} /> : null}
    </form>
  );
}
