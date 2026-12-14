import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';

export interface DirtyGuard {
  open: boolean;
  stay: () => void;
  discard: () => void;
}

/**
 * 路由级未保存守卫 + 硬刷新提示。
 * 页面自行渲染 DirtyGuardDialog，并把 open/stay/discard 接到弹窗上。
 */
export function useDirtyGuard(dirty: boolean): DirtyGuard {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search ||
        currentLocation.hash !== nextLocation.hash),
  );

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  return {
    open: blocker.state === 'blocked',
    stay: () => {
      if (blocker.state === 'blocked') blocker.reset();
    },
    discard: () => {
      if (blocker.state === 'blocked') blocker.proceed();
    },
  };
}
