/*
 * TVBox 生命周期常量（S6-6b-2 自 src/tvbox.js 移出）。
 * 数值与语义与 base 完全一致：远程拉取大小/超时/展开上限、多仓并发与重定向上限。
 */
export const TVBOX_MAX_BYTES = 10 * 1024 * 1024;
export const TVBOX_FETCH_TIMEOUT_MS = 25_000;
export const TVBOX_MAX_EXPANDED_SOURCES = 100;
export const MULTI_REPO_CONCURRENCY = 6;
export const MAX_REDIRECTS = 4;
