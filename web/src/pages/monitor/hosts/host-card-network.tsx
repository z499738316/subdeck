import { ArrowDown, ArrowUp, ChartLine, Check, Copy, Globe, KeyRound, Loader2 } from 'lucide-react';
import type { HostItem } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { HostMoreMenu, type HostCardActions } from './host-card-parts';
import { hostIsHttps } from './hosts-command';
import {
  formatHostCapacity,
  formatHostDateTime,
  formatHostUptime,
  hostHasSample,
  hostLastReportText,
  hostRateParts,
} from './hosts-model';

function HostNetLive({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const up = hasSample ? hostRateParts(host.rateUp) : { value: '—', unit: '' };
  const down = hasSample ? hostRateParts(host.rateDown) : { value: '—', unit: '' };
  return (
    <div className="host-net-live">
      <div className="host-net-item">
        <span className="host-net-label">
          <ArrowUp aria-hidden className="size-[13px]" />
          上行
        </span>
        <span className="host-net-number">
          <span data-testid="host-net-up" className="host-net-value">
            {up.value}
          </span>
          {up.unit ? <span className="host-net-unit">{up.unit}</span> : null}
        </span>
      </div>
      <div className="host-net-item">
        <span className="host-net-label">
          <ArrowDown aria-hidden className="size-[13px]" />
          下行
        </span>
        <span className="host-net-number">
          <span data-testid="host-net-down" className="host-net-value">
            {down.value}
          </span>
          {down.unit ? <span className="host-net-unit">{down.unit}</span> : null}
        </span>
      </div>
    </div>
  );
}

function HostNetTotals({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const out = hasSample ? formatHostCapacity(host.last?.netTxTotalBytes) : '—';
  const incoming = hasSample ? formatHostCapacity(host.last?.netRxTotalBytes) : '—';
  return (
    <div className="host-net-total">
      <span className="host-net-totals">
        <span title="本次启动以来">
          <Globe aria-hidden className="size-[13px]" />
          出站{' '}
          <span data-testid="host-net-out" className="host-num">
            {out}
          </span>
        </span>
        <span title="本次启动以来">
          <Globe aria-hidden className="size-[13px]" />
          入站{' '}
          <span data-testid="host-net-in" className="host-num">
            {incoming}
          </span>
        </span>
      </span>
    </div>
  );
}

/** 网络区：上下行实时值与出站/入站累计；60 分钟曲线与图例已移除（02-ui v6）。 */
export function HostNetwork({ host }: { host: HostItem }) {
  return (
    <div data-slot="network" className="host-slot-network host-network">
      <HostNetLive host={host} />
      <HostNetTotals host={host} />
    </div>
  );
}

function CopyIcon({ copying, copied }: { copying: boolean; copied: boolean }) {
  if (copying) return <Loader2 aria-hidden className="size-4 animate-spin" />;
  if (copied) return <Check aria-hidden className="size-4 text-success" />;
  return <Copy aria-hidden className="size-4" />;
}

const SHORT_COPY_TITLE =
  '复制短命令（兼容 root/sudo；30 分钟内有效，仅能成功打开一次；勿在聊天或浏览器预览，打开即消耗；生成后直接到终端执行；重新生成会立即作废旧链接，勿重复生成）';
const SHORT_HTTPS_NOTE = '短命令需要 HTTPS；可在「更多」菜单或接入信息复制完整安装命令。';

function ShortCopyButton({
  host,
  actions,
  copying,
  copied,
}: {
  host: HostItem;
  actions: HostCardActions;
  copying: boolean;
  copied: boolean;
}) {
  const https = hostIsHttps();
  const noteId = `host-copy-short-https-${host.id}`;
  const state = copying ? 'loading' : copied ? 'copied' : https ? 'idle' : 'https';
  const title = !https ? '短命令需要 HTTPS' : copying ? '正在生成短命令…' : SHORT_COPY_TITLE;
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`复制短命令：${host.name}`}
        title={title}
        aria-describedby={https ? undefined : noteId}
        data-testid="host-copy-short"
        data-state={state}
        data-disabled-reason={https ? undefined : 'https'}
        disabled={copying || !https}
        aria-busy={copying || undefined}
        onClick={() => actions.onCopyShort(host)}
        className="shrink-0"
      >
        <CopyIcon copying={copying} copied={copied} />
      </Button>
      {https ? null : (
        <span id={noteId} className="sr-only">
          {SHORT_HTTPS_NOTE}
        </span>
      )}
    </>
  );
}

function HostFooterActions({
  host,
  actions,
  copying,
  copied,
}: {
  host: HostItem;
  actions: HostCardActions;
  copying: boolean;
  copied: boolean;
}) {
  return (
    <div data-testid="host-actions" className="host-footer-actions">
      <div className="host-actions-left">
        <ShortCopyButton host={host} actions={actions} copying={copying} copied={copied} />
        <Button
          variant="ghost"
          size="icon"
          aria-label={`接入信息：${host.name}`}
          title="接入信息"
          data-testid="host-access"
          onClick={() => actions.onAccess(host)}
          className="shrink-0"
        >
          <KeyRound aria-hidden className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`历史：${host.name}`}
          title="历史"
          data-testid="host-history"
          onClick={() => actions.onHistory(host)}
          className="shrink-0"
        >
          <ChartLine aria-hidden className="size-4" />
        </Button>
      </div>
      <div className="host-actions-right">
        <HostMoreMenu host={host} actions={actions} testId="host-menu" />
      </div>
    </div>
  );
}

/** 底部操作行：复制短命令 / 接入 / 历史 / 更多，均为 32（<900 40）图标按钮。 */
export function HostFooter({
  host,
  actions,
  copying,
  copied,
}: {
  host: HostItem;
  actions: HostCardActions;
  copying: boolean;
  copied: boolean;
}) {
  const hasSample = hostHasSample(host);
  const uptime = hasSample ? formatHostUptime(host.last?.uptimeSeconds) : '—';
  return (
    <div data-slot="footer" className="host-slot-footer host-footer">
      <div className="host-footer-meta">
        <span className="host-footer-left">
          运行 <span data-testid="host-uptime">{uptime}</span>
        </span>
        <span
          className="host-footer-right"
          data-testid="host-last-report"
          title={host.lastSeenAt ? formatHostDateTime(host.lastSeenAt) : '尚未上报'}
        >
          {hostLastReportText(host)}
        </span>
      </div>
      <HostFooterActions host={host} actions={actions} copying={copying} copied={copied} />
    </div>
  );
}
