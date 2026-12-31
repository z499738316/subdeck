/*
 * 订阅链接弹窗「完整配置」分区：仅列出已配置模板的客户端，按固定顺序展示链接与受保护复制。
 * 地址行只显示掩码（token=****），真实链接仅在点击复制时由服务端生成到局部变量。
 */
import type { Aggregate } from './aggregate-types';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { aggregateHasEnabledKey } from './aggregate-token';
import { InlineNote } from './ui-bits';
import {
  fullConfigClientList,
  fullConfigLinkPath,
  fullConfigLinkRequest,
  type FullConfigClient,
} from './full-config-model';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';

function FullConfigLinkRow({
  aggregate,
  client,
  label,
}: {
  aggregate: Aggregate;
  client: FullConfigClient;
  label: string;
}) {
  const protectedMode = aggregateHasEnabledKey(aggregate);
  const copy = useAggregateLinkCopy(aggregate, {
    request: fullConfigLinkRequest(client),
    protected: protectedMode,
  });
  const base = aggregate.publicPath || '暂无公开路径';
  const path = aggregate.publicPath ? fullConfigLinkPath(aggregate.publicPath, client) : base;
  const address = protectedMode && aggregate.publicPath ? `${path}&token=****` : path;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2">
      <div className="min-w-0">
        <div className="text-body font-medium text-text">{label}</div>
        <div className="break-all font-mono text-meta text-muted">{address}</div>
      </div>
      <ProtectedCopyButton
        copy={copy}
        objectLabel={label}
        protectedLabel="复制完整配置链接"
        publicLabel="复制完整配置链接"
        variant="secondary"
        data-testid={`action-full-config-copy-${client}`}
      />
    </div>
  );
}

export function FullConfigLinks({ aggregate }: { aggregate: Aggregate }) {
  const clients = fullConfigClientList(aggregate.config);
  return (
    <section
      aria-labelledby="full-config-links-title"
      data-testid="full-config-links"
      className="flex flex-col gap-2 border-t border-border-soft pt-4"
    >
      <h3 id="full-config-links-title" className="text-label font-semibold text-text">
        完整配置
      </h3>
      <p className="text-hint text-dim">
        {'每条客户端一条链接：/sub/<slug>?full=1&target=<client>，返回节点与模板合并配置。'}
      </p>
      {clients.length === 0 ? (
        <InlineNote>未配置完整配置模板；在聚合编辑器「规则配置 / 完整配置」中编辑模板。</InlineNote>
      ) : (
        <div className="flex flex-col gap-1">
          {clients.map((client) => (
            <FullConfigLinkRow
              key={client.id}
              aggregate={aggregate}
              client={client.id}
              label={client.label}
            />
          ))}
        </div>
      )}
      <p className="text-hint text-dim">
        Surge、Quantumult X 的节点支持可能少于纯节点；Shadowrocket 内嵌节点未经真机验证。
      </p>
    </section>
  );
}
