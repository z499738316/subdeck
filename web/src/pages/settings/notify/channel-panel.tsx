import { useQuery } from '@tanstack/react-query';
import { BellPlus } from 'lucide-react';
import { useState } from 'react';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import { ChannelDialog } from './channel-dialog';
import { ChannelRow } from './channel-row';
import { NOTIFICATION_EVENTS, isChannelType } from './notify-model';

const MAX_CHANNELS = 10;

function useChannelList() {
  return useQuery({
    queryKey: queryKeys.notificationChannels,
    queryFn: () => api.notificationChannels(),
  });
}

function ChannelList({
  channels,
  onEdit,
}: {
  channels: NotificationChannelView[];
  onEdit: (channel: NotificationChannelView) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border-soft bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-border-soft bg-surface-sunken px-4 py-3 text-meta uppercase tracking-label text-muted">
        <span>渠道</span>
        <span>状态与操作</span>
      </div>
      {channels.map((channel) => (
        <ChannelRow key={String(channel.id)} channel={channel} onEdit={() => onEdit(channel)} />
      ))}
    </div>
  );
}

function ChannelPanelBody({
  query,
  channels,
  full,
  onCreate,
  onEdit,
}: {
  query: ReturnType<typeof useChannelList>;
  channels: NotificationChannelView[];
  full: boolean;
  onCreate: () => void;
  onEdit: (channel: NotificationChannelView) => void;
}) {
  return (
    <>
      <p className="mb-3 text-meta text-muted">
        最多 {MAX_CHANNELS} 个渠道；每个渠道可订阅 {NOTIFICATION_EVENTS.length}
        类事件中的任意组合。凭据加密保存，页面只显示掩码。
      </p>
      {full ? (
        <p className="mb-3 rounded-sm border border-warning/40 bg-warning-soft px-3 py-2 text-meta text-warning">
          达到 {MAX_CHANNELS} 个渠道上限，删除不再使用的渠道后才能继续添加。
        </p>
      ) : null}
      {query.isPending ? <LoadingState label="正在读取通知渠道" /> : null}
      {query.isError ? (
        <ErrorState
          title="通知渠道读取失败"
          message={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.isSuccess && channels.length === 0 ? (
        <EmptyState
          title="还没有通知渠道"
          description="添加 Webhook 或邮件渠道后，即可接收阈值与失败提醒。"
          primary={
            <Button variant="secondary" size="sm" onClick={onCreate}>
              添加第一个渠道
            </Button>
          }
        />
      ) : null}
      {query.isSuccess && channels.length > 0 ? (
        <ChannelList channels={channels} onEdit={onEdit} />
      ) : null}
    </>
  );
}

export function ChannelPanel() {
  const query = useChannelList();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<NotificationChannelView | null>(null);
  const channels = (query.data?.data ?? []).filter((channel) =>
    isChannelType(String(channel.type ?? '')),
  );
  const full = channels.length >= MAX_CHANNELS;
  const existingNames = channels
    .filter((channel) => channel.id !== editing?.id)
    .map((channel) => String(channel.name ?? ''));

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  return (
    <SectionPanel
      title="通知渠道"
      meta={`${channels.length}/${MAX_CHANNELS}`}
      data-testid="panel-notify-channels"
      actions={
        <Button
          variant="primary"
          size="sm"
          onClick={openCreate}
          disabled={full}
          title={full ? '最多只能添加 10 个通知渠道' : undefined}
          data-testid="action-add-channel"
        >
          <BellPlus aria-hidden className="size-3.5" />
          添加渠道
        </Button>
      }
    >
      <ChannelPanelBody
        query={query}
        channels={channels}
        full={full}
        onCreate={openCreate}
        onEdit={(channel) => {
          setEditing(channel);
          setOpen(true);
        }}
      />
      <ChannelDialog
        open={open}
        channel={editing}
        existingNames={existingNames}
        onClose={() => setOpen(false)}
        onSaved={() => setOpen(false)}
      />
    </SectionPanel>
  );
}
