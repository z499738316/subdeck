import { CircleArrowUp } from 'lucide-react';
import type { HostItem } from '../monitor-types';
import { hostAutoUpdateEnabled, hostSupportsAutoUpdate, hostUpgrade } from './hosts-model';

/**
 * 接入信息顶部升级提示：只在主机采集器低于服务端当前发布版本时渲染。
 * 三变体：关（可在自动升级中开启）/ 开且采集器支持 / 开但采集器过旧需先手动升级。
 */
export function HostUpgradeNotice({
  host,
  latestVersion,
}: {
  host: HostItem;
  latestVersion: string;
}) {
  const upgrade = hostUpgrade(host, latestVersion);
  if (!upgrade) return null;
  const autoUpdate = hostAutoUpdateEnabled(host);
  const supported = hostSupportsAutoUpdate(host);
  const suffix = !autoUpdate
    ? '· 重新执行安装命令即升级；可在「自动升级」中开启'
    : supported
      ? '· 自动升级 开，下一次上报后自动升级'
      : '· 当前采集器不支持自动升级，需先手动执行一次安装命令升级到 2.9.0 或更高';
  return (
    <div
      data-testid="host-upgrade-notice"
      data-current-version={upgrade.current}
      data-latest-version={upgrade.latest}
      data-auto-update={autoUpdate ? 'true' : 'false'}
      data-supported={supported ? 'true' : 'false'}
      className="host-upgrade-notice"
    >
      <CircleArrowUp aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <p className="min-w-0 text-hint leading-relaxed text-warn">
        {'可升级 '}
        <span className="font-mono">{upgrade.latest}</span>
        {'（当前 '}
        <span className="font-mono">{upgrade.current}</span>
        {'）'}
        {suffix}
      </p>
    </div>
  );
}
