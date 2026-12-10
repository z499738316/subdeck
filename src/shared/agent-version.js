/*
 * 采集器产物版本与格式的唯一实现（C-10，3.0-B0 解耦）。
 *
 * 应用版本（package.json version）可以是预发布/构建元数据；采集器产物路径
 * `/api/v1/host/agent/<x.y.z>/*`、安装命令、升级比较与签名逻辑要求严格三段。
 * 采集器版本跟随正式应用版本：正式发布由 scripts/release.mjs --strict 同步
 * （AGENT_VERSION = 新版本）；预发布不更新，保持最近正式版。
 * 构建脚本（scripts/build-agent.mjs）、产物下载路由（src/modules/b4/agent/assets.js）
 * 与安装命令生成（monitor-hosts/install-command.js）必须使用同一口径。
 */
export const AGENT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** 采集器产物版本：严格 x.y.z；正式版与 package.json 一致，预发布保持最近正式版。 */
export const AGENT_VERSION = '4.17.0';

/** 是否为严格三段 x.y.z 版本字符串。 @param {unknown} version @returns {boolean} */
export function isAgentVersion(version) {
  return typeof version === 'string' && AGENT_VERSION_PATTERN.test(version);
}
