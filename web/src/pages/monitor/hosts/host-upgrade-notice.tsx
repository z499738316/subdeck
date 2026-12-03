import { CircleArrowUp } from 'lucide-react';
import type { HostItem } from '@/lib/api-types';
import { hostUpgrade } from './hosts-model';

/**
 * 接入信息顶部升级提示：只在主机采集器低于服务端当前发布版本时渲染。
 * 一行短文案；无 CTA、无自动升级；升级入口是重新执行任一安装命令。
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
  return (
    <div
      data-testid="host-upgrade-notice"
      data-current-version={upgrade.current}
      data-latest-version={upgrade.latest}
      className="host-upgrade-notice"
    >
      <CircleArrowUp aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <p className="min-w-0 text-hint leading-relaxed text-warn">
        {'可升级 '}
        <span className="font-mono">{upgrade.latest}</span>
        {'（当前 '}
        <span className="font-mono">{upgrade.current}</span>
        {'）· 重新执行安装命令即升级，不自动升级'}
      </p>
    </div>
  );
}
