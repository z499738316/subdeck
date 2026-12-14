import { useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Download, Link2, Package } from 'lucide-react';
import type { HostInstallLink } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { HostCommandBlock } from './host-command-block';
import { formatHostDateTime } from './hosts-format';
import type { HostDownloadState, HostQuickActions, HostShortState } from './use-host-quick-access';

const SHORT_COMMANDS = [
  {
    kind: 'sudo' as const,
    title: '短命令（sudo 执行）',
    testId: 'host-command-short-sudo',
    copyLabel: '复制短命令（sudo）',
  },
  {
    kind: 'root' as const,
    title: '短命令（root 执行）',
    testId: 'host-command-short-root',
    copyLabel: '复制短命令（root）',
  },
];

function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function HostShortCommands({ link }: { link: HostInstallLink }) {
  const [copying, setCopying] = useState<'sudo' | 'root' | null>(null);
  const [manual, setManual] = useState<{ kind: 'sudo' | 'root'; value: string } | null>(null);

  async function copy(kind: 'sudo' | 'root') {
    setCopying(kind);
    const result = await copyText(link[kind], { sensitive: true });
    setCopying(null);
    if (result.ok) {
      toast.success('复制成功');
      setManual(null);
      return;
    }
    setManual({ kind, value: link[kind] });
  }

  return (
    <>
      {SHORT_COMMANDS.map((item) => (
        <HostCommandBlock
          key={item.kind}
          title={item.title}
          code={link[item.kind]}
          codeTestId={item.testId}
          copyLabel={item.copyLabel}
          copying={copying === item.kind}
          error={null}
          manualValue={manual?.kind === item.kind ? manual.value : null}
          onCopy={() => void copy(item.kind)}
          onRetryManual={() => void copy(item.kind)}
          onCloseManual={() => setManual(null)}
        />
      ))}
    </>
  );
}

function ShortLoading() {
  return (
    <p
      role="status"
      aria-busy="true"
      data-testid="host-short-panel"
      data-state="loading"
      className="text-meta text-dim"
    >
      正在生成短命令…
    </p>
  );
}

function ShortError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      data-testid="host-short-error"
      data-state="error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
    >
      {message}
    </p>
  );
}

function ShortExpired() {
  return (
    <p
      role="status"
      data-testid="host-short-expired"
      data-state="expired"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      短命令过期（30 分钟）。旧链接已失效，重新生成后再执行安装。
    </p>
  );
}

function ShortReadyPanel({ link }: { link: HostInstallLink }) {
  return (
    <div
      data-testid="host-short-panel"
      data-state="ready"
      className="mt-2.5 flex flex-col gap-2 border-t border-border-soft pt-2.5"
    >
      <p role="status" data-testid="host-short-validity" className="text-meta text-text-soft">
        30 分钟内有效 · 仅能成功打开一次 · 有效期至{' '}
        <span
          data-testid="host-short-expires-at"
          title={formatHostDateTime(link.expiresAt)}
          className="font-mono"
        >
          {formatClock(link.expiresAt)}
        </span>
      </p>
      <p data-testid="host-short-compat-note" className="text-hint text-dim">
        卡片默认复制兼容版：root 直接执行；非 root 有 sudo 时自动用 sudo。
      </p>
      <HostShortCommands link={link} />
      <p data-testid="host-short-version-note" className="text-hint text-dim">
        无 sudo 的 root 系统（OpenWrt/iStoreOS）用 root 版；有 sudo 的普通用户用 sudo
        版；卡片默认复制 兼容版。
      </p>
      <p data-testid="host-short-usage-note" className="text-hint text-dim">
        链接是一次性凭据，勿分享、勿在聊天或浏览器预览（打开即消耗）；生成后直接复制到终端执行。
      </p>
      <p data-testid="host-short-regen-note" className="text-hint text-dim">
        重新生成会立即作废旧链接，勿重复生成；执行报 404 或安装失败时再重新生成。
      </p>
    </div>
  );
}

function ShortPanel({ state }: { state: HostShortState }) {
  if (state.status === 'loading') return <ShortLoading />;
  if (state.status === 'error') return <ShortError message={state.message} />;
  if (state.status === 'expired') return <ShortExpired />;
  if (state.status !== 'ready') return null;
  return <ShortReadyPanel link={state.link} />;
}

function DownloadResult({ state, kind }: { state: HostDownloadState; kind: 'script' | 'bundle' }) {
  const statusId = kind === 'script' ? 'host-script-status' : 'host-bundle-status';
  const errorId = kind === 'script' ? 'host-script-error' : 'host-bundle-error';
  if (state.status === 'loading') {
    return (
      <p role="status" data-testid={statusId} className="text-meta text-dim">
        {kind === 'script' ? '正在下载安装脚本…' : '正在下载离线包…（约十余 MB）'}
      </p>
    );
  }
  if (state.status === 'done') {
    return (
      <p role="status" data-testid={statusId} className="text-meta text-success">
        <Check aria-hidden className="mr-1 inline size-3.5" />
        下载完成：<span className="break-all font-mono text-soft">{state.filename}</span>
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <p role="alert" data-testid={errorId} className="text-meta text-danger">
        {state.message}
      </p>
    );
  }
  return null;
}

