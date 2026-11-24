/*
 * 订阅体检既有私有目录桥（S6-6b-2）：把 probe/、run/ 两个私有目录的错误分类/
 * 探测内核/userinfo 解析与运行域工厂集中转出，供 core/ 内其他文件引用。
 * 本文件只做 import/re-export，不含领域逻辑；它是这两个目录的唯一 owner（PRIVATE_DIRS）。
 */
export { PROBE_ERROR_CODES, classifyProbeError } from '../probe/errors.js';
export { probeSubscriptionUrlWithDeps } from '../probe/probe.js';
export { parseSubscriptionUserInfo } from '../probe/userinfo.js';
export { createSubscriptionRunDomain } from '../run/index.js';
