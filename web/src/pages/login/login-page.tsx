import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type CSSProperties } from 'react';
import { Database, Server, Tag } from 'lucide-react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router-dom';
import { useMe } from '@/hooks/use-data';
import { readReturnHash } from '@/lib/return-hash';
import { BootSplash } from '@/app/boot-splash';
import { ThemeMenu } from '@/app/theme-menu';
import { BrandLogo, BrandWordmark } from '@/components/common/brand';
import { AuthFooter, AuthUnavailable } from './login-brand';
import { LoginPanel } from './login-forms';
import { loginSchema, setupSchema, type LoginValues, type SetupValues } from './login-schemas';
import { toPath, useAuthMutations } from './use-auth-mutations';

/*
 * 仅开发环境的一键登录凭据：生产构建中 `import.meta.env.DEV` 为 false，
 * 该常量（含密码字符串）会被静态替换并 tree-shake 掉；生产登录表单仍为空。
 * 凭据只对应本地自查服务（ADMIN_PASSWORD），不得用于生产；UI 不回显密码。
 */
const DEV_LOGIN: LoginValues | null = import.meta.env.DEV
  ? { username: 'admin', password: 'subdeck-dev-2026' }
  : null;
const EMPTY_LOGIN: LoginValues = { username: '', password: '' };

/** 登录页不走 RouteEffects：挂载即固定窗口标题（初始化/登录模式同标题）。 */
function useLoginTitle(): void {
  useEffect(() => {
    document.title = '登录 · subdeck';
  }, []);
}

export default function LoginPage() {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [setupMode, setSetupMode] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useLoginTitle();

  const initialized = me.data?.data.initialized ?? true;
  const isSetup = setupMode || (!initialized && !me.data?.data.authenticated);
  const loginForm = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { ...(DEV_LOGIN ?? EMPTY_LOGIN) },
  });
  const setupForm = useForm<SetupValues>({
    resolver: zodResolver(setupSchema),
    defaultValues: { username: '', password: '', confirmPassword: '' },
  });
  const { loginMutation, setupMutation, mfaMutation, mfaChallenge, clearMfa } = useAuthMutations({
    navigate,
    queryClient,
    setFormError,
    setNotice,
    setSetupMode,
  });
  useEffect(() => {
    setFormError(null);
    loginForm.reset();
    setupForm.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSetup]);

  if (me.isPending) return <BootSplash />;
  if (me.isError) return <AuthUnavailable onRetry={() => void me.refetch()} />;
  if (me.data?.data.authenticated) return <Navigate to={toPath(readReturnHash())} replace />;

  return loginScreenElement({
    isSetup,
    initialized,
    formError,
    notice,
    busy: loginMutation.isPending || setupMutation.isPending,
    loginForm,
    setupForm,
    devLogin: DEV_LOGIN,
    icpNumber: me.data?.data.icpNumber ?? '',
    policeNumber: me.data?.data.policeNumber ?? '',
    version: me.data?.data.version ?? '',
    setNotice,
    setSetupMode,
    setFormError,
    loginMutation,
    setupMutation,
    mfaChallenge,
    mfaBusy: mfaMutation.isPending,
    mfaMutation,
    onCancelMfa: clearMfa,
  });
}

interface LoginScreenElementProps {
  isSetup: boolean;
  initialized: boolean;
  formError: string | null;
  notice: string | null;
  busy: boolean;
  loginForm: UseFormReturn<LoginValues>;
  setupForm: UseFormReturn<SetupValues>;
  devLogin: LoginValues | null;
  icpNumber: string;
  policeNumber: string;
  version: string;
  setNotice: (value: string | null) => void;
  setSetupMode: (value: boolean) => void;
  setFormError: (value: string | null) => void;
  loginMutation: ReturnType<typeof useAuthMutations>['loginMutation'];
  setupMutation: ReturnType<typeof useAuthMutations>['setupMutation'];
  mfaChallenge: string | null;
  mfaBusy: boolean;
  mfaMutation: ReturnType<typeof useAuthMutations>['mfaMutation'];
  onCancelMfa: () => void;
}

function loginScreenElement(props: LoginScreenElementProps) {
  return (
    <LoginScreen
      isSetup={props.isSetup}
      initialized={props.initialized}
      formError={props.formError}
      notice={props.notice}
      busy={props.busy}
      loginForm={props.loginForm}
      setupForm={props.setupForm}
      devLogin={props.devLogin}
      icpNumber={props.icpNumber}
      policeNumber={props.policeNumber}
      version={props.version}
      onSwitch={(mode) => {
        props.setNotice(null);
        props.setSetupMode(mode);
      }}
      onLogin={(values) => {
        props.setFormError(null);
        props.setNotice(null);
        props.loginMutation.mutate(values);
      }}
      onSetup={(values) => {
        props.setFormError(null);
        props.setNotice(null);
        props.setupMutation.mutate(values);
      }}
      mfaChallenge={props.mfaChallenge}
      mfaBusy={props.mfaBusy}
      onVerifyMfa={(code) => {
        props.setFormError(null);
        props.setNotice(null);
        if (!props.mfaChallenge) return;
        props.mfaMutation.mutate({ challenge: props.mfaChallenge, code });
      }}
      onCancelMfa={() => {
        props.setFormError(null);
        props.setNotice(null);
        props.onCancelMfa();
      }}
    />
  );
}