function QuickRow({
  testId,
  title,
  description,
  action,
  children,
}: {
  testId: string;
  title: string;
  description: ReactNode;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-3 p-3 md:flex-row md:items-start md:justify-between md:gap-4"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-label font-medium text-text">{title}</p>
        <div className="space-y-1 text-meta leading-relaxed text-dim">{description}</div>
        {children}
      </div>
      <div className="shrink-0 md:pt-0.5 [&>button]:w-full md:[&>button]:w-auto">{action}</div>
    </div>
  );
}

function ShortRow({
  https,
  state,
  onGenerate,
}: {
  https: boolean;
  state: HostShortState;
  onGenerate: () => void;
}) {
  const label =
    state.status === 'loading'
      ? '生成中'
      : state.status === 'error'
        ? '重试生成'
        : state.status === 'ready' || state.status === 'expired'
          ? '重新生成'
          : '生成短命令';
  return (
    <QuickRow
      testId="host-quick-short"
      title="短命令"
      description={
        <>
          <p>
            一次性链接：30
            分钟内有效，仅能成功打开一次；勿在聊天或浏览器预览（打开即消耗），生成后直接复制到终端执行。
          </p>
          <p>重新生成会让旧链接立即失效，勿重复生成；执行报 404 或安装失败时再重新生成。</p>
        </>
      }
      action={
        <Button
          variant="secondary"
          size="sm"
          data-testid="host-short-action"
          data-state={state.status}
          data-disabled-reason={https ? undefined : 'https'}
          disabled={!https || state.status === 'loading'}
          title={https ? undefined : '需 HTTPS 连接'}
          loading={state.status === 'loading'}
          loadingLabel="生成中"
          onClick={onGenerate}
          className="gap-1.5"
        >
          <Link2 aria-hidden className="size-3.5" />
          {label}
        </Button>
      }
    >
      <ShortPanel state={state} />
    </QuickRow>
  );
}

function ScriptDescription() {
  return (
    <p>
      下载 .sh 后在主机执行 <code className="font-mono">sudo bash &lt;文件名&gt;</code>
      ；文件含 token，安装后删除。
    </p>
  );
}

function BundleDescription() {
  return (
    <p>
      解压后执行 <code className="font-mono">sudo sh install.sh</code>
      ，自动选架构；包内含 token，安装后删除。
    </p>
  );
}

function DownloadAction({
  kind,
  https,
  state,
  onDownload,
}: {
  kind: 'script' | 'bundle';
  https: boolean;
  state: HostDownloadState;
  onDownload: () => void;
}) {
  const loading = state.status === 'loading';
  return (
    <Button
      variant="secondary"
      size="sm"
      data-testid={kind === 'script' ? 'host-script-action' : 'host-bundle-action'}
      data-disabled-reason={https ? undefined : 'https'}
      disabled={!https || loading}
      title={https ? undefined : '需 HTTPS 连接'}
      loading={loading}
      loadingLabel="下载中"
      onClick={onDownload}
      className="gap-1.5"
    >
      {state.status === 'done' ? (
        <Check aria-hidden className="size-3.5" />
      ) : kind === 'script' ? (
        <Download aria-hidden className="size-3.5" />
      ) : (
        <Package aria-hidden className="size-3.5" />
      )}
      {loading ? '下载中' : kind === 'script' ? '下载安装脚本' : '下载离线包'}
    </Button>
  );
}

function DownloadRow({
  kind,
  https,
  state,
  onDownload,
}: {
  kind: 'script' | 'bundle';
  https: boolean;
  state: HostDownloadState;
  onDownload: () => void;
}) {
  return (
    <QuickRow
      testId={kind === 'script' ? 'host-quick-script' : 'host-quick-bundle'}
      title={kind === 'script' ? '安装脚本' : '离线安装包'}
      description={kind === 'script' ? <ScriptDescription /> : <BundleDescription />}
      action={<DownloadAction kind={kind} https={https} state={state} onDownload={onDownload} />}
    >
      <DownloadResult state={state} kind={kind} />
    </QuickRow>
  );
}

/** 接入信息「快捷接入」：短命令 / 安装脚本 / 离线包，三种入口互不阻塞。 */
export function HostQuickAccessSection({
  https,
  actions,
}: {
  https: boolean;
  actions: HostQuickActions;
}) {
  return (
    <section
      data-testid="host-quick-access"
      aria-labelledby="host-quick-access-title"
      className="flex flex-col gap-2"
    >
      <h3 id="host-quick-access-title" className="text-label font-semibold text-text-soft">
        快捷接入
      </h3>
      <div className="divide-y divide-border-soft rounded-md border border-border-soft bg-surface">
        <ShortRow https={https} state={actions.short} onGenerate={actions.generateShortLink} />
        <DownloadRow
          kind="script"
          https={https}
          state={actions.script}
          onDownload={actions.downloadScript}
        />
        <DownloadRow
          kind="bundle"
          https={https}
          state={actions.bundle}
          onDownload={actions.downloadBundle}
        />
      </div>
      {https ? null : (
        <p data-testid="host-quick-http-note" className="text-hint text-warn">
          当前不是 HTTPS：三种快捷方式不可用；完整命令在「高级」内，复制前需确认。
        </p>
      )}
    </section>
  );
}
