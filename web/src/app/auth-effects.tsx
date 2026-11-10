import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { setUnauthorizedHandler } from '@/lib/api';
import { saveReturnHash } from '@/lib/return-hash';
import { secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';

/** 任意 API 401：清空敏感状态与缓存，回到登录页，保留 return hash。 */
export function AuthEffects() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      saveReturnHash(window.location.hash);
      secretVault.clear();
      queryClient.clear();
      toast.error('登录已失效，请重新登录');
      navigate('/login', { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, queryClient]);

  return null;
}
