import { RefreshCw, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp, type LampStatus } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatDateTime } from '@/lib/format';
import { holidayYearRange, type HolidayRemote } from './holiday-model';
import { useHolidayRemote } from './use-holiday-remote';

const REFRESH_INTERVAL_OPTIONS = [6, 12, 24, 48, 72, 168];

function remoteStatusView(remote: HolidayRemote): { status: LampStatus; label: string } {
  if (!remote.enabled) return { status: 'idle', label: '已关闭' };
  if (remote.conflictYears.length) return { status: 'error', label: '存在冲突' };
  if (remote.rows.some((row) => row.status === 'stale'))
    return { status: 'warn', label: '缓存已过期' };
  if (remote.rows.some((row) => row.lastError)) return { status: 'warn', label: '部分失败' };
  if (remote.rows.some((row) => row.status === 'fresh')) return { status: 'ok', label: '远程正常' };
  if (remote.rows.some((row) => row.status === 'not_published'))
    return { status: 'idle', label: '未发布' };
  if (remote.lastError) return { status: 'error', label: '远程异常' };
  return { status: 'idle', label: '未获取' };
}

function RemoteFacts({ remote }: { remote: HolidayRemote }) {
  return (
    <>
      <p className="text-meta text-muted">
        主源 holiday-cn（jsDelivr → GitHub raw）· 备用 timor.tech · 仅 HTTPS · host 白名单只读
      </p>
      <div className="mt-2 grid grid-cols-2 gap-2 text-meta sm:grid-cols-4">
        <div>
          <span className="text-muted">最近刷新</span>
          <p className="text-text">
            {remote.lastAttempt ? formatDateTime(remote.lastAttempt) : '—'}
          </p>
        </div>
        <div>
          <span className="text-muted">下次刷新</span>
          <p className="text-text">
            {remote.enabled && remote.nextRefreshAt ? formatDateTime(remote.nextRefreshAt) : '—'}
          </p>
        </div>
        <div>
          <span className="text-muted">覆盖年份</span>
          <p className="text-text">{holidayYearRange(remote.windowYears)}</p>
        </div>
        <div>
          <span className="text-muted">刷新间隔</span>
          <p className="text-text">{remote.refreshHours}h</p>
        </div>
      </div>
    </>
  );
}

interface ControlsProps {
  remote: HolidayRemote;
  busy: string | null;
  cooldownLeft: number;
  onToggle: (enabled: boolean) => void;
  onHours: (hours: number) => void;
  onRefresh: () => void;
  onClear: () => void;
}

function RemoteActionButtons({
  enabled,
  refreshing,
  working,
  cooldownLeft,
  onRefresh,
  onClear,
}: {
  enabled: boolean;
  refreshing: boolean;
  working: boolean;
  cooldownLeft: number;
  onRefresh: () => void;
  onClear: () => void;
}) {
  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="sm"
        loading={refreshing}
        disabled={working || !enabled || cooldownLeft > 0}
        onClick={onRefresh}
        data-testid="action-refresh-holidays"
      >
        <RefreshCw aria-hidden className="size-3.5" />
        {!enabled ? '已关闭' : cooldownLeft > 0 ? `${cooldownLeft}s 后可再次刷新` : '立即刷新'}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={working}
        onClick={onClear}
        data-testid="action-clear-holiday-cache"
      >
        <Trash2 aria-hidden className="size-3.5" />
        清除远程缓存
      </Button>
    </>
  );
}

function RemoteControls({
  remote,
  busy,
  cooldownLeft,
  onToggle,
  onHours,
  onRefresh,
  onClear,
}: ControlsProps) {
  const working = busy !== null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <label
        htmlFor="holiday-remote-enabled"
        className="flex items-center gap-2 text-meta text-text"
      >
        远程拉取
        <Switch
          id="holiday-remote-enabled"
          checked={remote.enabled}
          disabled={working}
          onCheckedChange={onToggle}
          data-testid="field-holiday-remote-enabled"
        />
      </label>
      <label className="flex items-center gap-1.5 text-meta text-muted">
        间隔
        <NativeSelect
          className="w-[92px]"
          value={String(remote.refreshHours)}
          disabled={working || !remote.enabled}
          aria-label="远程刷新间隔"
          data-testid="field-holiday-refresh-hours"
          onChange={(event) => onHours(Number(event.target.value))}
        >
          {REFRESH_INTERVAL_OPTIONS.map((hours) => (
            <option key={hours} value={hours}>
              {hours}h
            </option>
          ))}
        </NativeSelect>
      </label>
      <RemoteActionButtons
        enabled={remote.enabled}
        refreshing={busy === 'refresh'}
        working={working}
        cooldownLeft={cooldownLeft}
        onRefresh={onRefresh}
        onClear={onClear}
      />
    </div>
  );
}

export function HolidayRemotePanel({
  remote,
  onChanged,
}: {
  remote: HolidayRemote;
  onChanged: () => Promise<unknown>;
}) {
  const status = remoteStatusView(remote);
  const holiday = useHolidayRemote(onChanged);

  return (
    <SectionPanel
      title="远程节假日数据"
      meta={<StatusLamp status={status.status} label={status.label} />}
      data-testid="panel-holiday-remote"
    >
      <RemoteFacts remote={remote} />
      <RemoteControls
        remote={remote}
        busy={holiday.busy}
        cooldownLeft={holiday.cooldownLeft}
        onToggle={holiday.toggle}
        onHours={holiday.setHours}
        onRefresh={holiday.refresh}
        onClear={() => holiday.setConfirmOpen(true)}
      />
      {remote.conflictYears.length ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          远程数据跨年冲突：{remote.conflictYears.join('、')}，已回退内置表。
        </p>
      ) : null}
      {remote.lastError && remote.enabled ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          最近错误：{remote.lastError.year ?? '—'} · {remote.lastError.code || 'error'}
          {remote.lastError.host ? ` · ${remote.lastError.host}` : ''}
        </p>
      ) : null}
      <ConfirmDialog
        open={holiday.confirmOpen}
        onOpenChange={holiday.setConfirmOpen}
        title="清除远程缓存？"
        description="将删除已下载的远程节假日缓存，下次刷新会重新拉取；手动覆盖表和内置表不受影响。"
        confirmLabel="清除缓存"
        loading={holiday.busy === 'cache'}
        onConfirm={holiday.clearCache}
      />
    </SectionPanel>
  );
}
