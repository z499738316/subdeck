import type { HostInstallCommand } from '@/lib/api-types';
import { api } from '@/lib/api';

/**
 * 安装命令基地址：当前 origin + 当前 pathname 的部署前缀（仅 /deck）。
 * 不读取 Host / X-Forwarded-*，避免被伪造头影响（02-ui §5.6、01 §7.4）。
 */
export function hostBaseUrl(
  location: Pick<Location, 'origin' | 'pathname'> = window.location,
): string {
  const pathname = location.pathname || '/';
  const prefix = pathname.startsWith('/deck') ? '/deck' : '';
  return `${location.origin}${prefix}`;
}

export function hostIsHttps(location: Pick<Location, 'protocol'> = window.location): boolean {
  return location.protocol === 'https:';
}

export function hostCommandBase(location?: Pick<Location, 'origin' | 'pathname'>): string {
  return hostBaseUrl(location ?? window.location);
}

export async function fetchHostInstallCommand(
  id: number | string,
  location?: Pick<Location, 'origin' | 'pathname'>,
): Promise<HostInstallCommand> {
  return api.hostInstallCommand(id, hostBaseUrl(location ?? window.location));
}

/** 展示用脱敏命令：只替换命令文本中的完整 token，不拼接/改写 shell。 */
export function maskHostCommand(command: string, tokenHint: string): string {
  const hint = tokenHint || 'hk_••••';
  return command.replace(/hk_[A-Za-z0-9]{20,}/g, hint);
}

export interface MaskedHostCommands {
  root: string;
  sudo: string;
  uninstall: string;
}

export function maskHostCommands(
  commands: HostInstallCommand,
  tokenHint: string,
): MaskedHostCommands {
  return {
    root: maskHostCommand(commands.root, tokenHint),
    sudo: maskHostCommand(commands.sudo, tokenHint),
    uninstall: maskHostCommand(commands.uninstall, tokenHint),
  };
}

/** 未读取完整命令前的占位预览：只说明操作，不包含可执行内容。 */
export function hostCommandPreview(tokenHint: string): MaskedHostCommands {
  const masked = tokenHint || 'hk_••••';
  const base = hostBaseUrl();
  const header = [
    '# 点击「复制」获取完整安装命令',
    `# 基地址 ${base}`,
    '# 版本化安装脚本路径 /api/host/agent/<version>/install.sh',
    `# 命令包含主机 token ${masked}`,
  ].join('\n');
  return {
    root: `${header}\n# 先下载安装脚本并校验 SHA-256，再执行`,
    sudo: `${header}\n# 先下载安装脚本并校验 SHA-256，再执行`,
    uninstall: `# 点击「复制」获取卸载命令\n# 基地址 ${base}\n# 卸载不需要 token；移除采集器、配置与调度`,
  };
}
