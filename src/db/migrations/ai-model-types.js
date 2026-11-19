import { inferAiModelType } from '../../shared/ai/protocol/index.js';
import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { errText, moduleLogger } from '../../infra/logger.js';

/*
 * 1.33.0：旧 AI 资源没有模型类型。启动时对 kind=ai_model 且类型为空的行
 * 执行一次回填，顺序为端点语义 → 模型名关键词 → chat；重复启动幂等，
 * 不触碰 id / 名称 / 端点 / baseUrl / Key / 计费 / 预算 / 密钥策略。
 * JSON 损坏按 chat 处理，迁移失败不阻塞启动。
 */
export function migrateAiModelTypes({ logger = dbLogger, parseAiEndpointList } = {}) {
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, ai_model_type, ai_endpoints, ai_model
           FROM resources WHERE kind = 'ai_model'`,
      )
      .all();
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('AI 模型类型回填跳过', { error: errText(error) });
    return;
  }
  const update = db.prepare('UPDATE resources SET ai_model_type = ? WHERE id = ?');
  let migrated = 0;
  for (const row of rows) {
    if (String(row.ai_model_type || '').trim()) continue;
    const modelType = inferAiModelType({
      endpoints: parseAiEndpointList(row.ai_endpoints),
      model: row.ai_model || '',
    });
    update.run(modelType, row.id);
    migrated += 1;
  }
  if (migrated) {
    moduleLogger(LOG_MODULE, logger).info('已为 AI 模型回填默认类型', { migrated });
  }
}
