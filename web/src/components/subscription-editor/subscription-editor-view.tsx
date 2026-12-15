import { StatusLamp } from '@/components/common/status-lamp';
import { statusFromString } from '@/components/common/status-lamp-model';
import { TypeBadge } from '@/components/common/type-badge';
import {
  sourceKindLabel,
  sourceKindTitle,
  subscriptionSourceKind,
  type SubscriptionSourceKind,
} from '@/pages/aggregates/subscription-model';

function badgeTitle(kind: SubscriptionSourceKind, mergeSources?: string): string {
  if (kind === 'merge') {
    return `合并来源 · ${mergeSources === 'remoteFirst' ? '远程优先' : '本地优先'}`;
  }
  return sourceKindTitle(kind, mergeSources);
}

export function SubscriptionEditorBadges({
  kind,
  source,
  mergeSources,
}: {
  kind?: SubscriptionSourceKind;
  source?: string;
  mergeSources?: string;
}) {
  const resolved = kind ?? subscriptionSourceKind({ source, mergeSources });
  return (
    <TypeBadge
      code={badgeTitle(resolved, mergeSources)}
      label={sourceKindLabel(resolved)}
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
