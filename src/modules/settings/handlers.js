import {
  getSettingsForClient,
  readAiConfig,
  updateSettings,
  validateVersionRetention,
} from '../../settings.js';
import { settingsUpdateAudit } from '../../audit-detail.js';
import { cleanupAllResourceVersions } from '../../versions.js';
import { HttpError } from '../../errors.js';

/*
 * 核心 settings handler（GET / PUT /ai-key）。
 *
 * 只做响应编排；AI Key 的加解密留在 src/settings.js，审计 detail 由
 * src/audit-detail.js 生成，只记录 set / cleared / updated 状态，绝不含 Key 值。
 * 状态页、保留策略、公开地址等语义不变；版本清理仍在响应后异步触发。
 */
export function createSettingsHandlers(deps) {
  return {
    ...createSettingsReadHandlers(deps),
    ...createSettingsUpdateHandlers(deps),
  };
}

function createSettingsReadHandlers({ sendJson, audit, mcpPublicInfo }) {
  async function handleGetSettings(req, res) {
    sendJson(res, 200, { settings: getSettingsForClient(), ...mcpPublicInfo(req) });
  }

  async function handleRevealAiKey(req, res) {
    const { apiKey } = readAiConfig();
    audit(req, 'ai.key_reveal', {
      targetType: 'settings',
      targetName: 'AI 助手',
    });
    sendJson(res, 200, { apiKey });
  }

  return { handleGetSettings, handleRevealAiKey };
}

function createSettingsUpdateHandlers({ sendJson, readJson, audit, mcpPublicInfo }) {
  async function handleUpdateSettings(req, res) {
    const body = await readJson(req);
    const retention = validateVersionRetention(body);
    if (!retention.ok) {
      // 保留策略非法时整个保存不生效，原值保持不变。
      throw new HttpError(400, retention.message, { code: 'invalid_retention' });
    }
    const beforeSettings = getSettingsForClient();
    const beforeApiKey = readAiConfig().apiKey;
    const settings = updateSettings(body);
    const afterApiKey = readAiConfig().apiKey;
    audit(req, 'settings.update', {
      targetType: 'settings',
      targetName: '系统设置',
      detail: settingsUpdateAudit(beforeSettings, settings, {
        input: body,
        beforeApiKey,
        afterApiKey,
      }),
    });
    sendJson(res, 200, { settings, ...mcpPublicInfo(req) });
    if (
      retention.value.versionRetentionCount !== undefined ||
      retention.value.versionRetentionDays !== undefined
    ) {
      // 保存成功后立即按新策略全库清理一次；异步执行，不阻塞响应。
      setImmediate(() => {
        try {
          cleanupAllResourceVersions();
        } catch {
          /* 清理失败由 versions 模块记录日志，下次清理重试 */
        }
      });
    }
  }

  return { handleUpdateSettings };
}
