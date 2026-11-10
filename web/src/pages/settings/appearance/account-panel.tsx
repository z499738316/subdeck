import { useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';

export function AccountPanel({ username }: { username: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);

  const logout = async () => {
    setLoading(true);
    try {
      await api.logout();
    } catch {
      toast.warn('退出请求未完成，本地会话已清理');
    } finally {
      secretVault.clear();
      queryClient.clear();
      setLoading(false);
      navigate('/login', { replace: true });
    }
  };

  return (
    <SectionPanel title="登录状态" meta="当前账号" data-testid="panel-account">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-body font-semibold text-text">{username || '—'}</p>
          <p className="mt-1 text-meta text-muted">
            退出登录后需要重新验证；已保存的会话令牌会同时清理。
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          loading={loading}
          onClick={() => void logout()}
          data-testid="action-logout"
        >
          <LogOut aria-hidden className="size-3.5" />
          退出登录
        </Button>
      </div>
      {username ? null : (
        <p role="alert" className="mt-2 text-meta text-danger">
          当前账号信息读取失败，可刷新页面重试。
        </p>
      )}
    </SectionPanel>
  );
}
