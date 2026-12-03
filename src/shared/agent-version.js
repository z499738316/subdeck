/*
 * 采集器产物版本格式的唯一实现（C-10）。
 *
 * 构建脚本（scripts/build-agent.mjs）、产物下载路由（monitor-hosts/agent-assets.js）
 * 与安装命令生成（monitor-hosts/install-command.js）必须使用同一口径，避免构建出
 * 服务端拒绝下载的版本路径（如带预发布/构建元数据）。版本号本身来自 package.json。
 */
export const AGENT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

export function isAgentVersion(version) {
  return typeof version === 'string' && AGENT_VERSION_PATTERN.test(version);
}
