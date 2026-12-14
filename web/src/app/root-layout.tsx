import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useMe } from '@/hooks/use-data';
import { ApiError } from '@/lib/errors';
import { saveReturnHash } from '@/lib/return-hash';
import { Button } from '@/components/ui/button';
import { AppShell } from './app-shell';
import { AuthEffects } from './auth-effects';
import { BootSplash } from './boot-splash';

export function AuthGate() {
  const me = useMe();
  const [readyToLogin, setReadyToLogin] = useState(false);

  useEffect(() => {
    if (me.data && !me.data.data.authenticated) {
      saveReturnHash(window.location.hash);
      setReadyToLogin(true);
    }
  }, [me.data]);

  if (me.isPending) return <BootSplash />;

  if (me.isError) {
    return (
      <div className="sd-grid-bg flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-4">
        <div className="w-full max-w-[440px] rounded-md border border-danger/40 bg-surface p-5 shadow-panel">
          <div className="font-mono text-meta uppercase tracking-label text-danger">
            Session / Check failed
          </div>
          <h1 className="mt-1 text-title font-semibold text-text">无法读取会话</h1>
          <p className="mt-2 text-body text-muted">
            {me.error instanceof ApiError && me.error.status === 0
              ? '无法连接服务，请确认 subdeck 已启动。'
              : '会话检查失败，请稍后重试。'}
          </p>
          <Button className="mt-4" variant="primary" onClick={() => void me.refetch()}>
            重试
          </Button>
        </div>
      </div>
    );
  }

  if (!me.data?.data.authenticated) {
    if (!readyToLogin) return <BootSplash />;
    return <Navigate to="/login" replace />;
  }

  return (
    <>
      <AuthEffects />
      <AppShell />
    </>
  );
}
