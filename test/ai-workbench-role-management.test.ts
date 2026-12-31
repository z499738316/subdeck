/*
 * 角色管理 API（AC-07…AC-12 / AC-11，Phase 4 批 5）：
 * GET /roles 扩展、POST / PATCH /:id / DELETE /:id 成功路径、字段校验固定文案、
 * CAS、内置保护、最后启用保护、触发器引用、可见性残留、改名级联、审计与限流。
 * 临时 DATA_DIR（subdeck-pat-* 由 createPatContext 创建并用后清理）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import { syncForensicsBuiltinRoles } from '../src/modules/ai-workbench/forensics/role-sync.js';
import type { PlatformDatabase } from '../src/types/db.js';

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Row = Record<string, unknown>;

const BASE = '/api/v1/ai-workbench';

function dbOf(pat: PatCtx): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function jsonOf(res: { payload: string }): Record<string, unknown> {
  return JSON.parse(res.payload) as Record<string, unknown>;
}

function errorOf(res: { payload: string }): {
  code: string;
  message: string;
  fieldErrors: Array<{ path: string; message: string }>;
} {
  return (
    JSON.parse(res.payload) as {
      error: {
        code: string;
        message: string;
        fieldErrors: Array<{ path: string; message: string }>;
      };
    }
  ).error;
}

function addCapability(pat: PatCtx, toolName: string, roleVisibility: string): void {
  dbOf(pat)
    .prepare(
      `INSERT INTO ai_workbench_capabilities
         (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
          enabled, description_override, role_visibility, source, schema_hash, stale, created_at, updated_at)
       VALUES (?, ?, 'GET', '/api/v1/test', '这是一个用于测试的二十个字符以上的能力描述文本', '{}', 'read', 0,
               1, NULL, ?, 'route', '', 0, 0, 0)`,
    )
    .run(toolName, `aiwbP4b5Op_${toolName}`, roleVisibility);
}

function visibilityOf(pat: PatCtx, toolName: string): string {
  const row = dbOf(pat)
    .prepare('SELECT role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?')
    .get(toolName) as { role_visibility: string } | undefined;
  return String(row?.role_visibility);
}

function addTrigger(pat: PatCtx, name: string, agentId: number, enabled: number): void {
  dbOf(pat)
    .prepare(
      `INSERT INTO ai_workbench_triggers
         (name, type, schedule, event_key, filter, agent_id, prompt_template, delivery, enabled,
          dedupe, created_by, created_at, updated_at)
       VALUES (?, 'cron', '0 8 * * *', NULL, '{}', ?, '巡检一下', '{}', ?, '{}', 'proposal', 0, 0)`,
    )
    .run(name, agentId, enabled);
}

function auditRows(pat: PatCtx, action: string): Row[] {
  return pat.db
    .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id')
    .all(action)
    .map((row: Row) => ({ ...row, detail: JSON.parse(String(row.detail)) }));
}

async function createRole(pat: PatCtx, body: Record<string, unknown>) {
  return pat.request('POST', `${BASE}/roles`, { body });
}

async function assertMinimalRoleCreation(pat: PatCtx): Promise<void> {
  const minimal = await createRole(pat, {
    name: 'aiwb-p4b5-翻译助手',
    systemPrompt: '翻译助手提示词',
  });
  assert.equal(minimal.statusCode, 201, minimal.body);
  const created = (jsonOf(minimal) as { data: Row }).data;
  assert.equal(created.name, 'aiwb-p4b5-翻译助手');
  assert.equal(created.builtin, false);
  assert.equal(created.enabled, true);
  assert.equal(created.modelOverride, null);
  assert.equal(created.systemPrompt, '翻译助手提示词');
  assert.deepEqual(created.toolPolicy, []);
  assert.deepEqual(created.budgetPolicy, {});
  assert.equal(created.revision, 1);
  assert.match(
    String(minimal.headers.location),
    new RegExp(`/api/v1/ai-workbench/roles/${created.id}$`),
  );
}

async function assertFullRoleCreation(pat: PatCtx): Promise<void> {
  const full = await createRole(pat, {
    name: 'aiwb-p4b5-配置·助手',
    systemPrompt: '完整字段提示词',
    modelOverride: 'deepseek-chat',
    toolPolicy: ['search_knowledge', 'list_resources', 'search_knowledge'],
    budgetPolicy: { rounds: 10, dailyTokens: 500000 },
    enabled: true,
  });
  assert.equal(full.statusCode, 201, full.body);
  const fullItem = (jsonOf(full) as { data: Row }).data;
  assert.equal(fullItem.modelOverride, 'deepseek-chat');
  assert.deepEqual(fullItem.toolPolicy, ['search_knowledge', 'list_resources']);
  assert.deepEqual(fullItem.budgetPolicy, { rounds: 10, dailyTokens: 500000 });
}

async function assertCreatedRoleAudits(pat: PatCtx): Promise<void> {
  const audits = auditRows(pat, 'ai.agent.created');
  assert.equal(audits.length, 2);
  assert.equal(audits[0].target_type, 'ai_agent');
  assert.equal(audits[0].target_name, 'aiwb-p4b5-翻译助手');
  assert.deepEqual(audits[0].detail, {
    builtin: false,
    toolCount: 0,
    modelOverrideSet: false,
    budgetKeys: [],
  });
  assert.equal(
    JSON.stringify(audits[1].detail).includes('deepseek-chat'),
    false,
    'detail 不含模型值',
  );
  assert.equal(JSON.stringify(audits[1]).includes('完整字段提示词'), false, 'detail 不含提示词');
  assert.deepEqual(audits[1].detail, {
    builtin: false,
    toolCount: 2,
    modelOverrideSet: true,
    budgetKeys: ['dailyTokens', 'rounds'],
  });
}

async function assertVisibilityResidueOnCreate(pat: PatCtx): Promise<void> {
  // 可见性残留：能力名单含「残留E」→ 同名创建 409，且名单保持 ['残留E']。
  addCapability(pat, 'aiwb_p4b5_write_e', JSON.stringify(['残留E']));
  const residue = await createRole(pat, { name: '残留E', systemPrompt: '提示词' });
  assert.equal(residue.statusCode, 409, residue.body);
  assert.equal(errorOf(residue).code, 'agent_visibility_residue');
  assert.equal(errorOf(residue).message, '该名称仍有能力可见性残留，请先在能力面板清理');
  assert.equal(visibilityOf(pat, 'aiwb_p4b5_write_e'), JSON.stringify(['残留E']));
  const count = dbOf(pat)
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_agents WHERE name = '残留E'")
    .get() as { n: number };
  assert.equal(Number(count.n), 0);
}

test('AC-08：创建自定义角色（最小体 / 全字段 / 缺省值 / 审计 / 可见性残留）', async (t) => {
  const pat = await createPatContext(t);
  await assertMinimalRoleCreation(pat);
  await assertFullRoleCreation(pat);
  await assertCreatedRoleAudits(pat);
  await assertVisibilityResidueOnCreate(pat);
});

async function assertCreateRoleRateLimit(t: Parameters<typeof createPatContext>[0]): Promise<void> {
  // 限流：独立 subject/实例，第 31 次 429（校验失败的请求同样计入路由限流）。
  const pat2 = await createPatContext(t);
  for (let index = 0; index < 30; index += 1) {
    const res = await createRole(pat2, {
      name: `aiwb-p4b5-限流${index}`,
      systemPrompt: '提示词',
    });
    assert.equal(res.statusCode, 201, `第 ${index + 1} 次应成功：${res.body}`);
  }
  const thirtyFirst = await createRole(pat2, { name: 'aiwb-p4b5-限流30', systemPrompt: 'x' });
  assert.equal(thirtyFirst.statusCode, 429, thirtyFirst.body);
}

const INVALID_ROLE_CREATE_CASES: Array<[Record<string, unknown>, number, string, string?]> = [
  [{ name: '安全审计员', systemPrompt: 'x' }, 409, 'agent_name_conflict'],
  [{ name: 'a', systemPrompt: 'x' }, 422, '角色名称需为 2–64 个字符'],
  [{ name: 'a'.repeat(65), systemPrompt: 'x' }, 422, '角色名称需为 2–64 个字符'],
  [
    { name: '坏？名', systemPrompt: 'x' },
    422,
    '角色名称只能包含文字、数字、空格、下划线、连字符和间隔号',
  ],
  [{ name: '--', systemPrompt: 'x' }, 422, '角色名称不能只是符号或空白'],
  [{ name: '123', systemPrompt: 'x' }, 422, '角色名称不能是纯数字编号'],
  [{ name: 'sk-abcDefGhIjKlMnOp', systemPrompt: 'x' }, 422, '角色名称不能包含密钥或令牌样式的内容'],
  [{ name: 'aiwb-p4b5-提示词空', systemPrompt: '' }, 422, '提示词长度需在 1–8000 个字符'],
  [
    { name: 'aiwb-p4b5-提示词长', systemPrompt: 'a'.repeat(8001) },
    422,
    '提示词长度需在 1–8000 个字符',
  ],
  [
    { name: 'aiwb-p4b5-提示词凭据', systemPrompt: '使用 sk-abcDefGhIjKlMnOp' },
    422,
    '提示词不能包含密钥或令牌样式的内容',
  ],
  [{ name: 'aiwb-p4b5-提示词字符', systemPrompt: 'a\u202Eb' }, 422, '提示词包含不支持的字符'],
  [
    { name: 'aiwb-p4b5-模型地址', systemPrompt: 'x', modelOverride: 'https://example.com' },
    422,
    '模型名只能包含字母、数字、下划线、点、冒号、斜杠和连字符，不能是地址',
  ],
  [
    { name: 'aiwb-p4b5-模型空格', systemPrompt: 'x', modelOverride: 'a b' },
    422,
    '模型名只能包含字母、数字、下划线、点、冒号、斜杠和连字符，不能是地址',
  ],
  [
    { name: 'aiwb-p4b5-模型凭据', systemPrompt: 'x', modelOverride: 'sk-abcDefGhIjKlMnOp' },
    422,
    '模型名不能包含密钥或令牌样式的内容',
  ],
  [
    { name: 'aiwb-p4b5-模型Bearer', systemPrompt: 'x', modelOverride: 'Bearer abc' },
    422,
    '模型名只能包含字母、数字、下划线、点、冒号、斜杠和连字符，不能是地址',
  ],
  [
    { name: 'aiwb-p4b5-工具写', systemPrompt: 'x', toolPolicy: ['delete_resource'] },
    422,
    '工具策略只能包含只读工具',
  ],
  [
    { name: 'aiwb-p4b5-工具未知', systemPrompt: 'x', toolPolicy: ['no_such_tool'] },
    422,
    '工具策略包含不存在的工具',
  ],
  [
    {
      name: 'aiwb-p4b5-工具过多',
      systemPrompt: 'x',
      toolPolicy: Array(101).fill('list_resources'),
    },
    422,
    '工具策略最多 100 项',
  ],
  [{ name: 'aiwb-p4b5-预算空', systemPrompt: 'x', budgetPolicy: {} }, 422, '至少提供一个预算参数'],
  [
    { name: 'aiwb-p4b5-预算越界', systemPrompt: 'x', budgetPolicy: { rounds: 51 } },
    422,
    '预算参数超出允许范围',
  ],
  [
    { name: 'aiwb-p4b5-预算未知', systemPrompt: 'x', budgetPolicy: { foo: 1 } },
    422,
    '预算包含未知的键',
  ],
  [
    { name: 'aiwb-p4b5-预算日', systemPrompt: 'x', budgetPolicy: { dailyTokens: 1_000_000_001 } },
    422,
    '预算参数超出允许范围',
  ],
  [{ name: 'aiwb-p4b5-未知键', systemPrompt: 'x', builtin: true }, 422, '不支持的字段'],
];

test('AC-08/AC-12：创建字段校验固定文案、不回显提交值、未知键 422、限流 30/min', async (t) => {
  const pat = await createPatContext(t);
  const beforeCount = (
    dbOf(pat).prepare('SELECT COUNT(*) AS n FROM ai_workbench_agents').get() as { n: number }
  ).n;
  for (const index of INVALID_ROLE_CREATE_CASES.keys()) {
    const [body, status, message] = INVALID_ROLE_CREATE_CASES[index];
    const res = await createRole(pat, body);
    assert.equal(res.statusCode, status, `${JSON.stringify(body.name)}: ${res.body}`);
    const error = errorOf(res);
    if (status === 409) {
      assert.equal(error.code, message);
    } else {
      assert.equal(error.code, 'validation_failed');
      const messages = [error.message, ...error.fieldErrors.map((item) => item.message)];
      assert.ok(messages.includes(message), `${message} in ${JSON.stringify(error)}`);
    }
    if (String(body.name).startsWith('sk-') || String(body.modelOverride).startsWith('sk-')) {
      assert.equal(res.payload.includes('sk-abcDefGhIjKlMnOp'), false, '不回显提交值');
    }
  }
  const afterCount = (
    dbOf(pat).prepare('SELECT COUNT(*) AS n FROM ai_workbench_agents').get() as { n: number }
  ).n;
  assert.equal(afterCount, beforeCount, '校验拒绝不落库');

  await assertCreateRoleRateLimit(t);
});

async function patchRole(pat: PatCtx, roleId: number, body: Record<string, unknown>) {
  return pat.request('PATCH', `${BASE}/roles/${roleId}`, { body });
}

async function setupPatchRoleFixture(pat: PatCtx, db: PlatformDatabase): Promise<number> {
  const created = await createRole(pat, {
    name: 'aiwb-p4b5-角色R',
    systemPrompt: '原始提示词',
    budgetPolicy: { rounds: 10, toolCalls: 20 },
  });
  const roleId = Number((jsonOf(created) as { data: { id: number } }).data.id);
  db.prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE id = ?').run(
    JSON.stringify({ rounds: 10, toolCalls: 20, customKey: 'keep' }),
    roleId,
  );
  addCapability(pat, 'aiwb_p4b5_cap_r1', JSON.stringify(['aiwb-p4b5-角色R']));
  addCapability(pat, 'aiwb_p4b5_cap_r2', JSON.stringify(['aiwb-p4b5-角色R', '残留Z']));
  addCapability(pat, 'aiwb_p4b5_cap_z', JSON.stringify(['残留Z']));
  db.prepare(
    "INSERT INTO ai_workbench_capabilities (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled, description_override, role_visibility, source, schema_hash, stale, created_at, updated_at) VALUES ('aiwb_p4b5_cap_bad', 'aiwbP4b5Op_bad', 'GET', '/api/v1/test', '这是一个用于测试的二十个字符以上的能力描述文本', '{}', 'read', 0, 1, NULL, 'oops', 'route', '', 0, 0, 0)",
  ).run();
  return roleId;
}

async function assertPatchUpdatesAndRename(pat: PatCtx, roleId: number): Promise<Row> {
  const one = await patchRole(pat, roleId, { expectedRevision: 1, systemPrompt: '新提示词' });
  assert.equal(one.statusCode, 200, one.body);
  const oneItem = (jsonOf(one) as { data: Row }).data;
  assert.equal(oneItem.systemPrompt, '新提示词');
  assert.equal(oneItem.revision, 2);
  assert.equal(oneItem.name, 'aiwb-p4b5-角色R');

  const two = await patchRole(pat, roleId, { expectedRevision: 2, name: 'aiwb-p4b5-角色R2' });
  assert.equal(two.statusCode, 200, two.body);
  assert.equal(visibilityOf(pat, 'aiwb_p4b5_cap_r1'), JSON.stringify(['aiwb-p4b5-角色R2']));
  assert.equal(
    visibilityOf(pat, 'aiwb_p4b5_cap_r2'),
    JSON.stringify(['aiwb-p4b5-角色R2', '残留Z']),
  );
  assert.equal(visibilityOf(pat, 'aiwb_p4b5_cap_z'), JSON.stringify(['残留Z']));
  assert.equal(visibilityOf(pat, 'aiwb_p4b5_cap_bad'), 'oops', '非数组名单保持原样');

  const three = await patchRole(pat, roleId, {
    expectedRevision: 3,
    budgetPolicy: { dailyTokens: 500000, rounds: null },
  });
  assert.equal(three.statusCode, 200, three.body);
  assert.deepEqual((jsonOf(three) as { data: Row }).data.budgetPolicy as Row, {
    toolCalls: 20,
    customKey: 'keep',
    dailyTokens: 500000,
  });
  const four = await patchRole(pat, roleId, {
    expectedRevision: 4,
    toolPolicy: ['search_knowledge'],
  });
  assert.equal(four.statusCode, 200, four.body);
  assert.deepEqual((jsonOf(four) as { data: Row }).data.toolPolicy, ['search_knowledge']);
  const five = await patchRole(pat, roleId, { expectedRevision: 5, enabled: false });
  assert.equal(five.statusCode, 200, five.body);
  const current = (jsonOf(five) as { data: Row }).data;
  assert.equal(current.enabled, false);
  return current;
}

async function assertBuiltinEditNotOverwritten(pat: PatCtx, db: PlatformDatabase): Promise<void> {
  // 内置角色改名 422 fieldError；改字段后再同步不被覆盖。
  const auditor = db
    .prepare("SELECT id, revision FROM ai_workbench_agents WHERE name = '安全审计员'")
    .get() as { id: number; revision: number };
  const builtinRename = await patchRole(pat, auditor.id, {
    expectedRevision: auditor.revision,
    name: '改名失败',
  });
  assert.equal(builtinRename.statusCode, 422, builtinRename.body);
  assert.equal(errorOf(builtinRename).code, 'validation_failed');
  assert.deepEqual(errorOf(builtinRename).fieldErrors, [
    { path: 'body.name', message: '内置角色不能改名' },
  ]);
  const builtinEdit = await patchRole(pat, auditor.id, {
    expectedRevision: auditor.revision,
    systemPrompt: '自定义安全审计提示词',
    toolPolicy: ['query_audit_logs'],
  });
  assert.equal(builtinEdit.statusCode, 200, builtinEdit.body);
  const afterEdit = db
    .prepare(
      "SELECT system_prompt, tool_policy, revision FROM ai_workbench_agents WHERE name = '安全审计员'",
    )
    .get() as { system_prompt: string; tool_policy: string; revision: number };
  assert.equal(syncForensicsBuiltinRoles(db, () => 1).updated, 0);
  assert.deepEqual(
    db
      .prepare(
        "SELECT system_prompt, tool_policy, revision FROM ai_workbench_agents WHERE name = '安全审计员'",
      )
      .get(),
    afterEdit,
    '自定义改动重启后不被同步覆盖',
  );
}

async function assertCasNoChangeAndNoFields(
  pat: PatCtx,
  roleId: number,
  current: Row,
): Promise<void> {
  // 旧 expectedRevision → 409；无变化 → 200 revision 不变且无新审计；无字段 → 422。
  const stale = await patchRole(pat, roleId, { expectedRevision: 1, systemPrompt: '再改' });
  assert.equal(stale.statusCode, 409);
  assert.equal(errorOf(stale).code, 'revision_conflict');
  assert.equal(errorOf(stale).message, '角色在此期间被修改，请刷新后重试');
  const auditCountBefore = auditRows(pat, 'ai.agent.updated').length;
  const noChange = await patchRole(pat, roleId, {
    expectedRevision: current.revision,
    systemPrompt: current.systemPrompt,
  });
  assert.equal(noChange.statusCode, 200, noChange.body);
  assert.equal((jsonOf(noChange) as { data: Row }).data.revision, current.revision);
  assert.equal(auditRows(pat, 'ai.agent.updated').length, auditCountBefore, '无变化不写审计');
  const noFields = await patchRole(pat, roleId, { expectedRevision: current.revision });
  assert.equal(noFields.statusCode, 422);
  assert.equal(errorOf(noFields).message, '至少提供一个修改字段');
}

async function assertResidueRenameAndCorruptBudget(
  pat: PatCtx,
  db: PlatformDatabase,
  roleId: number,
  current: Row,
): Promise<void> {
  // 改名到残留名「残留Z」→ 409，角色名不变、名单不变。
  const residueRename = await patchRole(pat, roleId, {
    expectedRevision: current.revision,
    name: '残留Z',
  });
  assert.equal(residueRename.statusCode, 409);
  assert.equal(errorOf(residueRename).code, 'agent_visibility_residue');
  assert.equal(
    String(
      (
        db.prepare('SELECT name FROM ai_workbench_agents WHERE id = ?').get(roleId) as {
          name: string;
        }
      ).name,
    ),
    'aiwb-p4b5-角色R2',
  );

  // 坏 JSON 预算拒绝不覆盖。
  db.prepare("UPDATE ai_workbench_agents SET budget_policy = 'not-json' WHERE id = ?").run(roleId);
  const corrupt = await patchRole(pat, roleId, {
    expectedRevision: current.revision,
    budgetPolicy: { rounds: 5 },
  });
  assert.equal(corrupt.statusCode, 422);
  assert.deepEqual(errorOf(corrupt).fieldErrors, [
    { path: 'body.budgetPolicy', message: '角色预算配置损坏，无法更新' },
  ]);
  assert.equal(
    (
      db.prepare('SELECT budget_policy FROM ai_workbench_agents WHERE id = ?').get(roleId) as {
        budget_policy: string;
      }
    ).budget_policy,
    'not-json',
  );
}

function assertUpdatedAudits(pat: PatCtx): void {
  // 审计 updated：detail 白名单字段排序、不含提示词 / 模型值。
  const updatedAudits = auditRows(pat, 'ai.agent.updated');
  assert.equal(updatedAudits.length, 6, '5 次自定义角色变化 + 1 次内置角色编辑');
  assert.deepEqual(updatedAudits[0].detail, { fields: ['systemPrompt'] });
  assert.equal((updatedAudits[1].detail as Row).renamedFrom, 'aiwb-p4b5-角色R');
  assert.equal(
    ((updatedAudits[2].detail as Row).budgetKeys as string[]).includes('dailyTokens'),
    true,
  );
  const third = updatedAudits[3].detail as Row;
  assert.equal(third.toolCount, 1);
  const fourth = updatedAudits[4].detail as Row;
  assert.equal(fourth.enabled, false);
  assert.equal(JSON.stringify(updatedAudits).includes('新提示词'), false);
}

async function assertSyncRevisionConflictPatch(pat: PatCtx, db: PlatformDatabase): Promise<void> {
  // 启动期同步使内置角色 revision + 1 后，旧 expectedRevision PATCH 得 409。
  const diag = db
    .prepare("SELECT id, revision, tool_policy FROM ai_workbench_agents WHERE name = '事故复盘员'")
    .get() as { id: number; revision: number; tool_policy: string };
  const oldPolicy = (JSON.parse(diag.tool_policy) as string[]).slice(0, 9);
  db.prepare('UPDATE ai_workbench_agents SET tool_policy = ? WHERE id = ?').run(
    JSON.stringify(oldPolicy),
    diag.id,
  );
  assert.equal(syncForensicsBuiltinRoles(db, () => 2).updated, 1);
  const conflict = await patchRole(pat, diag.id, {
    expectedRevision: diag.revision,
    systemPrompt: '基于旧版本修改',
  });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(errorOf(conflict).code, 'revision_conflict');
}

async function assertLastEnabledProtected(
  pat: PatCtx,
  db: PlatformDatabase,
  roleId: number,
  current: Row,
): Promise<void> {
  // 最后一个启用角色不可停用。
  db.prepare('UPDATE ai_workbench_agents SET enabled = 0').run();
  db.prepare('UPDATE ai_workbench_agents SET enabled = 1 WHERE id = ?').run(roleId);
  const lastEnabled = await patchRole(pat, roleId, {
    expectedRevision: current.revision,
    enabled: false,
  });
  assert.equal(lastEnabled.statusCode, 409, lastEnabled.body);
  assert.equal(errorOf(lastEnabled).code, 'agent_last_enabled');
  assert.equal(errorOf(lastEnabled).message, '至少保留一个启用的角色');
}

test('AC-09：PATCH 部分更新 / 改名级联 / 预算合并 / 工具替换 / 启停 / CAS / 无变化 / 内置保护', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const roleId = await setupPatchRoleFixture(pat, db);
  const current = await assertPatchUpdatesAndRename(pat, roleId);
  await assertBuiltinEditNotOverwritten(pat, db);
  await assertCasNoChangeAndNoFields(pat, roleId, current);
  await assertResidueRenameAndCorruptBudget(pat, db, roleId, current);
  assertUpdatedAudits(pat);
  await assertSyncRevisionConflictPatch(pat, db);
  await assertLastEnabledProtected(pat, db, roleId, current);
});

async function createRoleId(pat: PatCtx, name: string): Promise<number> {
  const res = await createRole(pat, { name, systemPrompt: '提示词' });
  assert.equal(res.statusCode, 201, res.body);
  return Number((jsonOf(res) as { data: { id: number } }).data.id);
}

async function deleteRole(pat: PatCtx, id: number | string) {
  return pat.request('DELETE', `${BASE}/roles/${id}`);
}

async function seedDeleteRoleFixture(pat: PatCtx, db: PlatformDatabase) {
  const roleR = await createRoleId(pat, 'aiwb-p4b5-删除R');
  const roleS = await createRoleId(pat, 'aiwb-p4b5-删除S');
  const roleU = await createRoleId(pat, 'aiwb-p4b5-删除U');
  addTrigger(pat, 'aiwb-p4b5-启用触发器', roleR, 1);
  addTrigger(pat, 'aiwb-p4b5-停用触发器', roleS, 0);
  const runInfo = db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, agent_id, agent_reason, status, input, title, model, created_at) VALUES (NULL, 'trigger', ?, 'specified', 'completed', '输入', '标题', 'm', 0)",
    )
    .run(roleU);
  addCapability(pat, 'aiwb_p4b5_read_u', JSON.stringify(['aiwb-p4b5-删除U']));
  return { roleR, roleS, roleU, runId: Number(runInfo.lastInsertRowid) };
}

async function assertDeleteInUseThenSuccess(
  pat: PatCtx,
  db: PlatformDatabase,
  roles: { roleR: number; roleS: number; roleU: number; runId: number },
): Promise<void> {
  for (const id of [roles.roleR, roles.roleS]) {
    const denied = await deleteRole(pat, id);
    assert.equal(denied.statusCode, 409, denied.body);
    assert.equal(errorOf(denied).code, 'agent_in_use');
    assert.equal(errorOf(denied).message, '有触发器正在使用该角色，请先修改触发器');
    assert.ok(db.prepare('SELECT 1 FROM ai_workbench_agents WHERE id = ?').get(id));
  }
  const ok = await deleteRole(pat, roles.roleU);
  assert.equal(ok.statusCode, 204, ok.body);
  assert.equal(
    db.prepare('SELECT 1 FROM ai_workbench_agents WHERE id = ?').get(roles.roleU),
    undefined,
  );
  const runAfter = db
    .prepare('SELECT agent_id FROM ai_workbench_runs WHERE id = ?')
    .get(roles.runId) as { agent_id: number | null };
  assert.equal(runAfter.agent_id, null, '历史运行外键置空');
  assert.equal(
    visibilityOf(pat, 'aiwb_p4b5_read_u'),
    JSON.stringify(['aiwb-p4b5-删除U']),
    '删除不触碰可见性名单',
  );
  const deletedAudits = auditRows(pat, 'ai.agent.deleted');
  assert.equal(deletedAudits.length, 1);
  assert.equal(deletedAudits[0].target_name, 'aiwb-p4b5-删除U');
  assert.deepEqual(deletedAudits[0].detail, { toolCount: 0 });
}

async function assertDeleteBuiltinAndInvalid(pat: PatCtx, db: PlatformDatabase): Promise<void> {
  const builtin = db.prepare("SELECT id FROM ai_workbench_agents WHERE name = '配置师'").get() as {
    id: number;
  };
  const protectedRes = await deleteRole(pat, builtin.id);
  assert.equal(protectedRes.statusCode, 409);
  assert.equal(errorOf(protectedRes).code, 'agent_builtin_protected');
  assert.equal(errorOf(protectedRes).message, '内置角色不能删除');
  const missing = await deleteRole(pat, 999999);
  assert.equal(missing.statusCode, 404);
  assert.equal(errorOf(missing).message, '角色不存在');
  assert.equal((await deleteRole(pat, 'abc')).statusCode, 422);
  assert.equal((await deleteRole(pat, 0)).statusCode, 422);
}

async function assertDeletedNameResidue(pat: PatCtx, roleR: number): Promise<void> {
  // 删除后同名不可重建 / 改名继承（失败关闭）。
  const recreated = await createRole(pat, { name: 'aiwb-p4b5-删除U', systemPrompt: 'x' });
  assert.equal(recreated.statusCode, 409);
  assert.equal(errorOf(recreated).code, 'agent_visibility_residue');
  const rename = await patchRole(pat, roleR, {
    expectedRevision: 1,
    name: 'aiwb-p4b5-删除U',
  });
  assert.equal(rename.statusCode, 409);
  assert.equal(errorOf(rename).code, 'agent_visibility_residue');
}

test('AC-10/AC-12：删除处置（触发器引用 409 / 历史运行置空 / 内置保护 / 404 / 422 / 可见性保留）', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const roles = await seedDeleteRoleFixture(pat, db);
  await assertDeleteInUseThenSuccess(pat, db, roles);
  await assertDeleteBuiltinAndInvalid(pat, db);
  await assertDeletedNameResidue(pat, roles.roleR);
});

async function assertCreateOrderChecks(pat: PatCtx): Promise<void> {
  // 1) 字段非法 + 残留名 → 422 字段校验（不再先命中 409 残留）
  const badField = await createRole(pat, { name: 'aiwb-p4b5-顺序残留', systemPrompt: '' });
  assert.equal(badField.statusCode, 422, badField.body);
  assert.equal(errorOf(badField).code, 'validation_failed');
  assert.deepEqual(errorOf(badField).fieldErrors, [
    { path: 'body.systemPrompt', message: '提示词长度需在 1–8000 个字符' },
  ]);
  // 2) 与现存内置角色同名 → 先命中名称冲突 409
  const conflict = await createRole(pat, { name: '配置师', systemPrompt: '提示词' });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(errorOf(conflict).code, 'agent_name_conflict');
  // 3) 仅命中残留 → 409 agent_visibility_residue
  const residue = await createRole(pat, { name: 'aiwb-p4b5-顺序残留', systemPrompt: '提示词' });
  assert.equal(residue.statusCode, 409, residue.body);
  assert.equal(errorOf(residue).code, 'agent_visibility_residue');
}

async function assertUpdateOrderChecks(pat: PatCtx, db: PlatformDatabase): Promise<number> {
  // 4) 更新：字段非法 + 残留名 → 422
  const created = await createRole(pat, { name: 'aiwb-p4b5-顺序角色', systemPrompt: '提示词' });
  assert.equal(created.statusCode, 201, created.body);
  const roleId = Number((jsonOf(created) as { data: { id: number } }).data.id);
  const invalidUpdate = await patchRole(pat, roleId, {
    expectedRevision: 1,
    name: 'aiwb-p4b5-顺序残留',
    systemPrompt: '',
  });
  assert.equal(invalidUpdate.statusCode, 422, invalidUpdate.body);
  assert.equal(errorOf(invalidUpdate).code, 'validation_failed');
  // 5) 内置角色改名到残留名 → 先命中 422 内置不可改名
  const auditor = db
    .prepare("SELECT id, revision FROM ai_workbench_agents WHERE name = '安全审计员'")
    .get() as { id: number; revision: number };
  const builtinRename = await patchRole(pat, auditor.id, {
    expectedRevision: auditor.revision,
    name: 'aiwb-p4b5-顺序残留',
  });
  assert.equal(builtinRename.statusCode, 422, builtinRename.body);
  assert.equal(errorOf(builtinRename).code, 'validation_failed');
  assert.deepEqual(errorOf(builtinRename).fieldErrors, [
    { path: 'body.name', message: '内置角色不能改名' },
  ]);
  return roleId;
}

async function assertRenameOrderChecks(pat: PatCtx, roleId: number): Promise<void> {
  // 6) 非内置改名到另一现存角色名（同时在可见性名单）→ 先命中名称冲突 409
  const target = await createRole(pat, { name: 'aiwb-p4b5-顺序目标', systemPrompt: '提示词' });
  assert.equal(target.statusCode, 201, target.body);
  addCapability(pat, 'aiwb_p4b5_order_conflict_vis', JSON.stringify(['aiwb-p4b5-顺序目标']));
  const renameConflict = await patchRole(pat, roleId, {
    expectedRevision: 1,
    name: 'aiwb-p4b5-顺序目标',
  });
  assert.equal(renameConflict.statusCode, 409, renameConflict.body);
  assert.equal(errorOf(renameConflict).code, 'agent_name_conflict');
  // 7) 改名仅命中残留 → 409 agent_visibility_residue
  const renameResidue = await patchRole(pat, roleId, {
    expectedRevision: 1,
    name: 'aiwb-p4b5-顺序残留',
  });
  assert.equal(renameResidue.statusCode, 409, renameResidue.body);
  assert.equal(errorOf(renameResidue).code, 'agent_visibility_residue');
}

test('F10 #2：校验顺序——字段 422 先行，其次内置/名称冲突，最后可见性残留', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  addCapability(pat, 'aiwb_p4b5_order_residue', JSON.stringify(['aiwb-p4b5-顺序残留']));
  await assertCreateOrderChecks(pat);
  const roleId = await assertUpdateOrderChecks(pat, db);
  await assertRenameOrderChecks(pat, roleId);
});

test('AC-06：预算四维边界 50/200/1800/1000000 接受；越界 51/201/1801/1000001 拒绝；日/月 0 与 1000000000 合法', async (t) => {
  const pat = await createPatContext(t);
  const boundary = {
    rounds: 50,
    toolCalls: 200,
    durationSeconds: 1800,
    maxTokens: 1_000_000,
    dailyTokens: 1_000_000_000,
    monthlyTokens: 0,
  };
  const created = await createRole(pat, {
    name: 'aiwb-p4b5-边界预算',
    systemPrompt: '边界预算提示词',
    budgetPolicy: boundary,
  });
  assert.equal(created.statusCode, 201, created.body);
  const row = dbOf(pat)
    .prepare('SELECT budget_policy FROM ai_workbench_agents WHERE name = ?')
    .get('aiwb-p4b5-边界预算') as { budget_policy: string };
  assert.deepEqual(JSON.parse(row.budget_policy), boundary);
  const outOfRange: Array<Record<string, number>> = [
    { rounds: 51 },
    { toolCalls: 201 },
    { durationSeconds: 1801 },
    { maxTokens: 1_000_001 },
  ];
  for (const [index, budgetPolicy] of outOfRange.entries()) {
    const res = await createRole(pat, {
      name: `aiwb-p4b5-越界边界${index}`,
      systemPrompt: '越界预算提示词',
      budgetPolicy,
    });
    assert.equal(res.statusCode, 422, `${JSON.stringify(budgetPolicy)} ${res.body}`);
    const messages = [
      errorOf(res).message,
      ...errorOf(res).fieldErrors.map((item) => item.message),
    ];
    assert.ok(messages.includes('预算参数超出允许范围'), JSON.stringify(messages));
  }
  const count = dbOf(pat)
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_agents WHERE name LIKE 'aiwb-p4b5-越界边界%'")
    .get() as { n: number };
  assert.equal(count.n, 0, '越界请求不落库');
});
