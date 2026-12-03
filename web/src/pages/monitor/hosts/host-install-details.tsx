import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

const SUPPORT_LINES = [
  'systemd：Debian 12/13、Ubuntu LTS、CentOS 7+/Stream。',
  'OpenWrt：procd 优先，procd 不可用时 cron 兜底；root 直接执行，不要求 sudo；无 bash 用卡片默认兼容版或 sh 执行 .sh。',
  '群晖 DSM 7 / DSM 6：cron，需开启 SSH 并以管理员执行；/tmp 常为 noexec，由安装脚本自动处理。',
  '架构仅 64 位 Linux：x86_64 → linux-amd64，aarch64 → linux-arm64；32 位 ARM 与非 Linux 不支持。',
  '需要 sha256sum 或 openssl 之一校验；下载工具要求 curl 或 GNU wget（强制 HTTPS 证书校验、禁止重定向），busybox wget 与 uclient-fetch 不支持。',
  '每 60 秒上报一次；重复安装幂等，只保留一套调度；卸载移除采集器、配置与调度。',
];

const FAILURE_LINES: { text: string; testId?: string }[] = [
  {
    text: '非 root 且无 sudo：提示「需要 root 或 sudo 权限」并非零退出，不写采集器/配置/调度；短链接已使用需重新复制。',
    testId: 'host-install-nosudo',
  },
  {
    text: '临时目录不可执行（noexec，如群晖 /tmp）：自动改用私有可执行目录；无法自动切换时提示 TMPDIR=/可写卷 重试并非零退出，不留半安装。',
    testId: 'host-install-noexec',
  },
  { text: '非 HTTPS 基地址：拒绝下载并非零退出，不降级为 HTTP。' },
  {
    text: '下载失败 / 404 / 截断 / 超时 / 3xx 重定向：非零退出，不执行半截脚本。',
  },
  {
    text: '下载工具不支持强制 HTTPS 与禁重定向（busybox wget / uclient-fetch）：下载前拒绝并提示改用 curl 或 GNU wget。',
  },
  { text: '清单缺失或哈希不匹配：写入前中止，不安装。' },
  { text: '无 sha256sum / openssl：写入前拒绝，不跳过校验。' },
  { text: '不支持的系统或架构：下载/写入前拒绝并提示支持矩阵。' },
  { text: '调度安装失败：清理本次安装并非零退出。' },
  {
    text: '首次试报 401：清理安装，主机保持待接入；400 保留调度并提示校正 NTP；网络错误稍后重试。',
  },
  { text: '旧安装命令 404：非零失败，不静默安装错误版本；重新复制新命令。' },
];

function DetailList({
  title,
  lines,
}: {
  title: string;
  lines: { text: string; testId?: string }[];
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-label font-medium text-text-soft">{title}</p>
      <ul className="list-disc space-y-1 pl-5 text-meta text-muted">
        {lines.map((line) => (
          <li key={line.text} data-testid={line.testId}>
            {line.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 支持范围与安装失败处理（默认折叠）。 */
export function HostInstallDetails() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid="host-install-details"
          className="flex w-full items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-left text-label text-text-soft hover:bg-surface-hover"
        >
          支持范围与安装失败处理
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 px-3 pt-3">
        <DetailList title="支持范围" lines={SUPPORT_LINES.map((text) => ({ text }))} />
        <DetailList title="安装失败处理" lines={FAILURE_LINES} />
      </CollapsibleContent>
    </Collapsible>
  );
}
