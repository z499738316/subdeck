import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router-dom';
import { useMe } from '@/hooks/use-data';
import { readReturnHash } from '@/lib/return-hash';
import { BootSplash } from '@/app/boot-splash';
import { AuthBrandPanel, AuthFooter, AuthUnavailable } from './login-brand';
import { LoginPanel } from './login-forms';
import { loginSchema, setupSchema, type LoginValues, type SetupValues } from './login-schemas';
import { toPath, useAuthMutations } from './use-auth-mutations';

export default function LoginPage() {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [setupMode, setSetupMode] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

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
    setSetupMode,
  });

  useEffect(() => {
    setFormError(null);
    setShowPassword(false);
    loginForm.reset();
    setupForm.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSetup]);

  if (me.isPending) return <BootSplash />;
  if (me.isError) return <AuthUnavailable onRetry={() => void me.refetch()} />;
  if (me.data?.authenticated) return <Navigate to={toPath(readReturnHash())} replace />;

  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <div className="flex flex-1 flex-col lg:flex-row">
        <AuthBrandPanel version={me.data?.version ?? ''} />
        <LoginPanel
          isSetup={isSetup}
          initialized={initialized}
          formError={formError}
          busy={loginMutation.isPending || setupMutation.isPending}
          showPassword={showPassword}
          loginForm={loginForm}
          setupForm={setupForm}
          onTogglePassword={() => setShowPassword((value) => !value)}
          onSwitch={setSetupMode}
          onLogin={(values) => {
            setFormError(null);
            loginMutation.mutate(values);
          }}
          onSetup={(values) => {
            setFormError(null);
            setupMutation.mutate(values);
          }}
        />
      </div>
      <AuthFooter
        icpNumber={me.data?.icpNumber ?? ''}
        policeNumber={me.data?.policeNumber ?? ''}
        version={me.data?.version ?? ''}
      />
    </div>
  );
}
