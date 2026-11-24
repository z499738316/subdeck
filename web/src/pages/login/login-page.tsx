import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router-dom';
import { WarmParticles } from '@/components/effects/warm-particles';
import { useMe } from '@/hooks/use-data';
import { readReturnHash } from '@/lib/return-hash';
import { BootSplash } from '@/app/boot-splash';
import { AuthFooter, AuthUnavailable } from './login-brand';
import { LoginPanel } from './login-forms';
import { loginSchema, setupSchema, type LoginValues, type SetupValues } from './login-schemas';
import { toPath, useAuthMutations } from './use-auth-mutations';

export default function LoginPage() {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [setupMode, setSetupMode] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const initialized = me.data?.initialized ?? true;
  const isSetup = setupMode || (!initialized && !me.data?.authenticated);
  const loginForm = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '' },
  });
  const setupForm = useForm<SetupValues>({
    resolver: zodResolver(setupSchema),
    defaultValues: { username: '', password: '', confirmPassword: '' },
  });
  const { loginMutation, setupMutation } = useAuthMutations({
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
  if (me.data?.authenticated) return <Navigate to={toPath(readReturnHash())} replace />;

  return loginScreenElement({
    isSetup,
    initialized,
    formError,
    notice,
    busy: loginMutation.isPending || setupMutation.isPending,
    loginForm,
    setupForm,
    icpNumber: me.data?.icpNumber ?? '',
    policeNumber: me.data?.policeNumber ?? '',
    version: me.data?.version ?? '',
    setNotice,
    setSetupMode,
    setFormError,
    loginMutation,
    setupMutation,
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
  icpNumber: string;
  policeNumber: string;
  version: string;
  setNotice: (value: string | null) => void;
  setSetupMode: (value: boolean) => void;
  setFormError: (value: string | null) => void;
  loginMutation: ReturnType<typeof useAuthMutations>['loginMutation'];
  setupMutation: ReturnType<typeof useAuthMutations>['setupMutation'];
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
  icpNumber: string;
  policeNumber: string;
  version: string;
  onSwitch: (mode: boolean) => void;
  onLogin: (values: LoginValues) => void;
  onSetup: (values: SetupValues) => void;
}

function LoginScreen(props: LoginScreenProps) {
  return (
    <div className="relative flex min-h-dvh flex-col bg-bg">
      <div aria-hidden className="sd-auth-grid pointer-events-none absolute inset-0" />
      <div aria-hidden className="sd-auth-halo" />
      <WarmParticles />
      <main className="relative z-10 grid flex-1 place-items-center px-4 pb-8 pt-8 sm:pt-12">
        <section
          className="sd-auth-card relative w-full overflow-hidden rounded-lg border border-border-card bg-surface-raised px-6 pb-5 pt-7 shadow-pop sm:px-8 sm:pb-6 sm:pt-8"
          style={{
            maxWidth: props.isSetup
              ? 'var(--layout-auth-card-setup, 420px)'
              : 'var(--layout-auth-card, 392px)',
          }}
        >
          <div aria-hidden className="sd-auth-signal absolute inset-x-6 top-0 h-0.5" />
          <LoginPanel
            isSetup={props.isSetup}
            initialized={props.initialized}
            formError={props.formError}
            notice={props.notice}
            busy={props.busy}
            loginForm={props.loginForm}
            setupForm={props.setupForm}
            onSwitch={props.onSwitch}
            onLogin={props.onLogin}
            onSetup={props.onSetup}
          />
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
