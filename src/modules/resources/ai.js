import { findResourceById, findResourceRowById } from '../../db.js';
import { decryptSecret } from '../../infra/crypto.js';
import {
  AI_UPSTREAM_KEY_MAX,
  clearUpstreamKeyCooldown,
  createUpstreamKey,
  deleteUpstreamKey,
  findUpstreamKeyEntry,
  listUpstreamKeys,
  orderUpstreamKeys,
  testAiUpstreamKey,
  updateUpstreamKey,
} from '../ai-gateway/service.js';
import { HttpError } from '../../errors.js';
import { budgetUsagePreview, requireAiModelResource } from './helpers.js';

const keyTestInFlight = new Set();
// 全局并发上限：不同密钥也可能同时发真实上游请求（R16），限制总在途数量。
const KEY_TEST_GLOBAL_LIMIT = 4;
let keyTestGlobalInFlight = 0;

function keyTestFlightKey(resourceId, keyId) {
  return `${Number(resourceId)}:${Number(keyId)}`;
}

function keyTestPayload(resourceId, keyId, result) {
  const list = listUpstreamKeys(resourceId);
  const key = list?.items.find((item) => Number(item.id) === Number(keyId)) || null;
  return { ...result, key };
}

/** 单密钥测试（AC-09～AC-13）：只认路径 keyId 与可选 body.modelRowId。 */
function createResourceAiUpstreamKeyTestHandlers({ sendJson, readJson, audit }) {
  return {
    async handleTestResourceUpstreamKey(req, res, { params }) {
      const resource = requireAiModelResource(params[0]);
      const body = await readJson(req).catch(() => ({}));
      const keyId = params[1];
      const flight = keyTestFlightKey(resource.id, keyId);
      if (keyTestInFlight.has(flight)) {
        throw new HttpError(409, '这把密钥正在测试中', { code: 'upstream_key_test_in_flight' });
      }
      if (keyTestGlobalInFlight >= KEY_TEST_GLOBAL_LIMIT) {
        throw new HttpError(409, '密钥测试请求过多，请稍后再试', {
          code: 'upstream_key_test_busy',
        });
      }
      const entry = findUpstreamKeyEntry(resource.id, keyId);
      if (!entry || entry.key == null) {
        throw new HttpError(404, '上游密钥不存在', { code: 'upstream_key_not_found' });
      }
      keyTestInFlight.add(flight);
      keyTestGlobalInFlight += 1;
      let result;
      try {
        result = await testAiUpstreamKey({
          config: resource.ai,
          apiKey: entry.key,
          modelRowId: body?.modelRowId,
        });
      } finally {
        keyTestInFlight.delete(flight);
        keyTestGlobalInFlight -= 1;
      }
      if (result.ok) clearUpstreamKeyCooldown(resource.id, keyId);
      audit(req, 'resource.ai_upstream_key_test', {
        targetType: 'resource',
        targetId: resource.id,
        targetName: resource.name,
        detail: {
          keyId: Number(keyId),
          keyName: entry.row.name,
          ok: Boolean(result.ok),
          status: Number(result.status) || 0,
          errorKind: String(result.errorKind || ''),
          durationMs: Number(result.latencyMs) || 0,
        },
      });
      sendJson(res, 200, keyTestPayload(resource.id, keyId, result));
    },
  };
}

/*
 * resources 的 AI 模型端点：Key 揭示、预算只读、上游密钥有序列表 CRUD。
 *
 * Key 解密失败固定 500 且不写审计；资源级预算自 1a 起只读；审计只记录状态与数量，
 * 绝不包含 Key 值。工厂按 Key / 预算 / 上游 Key 拆分，避免单个工厂函数超出门禁上限。
 */
export function createResourceAiHandlers(deps) {
  return {
    ...createResourceAiKeyHandlers(deps),
    ...createResourceAiBudgetHandlers(deps),
    ...createResourceAiBudgetUpdateHandlers(),
    ...createResourceAiUpstreamKeyCreateHandlers(deps),
    ...createResourceAiUpstreamKeyMutationHandlers(deps),
    ...createResourceAiUpstreamKeyOrderHandlers(deps),
    ...createResourceAiUpstreamKeyTestHandlers(deps),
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

/*
 * 资源级预算自 P1a 1a 起停止配置与执行（01 §3.7）：
 * GET 保留旧值只读（旧数据/回滚）；PUT 停用并返回 400；仅聚合预算继续执行。
 */
function createResourceAiBudgetHandlers({ sendJson, budgetPayload }) {
  function handleGetResourceAiBudget(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    sendJson(res, 200, {
      budget: budgetPayload(resource.ai?.budget),
      usage: budgetUsagePreview(resource),
      readOnly: true,
    });
  }

  return { handleGetResourceAiBudget };
}

function createResourceAiBudgetUpdateHandlers() {
  async function handleUpdateResourceAiBudget() {
    throw new HttpError(400, '资源级预算已停止配置，请改为配置每个模型的预算（仅保存，暂不执行）', {
      code: 'ai_resource_budget_disabled',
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
    sendJson(res, 201, { ...list, max: AI_UPSTREAM_KEY_MAX, key });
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
    sendJson(res, 200, { ...list, max: AI_UPSTREAM_KEY_MAX, key });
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
    sendJson(res, 200, { ok: true, ...list, max: AI_UPSTREAM_KEY_MAX });
  }

  return { handleUpdateResourceUpstreamKey, handleDeleteResourceUpstreamKey };
}

function createResourceAiUpstreamKeyOrderHandlers({ sendJson, readJson, audit }) {
  async function handleReorderResourceUpstreamKeys(req, res, { params }) {
    const resource = requireAiModelResource(params[0]);
    const body = await readJson(req);
    const list = orderUpstreamKeys(resource.id, body?.ids);
    const payload = {
      ...list,
      max: AI_UPSTREAM_KEY_MAX,
      resource: { id: resource.id, name: resource.name },
    };
    audit(req, 'resource.ai_upstream_keys_reorder', {
      targetType: 'resource',
      targetId: resource.id,
      targetName: resource.name,
      detail: { count: payload.count || 0 },
    });
    sendJson(res, 200, payload);
  }

  return { handleReorderResourceUpstreamKeys };
}

function findUpstreamKey(resourceId, keyId) {
  return listUpstreamKeys(resourceId)?.items.find((item) => Number(item.id) === Number(keyId));
}
