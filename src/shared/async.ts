/**
 * 异步休眠（跨域单副本，S6-Opt-5 D2）；调用方负责中断/超时语义。
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
