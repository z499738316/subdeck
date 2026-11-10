import { LogIn } from 'lucide-react';
import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, PasswordField } from './login-fields';
import type { LoginValues, SetupValues } from './login-schemas';

export function LoginPanel({
  isSetup,
  initialized,
  formError,
  busy,
  showPassword,
  loginForm,
  setupForm,
  onTogglePassword,
  onSwitch,
  onLogin,
  onSetup,
}: {
  isSetup: boolean;
  initialized: boolean;
  formError: string | null;
  busy: boolean;
  showPassword: boolean;
  loginForm: UseFormReturn<LoginValues>;
  setupForm: UseFormReturn<SetupValues>;
  onTogglePassword: () => void;
  onSwitch: (setup: boolean) => void;
  onLogin: (values: LoginValues) => void;
  onSetup: (values: SetupValues) => void;
}) {
  return (
    <section className="flex flex-1 items-center justify-center px-4 py-8 lg:w-[42%] lg:px-8">
      <div className="w-full max-w-[392px]">
        <AuthHeading isSetup={isSetup} />
        <FormErrorBanner message={formError} />
        {isSetup ? (
          <SetupForm
            form={setupForm}
            busy={busy}
            initialized={initialized}
            showPassword={showPassword}
            onTogglePassword={onTogglePassword}
            onSwitch={() => onSwitch(false)}
            onSubmit={onSetup}
          />
        ) : (
          <LoginForm
            form={loginForm}
            busy={busy}
            initialized={initialized}
            showPassword={showPassword}
            onTogglePassword={onTogglePassword}
            onSwitch={() => onSwitch(true)}
            onSubmit={onLogin}
          />
        )}
        <p className="mt-6 text-meta text-dim">
          登录失败不会提示账号是否存在。连续失败请检查服务状态或通过服务器环境变量重置。
        </p>
      </div>
    </section>
  );
}

function AuthHeading({ isSetup }: { isSetup: boolean }) {
  return (
    <div className="mb-6">
      <div className="eyebrow mb-2">{isSetup ? '初次启动 / SETUP' : '控制台登录 / AUTH'}</div>
      <h2 className="text-title font-semibold text-text">
        {isSetup ? '初始化管理员' : '登录信号台'}
      </h2>
      <p className="mt-1 text-body text-muted">
        {isSetup
          ? '创建第一个管理员账号，完成后即可进入工作台。'
          : '使用管理员账号进入本地控制台。'}
      </p>
    </div>
  );
}

function FormErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="mb-4 rounded-sm border border-danger/50 bg-danger-soft px-3 py-2 text-body text-danger"
    >
      {message}
    </div>
  );
}

export function LoginForm({
  form,
  busy,
  initialized,
  showPassword,
  onTogglePassword,
  onSwitch,
  onSubmit,
}: {
  form: UseFormReturn<LoginValues>;
  busy: boolean;
  initialized: boolean;
  showPassword: boolean;
  onTogglePassword: () => void;
  onSwitch: () => void;
  onSubmit: (values: LoginValues) => void;
}) {
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={form.handleSubmit(onSubmit)}>
      <Field label="账号" error={form.formState.errors.username?.message}>
        {(id, describedBy) => (
          <Input
            id={id}
            autoComplete="username"
            autoFocus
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
        visible={showPassword}
        onToggle={onTogglePassword}
        registration={form.register('password')}
      />
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={busy}
        loadingLabel="登录中…"
        className="mt-1 w-full"
      >
        {busy ? null : <LogIn aria-hidden className="size-4" />}
        {busy ? '登录中…' : '登录'}
      </Button>
      {!initialized ? (
        <button
          type="button"
          className="text-meta text-muted underline-offset-4 hover:text-text hover:underline"
          onClick={onSwitch}
        >
          尚未初始化？创建管理员
        </button>
      ) : null}
    </form>
  );
}

export function SetupForm({
  form,
  busy,
  initialized,
  showPassword,
  onTogglePassword,
  onSwitch,
  onSubmit,
}: {
  form: UseFormReturn<SetupValues>;
  busy: boolean;
  initialized: boolean;
  showPassword: boolean;
  onTogglePassword: () => void;
  onSwitch: () => void;
  onSubmit: (values: SetupValues) => void;
}) {
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={form.handleSubmit(onSubmit)}>
      <Field
        label="管理员账号"
        error={form.formState.errors.username?.message}
        hint="3–32 个字符，不能包含空格"
      >
        {(id, describedBy) => (
          <Input
            id={id}
            autoComplete="username"
            autoFocus
            aria-describedby={describedBy}
            aria-invalid={Boolean(form.formState.errors.username) || undefined}
            {...form.register('username')}
          />
        )}
      </Field>
      <PasswordField
        id="setup-password"
        label="密码"
        autoComplete="new-password"
        error={form.formState.errors.password?.message}
        hint="至少 6 个字符"
        visible={showPassword}
        onToggle={onTogglePassword}
        registration={form.register('password')}
      />
      <PasswordField
        id="setup-confirm"
        label="确认密码"
        autoComplete="new-password"
        error={form.formState.errors.confirmPassword?.message}
        visible={showPassword}
        onToggle={onTogglePassword}
        registration={form.register('confirmPassword')}
      />
      <Button
        type="submit"
        variant="primary"
        size="lg"
        loading={busy}
        loadingLabel="初始化中…"
        className="mt-1 w-full"
      >
        {busy ? null : <LogIn aria-hidden className="size-4" />}
        {busy ? '初始化中…' : '初始化并进入'}
      </Button>
      {!initialized ? (
        <button
          type="button"
          className="text-meta text-muted underline-offset-4 hover:text-text hover:underline"
          onClick={onSwitch}
        >
          已有管理员？返回登录
        </button>
      ) : null}
    </form>
  );
}
