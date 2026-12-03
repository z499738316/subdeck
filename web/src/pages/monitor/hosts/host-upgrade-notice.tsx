import { CircleArrowUp } from 'lucide-react';
import type { HostItem } from '@/lib/api-types';
import { hostUpgrade } from './hosts-model';

/**
 * 接入信息顶部升级提示：只在主机采集器低于服务端当前发布版本时渲染。
 * 无 CTA、无自动升级；升级入口就是下方现有短命令 / 安装脚本 / 离线包 / 完整命令。
 */
export function HostUpgradeNotice({
  host,
  latestVersion,
  https,
}: {
  host: HostItem;
  latestVersion: string;
  https: boolean;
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
      <div className="min-w-0 space-y-1">
        <p className="text-hint font-semibold text-warn">
          {'可升级 '}
          <span className="font-mono">{upgrade.latest}</span>
        </p>
        <p className="text-hint leading-relaxed text-text-soft">
          {'当前采集器 '}
          <span className="font-mono">{upgrade.current}</span>
          {`。重新执行下方${https ? '任一安装命令' : '完整安装命令'}即升级，不自动升级；不更换 token、不修改主机记录。`}
        </p>
      </div>
    </div>
  );
}
