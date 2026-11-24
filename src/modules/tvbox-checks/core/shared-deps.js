/*
 * TVBox 体检既有私有目录桥（S6-6b-2）：把 fetch/、run/ 两个私有目录的工厂
 * 集中转出，供 core/ 内其他文件引用。本文件只做 import/re-export，不含领域逻辑；
 * 它是这两个目录的唯一 owner（PRIVATE_DIRS）。
 */
export { createTvboxFetchDomain } from '../fetch/index.js';
export { createTvboxRunDomain } from '../run/index.js';
