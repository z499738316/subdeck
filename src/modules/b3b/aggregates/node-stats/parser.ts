/*
 * 订阅正文解析入口（4.9.0）：按格式（mihomo / singbox）解析并汇总。
 * 只接受受支持格式；其他格式由调用方跳过，不进入这里。
 */
import { NodeStatsParseError, parseYamlProxies } from './parse-yaml.js';
import { parseSingboxOutbounds } from './parse-singbox.js';
import { summarizeNodes } from './summarize.js';

export const SUPPORTED_FORMATS: readonly string[] = Object.freeze(['mihomo', 'singbox']);

export function isSupportedFormat(formatId: unknown): boolean {
  return SUPPORTED_FORMATS.includes(String(formatId ?? ''));
}

interface ParseOptions {
  format?: unknown;
  clock?: () => number;
  timeoutMs?: unknown;
  isClosed?: (() => boolean) | null;
}

function createCheckpoint({ clock = Date.now, timeoutMs, isClosed }: ParseOptions) {
  const deadline = Number(clock()) + Number(timeoutMs);
  return async () => {
    if (typeof isClosed === 'function' && isClosed()) {
      throw new NodeStatsParseError('统计已关闭', 'aborted');
    }
    if (Number(clock()) > deadline) throw new NodeStatsParseError('解析超时', 'timeout');
    await new Promise((resolve) => setImmediate(resolve));
  };
}

/** 解析正文 → 摘要。超时抛 NodeStatsParseError('timeout')，结构不支持抛 parse_failed。 */
export async function parseSubscriptionContent(body: unknown, options: ParseOptions = {}) {
  const formatId = String(options.format ?? '');
  if (!isSupportedFormat(formatId)) throw new NodeStatsParseError('暂不支持解析', 'unsupported');
  const checkpoint = createCheckpoint(options);
  await checkpoint();
  const nodes =
    formatId === 'singbox'
      ? parseSingboxOutbounds(body)
      : await parseYamlProxies(body, { checkpoint });
  await checkpoint();
  return summarizeNodes(nodes, { checkpoint });
}

export { NodeStatsParseError };
