import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LogOut, Settings2, User } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api } from '@/lib/api';
import { secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';

export function AccountMenu({ username, compact }: { username: string; compact?: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api.logout(),
    onSettled: () => {
      secretVault.clear();
      queryClient.clear();
      navigate('/login', { replace: true });
    },
    onError: () => {
      toast.warn('退出请求未完成，本地会话已清理');
    },
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size={compact ? 'icon' : 'md'}
          className={compact ? 'size-10' : 'size-10 gap-2 px-0 xl:w-auto xl:px-2'}
          aria-label={`账号 ${username}`}
          title={`账号 ${username}`}
        >
          <User aria-hidden className="size-4" />
          {compact ? null : <span className="max-xl:hidden text-label">{username || '账号'}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        <DropdownMenuLabel>当前账号</DropdownMenuLabel>
        <div className="px-2 pb-1.5 font-mono text-label text-text">{username || '—'}</div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/settings')}>
          <Settings2 aria-hidden className="size-3.5" />
          设置
        </DropdownMenuItem>
        <DropdownMenuItem destructive disabled={logout.isPending} onSelect={() => logout.mutate()}>
          <LogOut aria-hidden className="size-3.5" />
          {logout.isPending ? '正在退出…' : '退出登录'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
