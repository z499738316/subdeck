import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { useMe } from '@/hooks/use-data';
import { AccountPanel } from './account-panel';
import { PasswordPanel } from './password-panel';
import { TwoFactorPanel } from './two-factor-panel';
import { ThemePanel } from './theme-panel';

export function AppearanceSection() {
  const me = useMe();
  const username = typeof me.data?.data.username === 'string' ? me.data.data.username : '';
  const loading = me.isPending;

  return (
    <div data-testid="section-appearance" className="flex flex-col gap-4">
      <ThemePanel />
      <div className="grid gap-4 xl:grid-cols-2">
        {loading ? (
          <SectionPanel title="登录状态">
            <LoadingState variant="line" label="正在读取账号信息" />
          </SectionPanel>
        ) : (
          <AccountPanel username={username} />
        )}
        {loading ? (
          <SectionPanel title="管理员账号与密码">
            <LoadingState variant="line" label="正在读取账号信息" />
          </SectionPanel>
        ) : (
          <PasswordPanel currentUsername={username} />
        )}
        <TwoFactorPanel />
      </div>
    </div>
  );
}
