import type { HostInstallCommand } from '../monitor-types';
import { api } from '@/lib/api';

/**
 * 安装命令基地址：当前 origin + 构建期部署前缀（`import.meta.env.BASE_URL`）。
 * 不嗅探 pathname、不读取 Host / X-Forwarded-*（01 §6.3、02-ui §5.6）。
 */
export function hostBaseUrl(location: Pick<Location, 'origin'> = window.location): string {
  const prefix = import.meta.env.BASE_URL.replace(/\/+$/, '');
  return `${location.origin}${prefix}`;
}

export function hostIsHttps(location: Pick<Location, 'protocol'> = window.location): boolean {
  return location.protocol === 'https:';
}

export function hostCommandBase(location?: Pick<Location, 'origin'>): string {
  return hostBaseUrl(location ?? window.location);
}

export async function fetchHostInstallCommand(
  id: number | string,
  location?: Pick<Location, 'origin'>,
): Promise<HostInstallCommand> {
  const response = await api.hostInstallCommand(id, hostBaseUrl(location ?? window.location));
  return response.data;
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
    '# 版本化安装脚本路径 /api/v1/host/agent/<version>/install.sh',
    `# 命令包含主机 token ${masked}`,
  ].join('\n');
  return {
    root: `${header}\n# 先下载安装脚本并校验 SHA-256，再执行`,
    sudo: `${header}\n# 先下载安装脚本并校验 SHA-256，再执行`,
    uninstall: `# 点击「复制」获取卸载命令\n# 基地址 ${base}\n# 卸载不需要 token；移除采集器、配置与调度`,
  };
}
