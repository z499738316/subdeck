import {
  aiEndpointInfo,
  buildAiEndpointUrl,
  defaultAiEndpoints,
  normalizeAiEndpointType,
} from '../../shared/ai/protocol/index.js';
import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { moduleLogger } from '../../infra/logger.js';

function normalizeEndpoint(item) {
  if (!item || typeof item !== 'object') return null;
  const typeResult = normalizeAiEndpointType(item.type);
  if (typeResult.error) return null;
  const type = typeResult.value;
  const info = aiEndpointInfo(type);
  const path = String(item.path || info?.defaultPath || '').trim();
  if (!path) return null;
  const method = String(item.method || info?.defaultMethod || 'POST').toUpperCase();
  // 端点属于模型行后新增展示名：迁移/镜像必须保留已有 name，缺失时按内置短名补齐，
  // 否则每次启动都会把 ai_endpoints 镜像里的 name 剥掉（二次启动不幂等）。
  const name = String(item.name || info?.short || type).trim();
  return {
    name,
    type,
    path,
    method: method === 'GET' ? 'GET' : 'POST',
  };
}

function deriveEndpoints(row, isTts, rawEndpointsText) {
  // TTS 由 migrateTtsResources 负责；未发布的单厂商 volc-tts/speaker 结构
  // 不能在这里被改写成默认对话端点，否则会丢失“需重新保存”的证据。
  if (isTts && (rawEndpointsText === '' || /volc-tts/i.test(rawEndpointsText))) {
    return null;
  }
  let endpoints = [];
  let derived = false;
  if (row.ai_endpoints) {
    try {
      const list = JSON.parse(row.ai_endpoints);
      if (Array.isArray(list)) {
        endpoints = list.map(normalizeEndpoint).filter(Boolean);
      }
    } catch {
      /* 损坏的端点配置按 protocol 重新派生 */
    }
  }
  if (!endpoints.length) {
    // TTS 端点缺失属于不可迁移结构，保留原值交给 migrateTtsResources 标记。
    if (isTts) return null;
    endpoints = defaultAiEndpoints(row.ai_protocol || 'anthropic');
    derived = true;
  }
  return { endpoints, derived };
}

function migrateRow(row, update) {
  const isTts = String(row.ai_model_type || '').trim() === 'tts';
  const rawEndpointsText = String(row.ai_endpoints || '');
  const result = deriveEndpoints(row, isTts, rawEndpointsText);
  if (!result) return false;
  let { endpoints } = result;
  const baseUrl = String(row.ai_base_url || '').trim();
  let nextBaseUrl = baseUrl;
  // 只迁移旧资源（端点为空、按 protocol 派生）。已经显式保存的端点保持原样，
  // 这样新格式里手填的相对路径不会在每次重启时被改写。
  if (result.derived && baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        endpoints = endpoints.map((endpoint) => ({
          ...endpoint,
          path: new URL(buildAiEndpointUrl(baseUrl, endpoint.path)).pathname || '/',
        }));
        nextBaseUrl = `${parsed.origin}${parsed.search || ''}`;
      }
    } catch {
      /* 地址无效时保留原值，保存时由接口校验提示 */
    }
  }
  const serialized = JSON.stringify(endpoints);
  if (serialized === row.ai_endpoints && nextBaseUrl === baseUrl) return false;
  update.run(serialized, nextBaseUrl, row.id);
  return true;
}

/*
 * 1.14 之前的 AI 资源用 ai_protocol + 带路径的 base URL 表示上游，
 * ai_endpoints 为空数组。新的 new-api 风格把接口地址收敛为 origin，
 * 完整路径放进每条端点（例如 https://api.deepseek.com +
 * anthropic/v1/messages）。迁移只处理端点为空或损坏的旧资源，已经显式
 * 保存的端点保持原样；对旧数据是幂等的，重复执行不会再次变化。
 */
export function migrateAiEndpoints({ logger = dbLogger } = {}) {
  const rows = db
    .prepare(
      `SELECT id, ai_protocol, ai_endpoints, ai_base_url, ai_model_type
         FROM resources WHERE kind = 'ai_model'`,
    )
    .all();
  const update = db.prepare('UPDATE resources SET ai_endpoints = ?, ai_base_url = ? WHERE id = ?');
  let migrated = 0;
  for (const row of rows) {
    if (migrateRow(row, update)) migrated += 1;
  }
  if (migrated) {
    moduleLogger(LOG_MODULE, logger).info('已把 AI 模型的端点配置迁移为显式路径', { migrated });
  }
}
