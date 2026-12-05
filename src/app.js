/*
 * 装配根门面（B6a）：默认入口导出 Fastify buildApp，不再静态 re-export 旧装配。
 * 旧 HTTP `createApp` 保留在 src/composition/app.js，仅 legacy-entry 动态加载。
 */
export { buildApp } from './composition/fastify-app.js';
