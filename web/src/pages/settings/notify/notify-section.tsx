import { ChannelPanel } from './channel-panel';
import { NotifyPolicyPanel } from './notify-policy-panel';
import { NotifyRecordsPanel } from './notify-records-panel';

export function NotifySection({
  dedupeMinutes,
  aggregateExpiryReminderDays,
}: {
  dedupeMinutes: number;
  aggregateExpiryReminderDays: number;
}) {
  return (
    <div data-testid="section-notify" className="flex flex-col gap-4">
      <NotifyPolicyPanel
        defaultDedupe={dedupeMinutes}
        defaultAggregateDays={aggregateExpiryReminderDays}
      />
      <ChannelPanel />
      <NotifyRecordsPanel />
    </div>
  );
}
