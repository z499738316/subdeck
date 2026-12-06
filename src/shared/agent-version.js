/*
 * 采集器产物版本与格式的唯一实现（C-10，3.0-B0 解耦）。
 *
 * 应用版本（package.json version）可以是预发布/构建元数据；采集器产物路径
 * `/api/host/agent/<x.y.z>/*`、安装命令、升级比较与签名逻辑要求严格三段。
 * 因此采集器版本独立为 AGENT_VERSION，不从 package.json 推导。
 * 构建脚本（scripts/build-agent.mjs）、产物下载路由（monitor-hosts/agent-assets.js）
 * 与安装命令生成（monitor-hosts/install-command.js）必须使用同一口径。
 */
export const AGENT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** 采集器产物版本：严格 x.y.z，与 package.json 应用版本解耦（B0 固定 3.0.0）。 */
export const AGENT_VERSION = '3.1.0';

export function isAgentVersion(version) {
  return typeof version === 'string' && AGENT_VERSION_PATTERN.test(version);
}
