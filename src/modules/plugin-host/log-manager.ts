/* L2 插件日志管理器：写入限速、行缓冲、flush 与查询下载委托。 */
import { LOG_ENTRY_MAX_BYTES, LOG_FILE_MAX_BYTES, LOG_RATE_BYTES_PER_MIN } from './types.js';
import { LOG_LEVELS, sanitizeLogLine, truncateUtf8 } from './log-format.js';
import type { LogEntryView, LogLevel, LogManager, LogSource } from './log-format.js';
import {
  LOG_PATH_HELPERS,
  appendLogLine,
  isoNow,
  queryLogs,
  readLogDownload,
  rotateIfNeeded,
  safeLogBytes,
  trimLogDirectory,
} from './log-store.js';

type RateMap = Map<string, { windowStart: number; bytes: number }>;
interface StreamState {
  stdout: string;
  stderr: string;
  secrets: ReadonlyArray<string>;
}
type StreamMap = Map<string, StreamState>;

const MAX_LINES_PER_CHUNK = 128;
const CHUNK_OVERHEAD_BYTES = 16 * 1024;

function bucketOf(rate: RateMap, pluginId: string, now: number) {
  const bucket = rate.get(pluginId);
  return !bucket || now - bucket.windowStart >= 60_000 ? { windowStart: now, bytes: 0 } : bucket;
}

function createEntryWriter(
  dataDir: string,
  clock: () => number,
  rate: RateMap,
  width: 'normal' | 'raw',
): (
  pluginId: string,
  level: LogLevel,
  source: LogSource,
  message: string,
  secrets: ReadonlyArray<string>,
) => boolean {
  return (pluginId, level, source, message, secrets = []) => {
    if (!LOG_LEVELS.includes(level)) return false;
    const sanitized = sanitizeLogLine(message, secrets);
    const entry: LogEntryView = { time: isoNow(clock), level, source, message: sanitized };
    const line = Buffer.from(`${JSON.stringify(entry)}\n`, 'utf8');
    if (line.length > LOG_ENTRY_MAX_BYTES + 256) return false;
    const now = clock();
    const current = bucketOf(rate, pluginId, now);
    if (width === 'normal') {
      if (current.bytes + line.length > LOG_RATE_BYTES_PER_MIN) {
        rate.set(pluginId, current);
        return false;
      }
      current.bytes += line.length;
    }
    try {
      LOG_PATH_HELPERS.ensureDirs(dataDir, pluginId);
      rotateIfNeeded(dataDir, pluginId, line.length, clock);
      appendLogLine(dataDir, pluginId, line, LOG_FILE_MAX_BYTES + 512);
      rate.set(pluginId, current);
      trimLogDirectory(dataDir, pluginId, clock);
      return true;
    } catch {
      rate.set(pluginId, current);
      return false;
    }
  };
}

type SecretSource = ReadonlyArray<string> | (() => ReadonlyArray<string>);

function resolveSecrets(source: SecretSource | undefined): ReadonlyArray<string> {
  if (typeof source === 'function') return source();
  return source || [];
}

function createFeeder(
  streams: StreamMap,
  write: ReturnType<typeof createEntryWriter>,
  writeRaw: ReturnType<typeof createEntryWriter>,
  clock: () => number,
  rate: RateMap,
): LogManager['feed'] {
  return (pluginId, source, chunk, secrets = []) => {
    if (!chunk || chunk.length === 0) return;
    if (chunk.length > LOG_RATE_BYTES_PER_MIN) return;
    const now = clock();
    const current = bucketOf(rate, pluginId, now);
    const reserve = chunk.length + CHUNK_OVERHEAD_BYTES;
    if (current.bytes >= LOG_RATE_BYTES_PER_MIN) return;
    if (reserve > LOG_RATE_BYTES_PER_MIN - current.bytes) return;
    let state = streams.get(pluginId);
    if (!state) {
      state = { stdout: '', stderr: '', secrets: [] };
      streams.set(pluginId, state);
    }
    const combined = state[source] + chunk.toString('utf8');
    if (Buffer.byteLength(combined, 'utf8') > LOG_RATE_BYTES_PER_MIN) {
      state[source] = '';
      return;
    }
    current.bytes += reserve;
    rate.set(pluginId, current);
    const activeSecrets = resolveSecrets(secrets);
    state.secrets = activeSecrets;
    const level: LogLevel = source === 'stderr' ? 'error' : 'info';
    let cursor = 0;
    let lineCount = 0;
    for (;;) {
      const newline = combined.indexOf('\n', cursor);
      if (newline === -1) break;
      if (lineCount >= MAX_LINES_PER_CHUNK) {
        state[source] = '';
        return;
      }
      const line = combined.slice(cursor, newline);
      cursor = newline + 1;
      lineCount += 1;
      if (line) writeRaw(pluginId, level, source, line, activeSecrets);
    }
    const partial = combined.slice(cursor);
    if (partial.length > LOG_ENTRY_MAX_BYTES) {
      writeRaw(pluginId, level, source, truncateUtf8(partial, LOG_ENTRY_MAX_BYTES), activeSecrets);
      state[source] = '';
    } else {
      state[source] = partial;
    }
  };
}

function flushStreamsOf(
  streams: StreamMap,
  write: ReturnType<typeof createEntryWriter>,
  pluginId: string,
  fallbackSecrets: ReadonlyArray<string>,
): void {
  const state = streams.get(pluginId);
  if (!state) return;
  const secrets = [...new Set([...state.secrets, ...fallbackSecrets])];
  if (state.stdout) write(pluginId, 'info', 'stdout', state.stdout, secrets);
  if (state.stderr) write(pluginId, 'error', 'stderr', state.stderr, secrets);
  streams.delete(pluginId);
}

export function createLogManager(options: { dataDir: string; clock: () => number }): LogManager {
  const { dataDir, clock } = options;
  const rate: RateMap = new Map();
  const streamCache: StreamMap = new Map();
  const write = createEntryWriter(dataDir, clock, rate, 'normal');
  const writeRaw = createEntryWriter(dataDir, clock, rate, 'raw');
  const feed = createFeeder(streamCache, write, writeRaw, clock, rate);
  return {
    write,
    feed,
    flushStreams: (pluginId, secrets = []) => flushStreamsOf(streamCache, write, pluginId, secrets),
    query: (pluginId, query) => queryLogs(dataDir, pluginId, query),
    download: (pluginId) => readLogDownload(dataDir, pluginId),
    dropBuffers: (pluginId) => {
      streamCache.delete(pluginId);
      rate.delete(pluginId);
    },
    logBytes: (pluginId) => safeLogBytes(pluginId, dataDir),
  };
}
