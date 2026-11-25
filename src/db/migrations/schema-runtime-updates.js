import { db } from '../connection.js';
import { ensureColumn } from './mcp-schema.js';

/*
 * 2.5.0：MCP 巡检结果补充稳定错误码列，供管理端显示“鉴权失败/超时”等类别。
 * 幂等补列，不回填历史行（空串表示未知）；旧版本代码忽略该列，可直接回滚。
 */
/*
 * 非对话计量（1.33.0 P2）：五个纯增量计数列，旧库补 0，旧汇总不变。
 * audio_seconds / video_seconds 允许小数（WAV/MP3 时长估算），其余为整数。
 */
function ensureAiUsageCountersCharactersColumn() {
  ensureColumn('ai_usage_counters', 'characters', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureAiUsageCountersAudioSecondsColumn() {
  ensureColumn('ai_usage_counters', 'audio_seconds', 'REAL NOT NULL DEFAULT 0');
}

function ensureAiUsageCountersImagesColumn() {
  ensureColumn('ai_usage_counters', 'images', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureAiUsageCountersVideoSecondsColumn() {
  ensureColumn('ai_usage_counters', 'video_seconds', 'REAL NOT NULL DEFAULT 0');
}

function ensureAiUsageCountersEstimatedRequestsColumn() {
  ensureColumn('ai_usage_counters', 'estimated_requests', 'INTEGER NOT NULL DEFAULT 0');
}

/*
 * W2-D4 TVBox EPG / 台标模板（1.30.0）。只对 kind=tvbox_json 生效；
 * 空串表示未配置，公开输出保持 1.29.1 原样（逐字节一致）。
 */
function ensureResourcesTvboxEpgTemplateColumn() {
  ensureColumn('resources', 'tvbox_epg_template', "TEXT NOT NULL DEFAULT ''");
}

function ensureResourcesTvboxLogoTemplateColumn() {
  ensureColumn('resources', 'tvbox_logo_template', "TEXT NOT NULL DEFAULT ''");
}

/*
 * 访问日志的 AI 消耗指标列（1.13.0，参考 new-api 消费日志设计）。
 * 全部带默认值，老数据不动：历史行 model=''、tokens=0，展示层按空值渲染。
 * - model：映射后的生效模型（聚合下资源配置的 ai.model）；客户端原始请求的
 *   模型名不落列，见 detail.client_model（1.13.0 协议审查更正）；
 * - upstream_model：上游响应体里实际返回的模型名（与 model 不同时展示层追加显示）；
 * - input_tokens / output_tokens：上游 usage 报告的 token 数（流式 message_delta last-wins）；
 * - is_stream：本次请求是否流式（0/1）；
 * - first_byte_ms：首个上游数据帧到请求开始的毫秒数；非流式 = 收到完整响应体的时点。
 */
function ensureAccessLogsModelColumn() {
  ensureColumn('access_logs', 'model', "TEXT NOT NULL DEFAULT ''");
}

function ensureAccessLogsUpstreamModelColumn() {
  ensureColumn('access_logs', 'upstream_model', "TEXT NOT NULL DEFAULT ''");
}

function ensureAccessLogsInputTokensColumn() {
  ensureColumn('access_logs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureAccessLogsOutputTokensColumn() {
  ensureColumn('access_logs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureAccessLogsIsStreamColumn() {
  ensureColumn('access_logs', 'is_stream', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureAccessLogsFirstByteMsColumn() {
  ensureColumn('access_logs', 'first_byte_ms', 'INTEGER NOT NULL DEFAULT 0');
}

function createAccessLogsKindModelIndex() {
  db.exec('CREATE INDEX IF NOT EXISTS idx_access_logs_kind_model ON access_logs(kind, model);');
}

/*
 * S6-Opt-3：access_logs 的 3 个排序索引补 id DESC 作为稳定排序 tiebreak，
 * 让 ORDER BY created_at DESC, id DESC 直接走索引、不再生成临时 B 树。
 * 同名旧索引存在时 CREATE INDEX IF NOT EXISTS 不会升级定义，因此先按
 * PRAGMA index_xinfo 比对列+方向：只有真的不匹配才在一个事务里 DROP+CREATE；
 * 第二次启动零 DDL。DDL 全部是代码常量（不拼接外部输入）。
 */
const ACCESS_LOG_SORT_INDEXES = Object.freeze([
  Object.freeze({ name: 'idx_access_logs_created', columns: 'created_at DESC, id DESC' }),
  Object.freeze({
    name: 'idx_access_logs_kind_created',
    columns: 'kind, created_at DESC, id DESC',
  }),
  Object.freeze({
    name: 'idx_access_logs_target_created',
    columns: 'target_type, target_id, created_at DESC, id DESC',
  }),
]);
const ACCESS_LOG_SORT_INDEX_NAMES = new Set(ACCESS_LOG_SORT_INDEXES.map((item) => item.name));

function sortIndexSignature(name) {
  if (!ACCESS_LOG_SORT_INDEX_NAMES.has(name)) throw new Error('unknown_index_name');
  return db
    .prepare(`PRAGMA index_xinfo(${name})`)
    .all()
    .filter((row) => Number(row.key) === 1)
    .map((row) => `${String(row.name)}:${Number(row.desc) === 1 ? 'desc' : 'asc'}`);
}

function sortIndexNeedsUpgrade({ name, columns }) {
  const expected = columns.split(', ').map((part) => {
    const [column, direction] = part.split(' ');
    return `${column}:${direction === 'DESC' ? 'desc' : 'asc'}`;
  });
  const actual = sortIndexSignature(name);
  return (
    actual.length !== expected.length || actual.some((item, index) => item !== expected[index])
  );
}

function rebuildAccessLogSortIndexes() {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { name } of ACCESS_LOG_SORT_INDEXES) db.exec(`DROP INDEX IF EXISTS ${name}`);
    for (const { name, columns } of ACCESS_LOG_SORT_INDEXES) {
      db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON access_logs(${columns})`);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已随错误回滚 */
    }
    throw err;
  }
}

function upgradeAccessLogsSortIndexes() {
  if (!ACCESS_LOG_SORT_INDEXES.some(sortIndexNeedsUpgrade)) return;
  rebuildAccessLogSortIndexes();
}

export function run_ensureAiUsageCountersCharactersColumn() {
  ensureAiUsageCountersCharactersColumn();
}

export function run_ensureAiUsageCountersAudioSecondsColumn() {
  ensureAiUsageCountersAudioSecondsColumn();
}

export function run_ensureAiUsageCountersImagesColumn() {
  ensureAiUsageCountersImagesColumn();
}

export function run_ensureAiUsageCountersVideoSecondsColumn() {
  ensureAiUsageCountersVideoSecondsColumn();
}

export function run_ensureAiUsageCountersEstimatedRequestsColumn() {
  ensureAiUsageCountersEstimatedRequestsColumn();
}

export function run_ensureResourcesTvboxEpgTemplateColumn() {
  ensureResourcesTvboxEpgTemplateColumn();
}

export function run_ensureResourcesTvboxLogoTemplateColumn() {
  ensureResourcesTvboxLogoTemplateColumn();
}

export function run_ensureAccessLogsModelColumn() {
  ensureAccessLogsModelColumn();
}

export function run_ensureAccessLogsUpstreamModelColumn() {
  ensureAccessLogsUpstreamModelColumn();
}

export function run_ensureAccessLogsInputTokensColumn() {
  ensureAccessLogsInputTokensColumn();
}

export function run_ensureAccessLogsOutputTokensColumn() {
  ensureAccessLogsOutputTokensColumn();
}

export function run_ensureAccessLogsIsStreamColumn() {
  ensureAccessLogsIsStreamColumn();
}

export function run_ensureAccessLogsFirstByteMsColumn() {
  ensureAccessLogsFirstByteMsColumn();
}

export function run_createAccessLogsKindModelIndex() {
  createAccessLogsKindModelIndex();
}

export function run_upgradeAccessLogsSortIndexes() {
  upgradeAccessLogsSortIndexes();
}
