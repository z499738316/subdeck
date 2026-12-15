import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  NOTIFICATION_EVENT_LABELS,
  missingWebhookUrl,
  readTestResult,
  toChannelView,
  type ChannelView,
} from './notify-model';

const SAVED_TEST_COOLDOWN_MS = 10_000;

function useChannelActions(channelId: number) {
  const queryClient = useQueryClient();
  const [testing, setTesting] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const runTest = async () => {
    if (testing || cooldown) return;
    setTesting(true);
    setNote(null);
    try {
      const result = readTestResult(await api.testNotificationChannel(channelId));
      setNote({
        tone: result.ok ? 'success' : 'error',
        text: result.hint ? `${result.message} ${result.hint}` : result.message,
      });
      setCooldown(true);
      window.setTimeout(() => setCooldown(false), SAVED_TEST_COOLDOWN_MS);
    } catch (error) {
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setTesting(false);
    }
  };

  const remove = async (): Promise<boolean> => {
    setDeleting(true);
    try {
      await api.deleteNotificationChannel(channelId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.notificationChannels });
      toast.success('通知渠道已删除');
      return true;
    } catch (error) {
      toast.error(errorMessage(error));
      return false;
    } finally {
      setDeleting(false);
    }
  };

  return { testing, cooldown, deleting, note, runTest, remove };
}

interface SummaryProps {
  view: ChannelView;
  toggling: boolean;
  note: { tone: 'success' | 'error'; text: string } | null;
  onToggle: (enabled: boolean) => void;
}

function ChannelSummary({ view, toggling, note, onToggle }: SummaryProps) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-body font-semibold text-text">{view.name}</span>
          <span className="rounded-xs border border-border-soft bg-surface-sunken px-1.5 py-0.5 text-meta text-muted">
            {view.typeLabel}
          </span>
          {view.legacy ? (
            <span className="text-meta text-danger">旧类型已下线，请删除或重建</span>
          ) : !view.configAvailable ? (
            <span className="text-meta text-warning">凭据不可用，请重新填写</span>
          ) : null}
          {missingWebhookUrl(view) ? (
            <span className="text-meta text-warning">未配置地址，无法发送</span>
          ) : null}
        </div>
        <span className="flex items-center gap-2 text-meta text-muted">
          {view.enabled ? '启用' : '停用'}
          <Switch
            checked={view.enabled}
            disabled={toggling || view.legacy}
            onCheckedChange={onToggle}
            aria-label={`${view.enabled ? '停用' : '启用'} ${view.name}`}
            data-testid={`action-toggle-channel-${view.id}`}
          />
        </span>
      </div>
      {view.maskedTarget ? (
        <p className="mt-1 truncate font-mono text-meta text-muted">{view.maskedTarget}</p>
      ) : null}
      <p className="mt-1 text-meta text-muted">
        {view.events.length
          ? view.events.map((event) => NOTIFICATION_EVENT_LABELS[event] ?? event).join('、')
          : '未订阅事件'}
        {view.lastTestAt ? ` · 最近测试 ${formatRelative(view.lastTestAt)}` : ''}
      </p>
      {note ? (
        <p
          role={note.tone === 'error' ? 'alert' : 'status'}
          className={
            note.tone === 'error' ? 'mt-1 text-meta text-danger' : 'mt-1 text-meta text-success'
          }
        >
          {note.text}
        </p>
      ) : null}
    </>
  );
}

function ChannelRowActions({
  view,
  testing,
  cooldown,
  onEdit,
  onTest,
  onDelete,
}: {
  view: ChannelView;
  testing: boolean;
  cooldown: boolean;
  onEdit: () => void;
  onTest: () => void;
  onDelete: () => void;
}) {
  const noUrl = missingWebhookUrl(view);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button
        variant="ghost"
        size="sm"
        onClick={onEdit}
        data-testid={`action-edit-channel-${view.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
      <Button
        variant="ghost"
        size="sm"
        loading={testing}
        disabled={testing || cooldown || view.legacy || noUrl}
        title={noUrl ? '未配置地址，无法发送' : cooldown ? '10 秒内只能测试一次' : undefined}
        onClick={onTest}
        data-testid={`action-test-channel-${view.id}`}
      >
        <Zap aria-hidden className="size-3.5" />
        {cooldown ? '稍后可测' : '发送测试'}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger"
        onClick={onDelete}
        data-testid={`action-delete-channel-${view.id}`}
      >
        <Trash2 aria-hidden className="size-3.5" />
        删除
      </Button>
    </div>
  );
}

export function ChannelRow({
  channel,
  onEdit,
}: {
  channel: NotificationChannelView;
  onEdit: () => void;
}) {
  const view = toChannelView(channel);
  const queryClient = useQueryClient();
  const { testing, cooldown, deleting, note, runTest, remove } = useChannelActions(view.id);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [toggling, setToggling] = useState(false);

  const toggle = async (enabled: boolean) => {
    setToggling(true);
    try {
      await api.setNotificationChannelEnabled(view.id, enabled);
      await queryClient.invalidateQueries({ queryKey: queryKeys.notificationChannels });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      className="border-b border-border-soft px-4 py-3 last:border-b-0"
      data-testid={`channel-row-${view.id}`}
    >
      <ChannelSummary view={view} toggling={toggling} note={note} onToggle={toggle} />
      <ChannelRowActions
        view={view}
        testing={testing}
        cooldown={cooldown}
        onEdit={onEdit}
        onTest={runTest}
        onDelete={() => setConfirmOpen(true)}
      />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="删除通知渠道？"
        description={`将删除「${view.name}」及其已保存凭据，此操作不可撤销；历史通知记录仍保留。`}
        confirmLabel="删除渠道"
        tone="danger"
        loading={deleting}
        onConfirm={async () => {
          if (await remove()) setConfirmOpen(false);
        }}
      />
    </div>
  );
}
