import {
  findResourceById,
  findResourceRowById,
  updateResourceAiBudget,
  updateResourceAiKeyStrategy,
} from '../../db.js';
import { decryptSecret } from '../../infra/crypto.js';
import { budgetHasConfig, normalizeAiBudget } from '../../shared/ai/budget-config.js';
import {
  AI_UPSTREAM_KEY_MAX,
  createUpstreamKey,
  deleteUpstreamKey,
  listUpstreamKeys,
  updateUpstreamKey,
} from '../ai-gateway/service.js';
import { HttpError } from '../../errors.js';
import { budgetUsagePreview, requireAiModelResource } from './helpers.js';

/*
 * resources 的 AI 模型端点：Key 揭示、预算读写、上游多 Key CRUD。
 *
 * Key 解密失败固定 500 且不写审计；预算在 key strategy 非法时允许先写入预算
 * （保持迁移前的部分写入顺序）；审计只记录状态与数量，绝不包含 Key 值。
 * 工厂按 Key / 预算 / 上游 Key 拆分，避免单个工厂函数超出门禁上限。
 */
export function createResourceAiHandlers(deps) {
  return {
    ...createResourceAiKeyHandlers(deps),
    ...createResourceAiBudgetHandlers(deps),
    ...createResourceAiBudgetUpdateHandlers(deps),
    ...createResourceAiUpstreamKeyCreateHandlers(deps),
    ...createResourceAiUpstreamKeyMutationHandlers(deps),
  };
}

function createResourceAiKeyHandlers({ sendJson, audit }) {
  async function handleRevealResourceAiKey(req, res, { params }) {
    const resource = findResourceById(params[0]);
    if (!resource) throw new HttpError(404, 'AI 模型不存在');
    if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
    const row = findResourceRowById(resource.id);
    if (!row?.ai_key) {
      sendJson(res, 200, { apiKey: '' });
      return;
    }
    // decryptSecret 在密钥损坏或 secret.key 不匹配时返回 null，而不是抛异常。
    const apiKey = decryptSecret(row.ai_key);
    if (apiKey == null) {
      throw new HttpError(500, '已保存的 API Key 无法解密，请重新保存');
    }
    audit(req, 'ai.key_reveal', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
    });
    sendJson(res, 200, { apiKey });
  }

  function handleListResourceUpstreamKeys(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    sendJson(res, 200, {
      ...listUpstreamKeys(resource.id),
      max: AI_UPSTREAM_KEY_MAX,
      resource: { id: resource.id, name: resource.name },
    });
  }

  return { handleRevealResourceAiKey, handleListResourceUpstreamKeys };
}

function createResourceAiBudgetHandlers({ sendJson, budgetPayload }) {
  function handleGetResourceAiBudget(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    sendJson(res, 200, {
      budget: budgetPayload(resource.ai?.budget),
      keyStrategy: resource.ai?.keyStrategy === 'first' ? 'first' : 'rotate',
      usage: budgetUsagePreview(resource),
    });
  }

  return { handleGetResourceAiBudget };
}

function createResourceAiBudgetUpdateHandlers({ sendJson, readJson, audit, budgetPayload }) {
  async function handleUpdateResourceAiBudget(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    const body = await readJson(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'budget')) {
      throw new HttpError(400, '缺少预算配置');
    }
    const normalized = normalizeAiBudget(body.budget || {});
    if (normalized.errors.length) {
      throw new HttpError(400, normalized.errors[0], {
        errors: normalized.errors,
        errorDetails: normalized.errorDetails,
        code: 'invalid_ai_budget',
      });
    }
    const updatedBudget =
      body.budget === null || !budgetHasConfig(normalized.value)
        ? updateResourceAiBudget(resource.id, null)
        : updateResourceAiBudget(resource.id, normalized.value);
    let updated = updatedBudget;
    let strategyChanged = false;
    if (typeof body.keyStrategy === 'string' && body.keyStrategy.trim()) {
      const strategy = body.keyStrategy.trim();
      if (strategy !== 'rotate' && strategy !== 'first') {
        throw new HttpError(400, '上游密钥策略必须是 rotate 或 first', {
          code: 'invalid_ai_key_strategy',
        });
      }
      if (strategy !== (resource.ai?.keyStrategy || 'rotate')) {
        updated = updateResourceAiKeyStrategy(resource.id, strategy);
        strategyChanged = true;
      }
    }
    audit(req, 'resource.ai_budget_update', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: {
        budget: budgetPayload(updated.ai?.budget),
        keyStrategyChanged: strategyChanged,
      },
    });
    sendJson(res, 200, {
      budget: budgetPayload(updated.ai?.budget),
      keyStrategy: updated.ai?.keyStrategy === 'first' ? 'first' : 'rotate',
      usage: budgetUsagePreview(updated),
    });
  }

  return { handleUpdateResourceAiBudget };
}

function createResourceAiUpstreamKeyCreateHandlers({ sendJson, readJson, audit }) {
  async function handleCreateResourceUpstreamKey(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    const body = await readJson(req);
    const key = createUpstreamKey(resource.id, body);
    const list = listUpstreamKeys(resource.id);
    audit(req, 'resource.ai_upstream_key_create', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: {
        keyName: key.name,
        enabled: key.enabled,
        count: list?.count || 0,
      },
    });
    sendJson(res, 201, { key });
  }

  return { handleCreateResourceUpstreamKey };
}

function createResourceAiUpstreamKeyMutationHandlers({ sendJson, readJson, audit }) {
  async function handleUpdateResourceUpstreamKey(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    const body = await readJson(req);
    const before = findUpstreamKey(resource.id, params[1]);
    if (!before) throw new HttpError(404, '上游密钥不存在');
    const key = updateUpstreamKey(resource.id, params[1], body);
    const list = listUpstreamKeys(resource.id);
    audit(req, 'resource.ai_upstream_key_update', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: {
        keyName: key.name,
        enabled: key.enabled,
        keyChanged: Boolean(body.key !== undefined && body.key !== null && String(body.key).trim()),
        count: list?.count || 0,
      },
    });
    sendJson(res, 200, { key });
  }

  function handleDeleteResourceUpstreamKey(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    const before = findUpstreamKey(resource.id, params[1]);
    if (!before) throw new HttpError(404, '上游密钥不存在');
    deleteUpstreamKey(resource.id, params[1]);
    const list = listUpstreamKeys(resource.id);
    audit(req, 'resource.ai_upstream_key_delete', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: {
        keyName: before.name,
        enabled: before.enabled,
        count: list?.count || 0,
      },
    });
    sendJson(res, 200, { ok: true });
  }

  return { handleUpdateResourceUpstreamKey, handleDeleteResourceUpstreamKey };
}

function findUpstreamKey(resourceId, keyId) {
  return listUpstreamKeys(resourceId)?.items.find((item) => Number(item.id) === Number(keyId));
}
