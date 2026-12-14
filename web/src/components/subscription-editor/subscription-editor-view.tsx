import { StatusLamp } from '@/components/common/status-lamp';
import { statusFromString } from '@/components/common/status-lamp-model';
import { TypeBadge } from '@/components/common/type-badge';

export function SubscriptionEditorBadges({ source }: { source: 'remote' | 'local' }) {
  return (
    <TypeBadge
      code={source}
      label={source === 'remote' ? '远程' : '本地'}
      mono={false}
      className="shrink-0 overflow-hidden"
    />
  );
}

export function SubscriptionEditorStatus({ enabled }: { enabled: boolean }) {
  return (
    <StatusLamp
      status={statusFromString(enabled ? 'enabled' : 'disabled')}
      label={enabled ? '启用' : '停用'}
    />
  );
}