interface LoginScreenProps {
  isSetup: boolean;
  initialized: boolean;
  formError: string | null;
  notice: string | null;
  busy: boolean;
  loginForm: UseFormReturn<LoginValues>;
  setupForm: UseFormReturn<SetupValues>;
  devLogin: LoginValues | null;
  icpNumber: string;
  policeNumber: string;
  version: string;
  onSwitch: (mode: boolean) => void;
  onLogin: (values: LoginValues) => void;
  onSetup: (values: SetupValues) => void;
  mfaChallenge: string | null;
  mfaBusy: boolean;
  onVerifyMfa: (code: string) => void;
  onCancelMfa: () => void;
}

const BRAND_FACTS = [
  { icon: 'server', title: '本地部署', detail: '单机运行，无外部依赖' },
  { icon: 'database', title: '数据只在服务器', detail: 'SQLite 保存在本机' },
  { icon: 'tag', title: '当前版本', detail: 'subdeck 自托管' },
] as const;

function BrandFact({ icon, title, detail }: (typeof BRAND_FACTS)[number]) {
  return (
    <div className="flex items-start gap-3">
      <span
        className="sd-icon-pod size-8"
        style={{ '--pod-tone': 'var(--color-accent)' } as CSSProperties}
      >
        {icon === 'server' ? (
          <Server aria-hidden className="size-4" />
        ) : icon === 'database' ? (
          <Database aria-hidden className="size-4" />
        ) : (
          <Tag aria-hidden className="size-4" />
        )}
      </span>
      <div className="min-w-0">
        <p className="text-[14px] font-medium leading-5 text-brand-text">{title}</p>
        <p className="text-hint text-brand-text/60">{detail}</p>
      </div>
    </div>
  );
}

function BrandPanel({ version }: { version: string }) {
  return (
    <aside
      data-testid="login-brand-panel"
      data-tone="dark"
      className="relative hidden min-h-full w-full min-w-[380px] max-w-[720px] flex-col justify-between overflow-hidden border-r border-brand-accent/20 bg-brand-bg px-10 py-12 text-brand-text lg:flex xl:px-14"
    >
      <div aria-hidden className="sd-auth-grid absolute inset-0 opacity-70" />
      <div aria-hidden className="sd-auth-halo absolute inset-0 opacity-70" />
      <div className="relative z-10">
        <div className="flex items-center gap-3">
          <BrandLogo size="lg" />
          <BrandWordmark size="2xl" />
        </div>
        <p className="mt-10 max-w-[420px] text-body-lg text-brand-text/85">
          自托管订阅聚合与 AI 聚合管理台。
        </p>
        <div className="mt-10 flex max-w-[420px] flex-col gap-5">
          {BRAND_FACTS.map((fact) => (
            <BrandFact key={fact.title} {...fact} />
          ))}
        </div>
      </div>
      <div className="relative z-10 font-mono text-hint text-brand-text/60">v{version || '—'}</div>
    </aside>
  );
}

function MobileBrandBar({ version }: { version: string }) {
  return (
    <header
      data-tone="dark"
      className="relative z-10 flex min-h-14 items-center gap-2.5 border-b border-brand-accent/20 bg-brand-bg py-2 pl-4 pr-16 text-brand-text lg:hidden"
    >
      <BrandLogo size="md" />
      <BrandWordmark size="lg" />
      <span className="ml-auto shrink-0 font-mono text-meta text-brand-text/60">
        v{version || '—'}
      </span>
    </header>
  );
}

function LoginScreen(props: LoginScreenProps) {
  return (
    <div className="relative flex min-h-dvh flex-col bg-bg">
      <div className="fixed right-3 top-3 z-[var(--z-appbar)]">
        <ThemeMenu compact />
      </div>
      <MobileBrandBar version={props.version} />
      <main className="relative z-10 grid flex-1 lg:grid-cols-[minmax(380px,min(46%,720px))_minmax(0,1fr)]">
        <BrandPanel version={props.version} />
        <section
          className="mx-auto flex w-[calc(100%-2rem)] max-w-[var(--layout-auth-card)] flex-col justify-center py-6 lg:w-full lg:py-10"
          style={{
            maxWidth: props.isSetup
              ? 'var(--layout-auth-card-setup, 480px)'
              : 'var(--layout-auth-card, 440px)',
          }}
        >
          <div className="w-full rounded-xl border border-border-soft bg-surface p-5 shadow-modal lg:p-8">
            <LoginPanel
              isSetup={props.isSetup}
              initialized={props.initialized}
              formError={props.formError}
              notice={props.notice}
              busy={props.busy}
              loginForm={props.loginForm}
              setupForm={props.setupForm}
              devLogin={props.devLogin}
              onSwitch={props.onSwitch}
              onLogin={props.onLogin}
              onSetup={props.onSetup}
              mfaChallenge={props.mfaChallenge}
              mfaBusy={props.mfaBusy}
              onVerifyMfa={props.onVerifyMfa}
              onCancelMfa={props.onCancelMfa}
            />
          </div>
        </section>
      </main>
      <AuthFooter
        icpNumber={props.icpNumber}
        policeNumber={props.policeNumber}
        version={props.version}
      />
    </div>
  );
}
