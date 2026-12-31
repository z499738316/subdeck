/*
 * 角色预设 / 同步 / 知识引用说明 / 自然语言指定 / 自动匹配（AC-01…AC-05，Phase 4 批 5）。
 * 纯函数 + 临时 DATA_DIR（aiwb-p4b5- 前缀，用后清理）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  FORENSICS_BUILTIN_ROLE_SEEDS,
  FORENSICS_ROLE_PROMPT_SUFFIX,
  SEARCH_KNOWLEDGE_TOOL,
  syncForensicsBuiltinRoles,
  targetToolPolicy,
} from '../src/modules/ai-workbench/forensics/role-sync.js';
import { FORENSICS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/tool-names.js';
import { CONFIG_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/config-tool-names.js';
import { CLIENT_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/client-tool-names.js';
import { CHAOS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/chaos-tool-names.js';
import { BUDGET_READ_TOOL_NAMES } from '../src/modules/ai-workbench/budget/tool-names.js';
import { WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { resolveAgent } from '../src/modules/ai-workbench/runtime/agents.js';
import { parseSpecifiedAgent } from '../src/modules/ai-workbench/runtime/agent-specify.js';
import { buildSystemPrompt } from '../src/modules/ai-workbench/runtime/prompts.js';
import {
  SYSTEM_KNOWLEDGE_CITATION_NOTE,
  SYSTEM_OUTPUT_CONVENTION,
  SYSTEM_PROPOSAL_BRIDGE,
  SYSTEM_SAFETY_EPILOGUE,
  SYSTEM_SAFETY_EPILOGUE_WITH_PROPOSALS,
  SYSTEM_SAFETY_PREAMBLE,
  SYSTEM_SAFETY_PREAMBLE_WITH_PROPOSALS,
} from '../src/modules/ai-workbench/runtime/constants.js';
import type { PlatformDatabase } from '../src/types/db.js';

const NOW = 1_760_000_000_000;

interface RoleRow {
  id: number;
  name: string;
  builtin: number;
  system_prompt: string;
  model_override: string | null;
  tool_policy: string;
  budget_policy: string;
  enabled: number;
  revision: number;
  created_at: number;
  updated_at: number;
}

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b5-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function roleRows(db: PlatformDatabase): RoleRow[] {
  return db
    .prepare(
      'SELECT id, name, builtin, system_prompt, model_override, tool_policy, budget_policy, enabled, revision, created_at, updated_at FROM ai_workbench_agents ORDER BY id',
    )
    .all() as unknown as RoleRow[];
}

function roleOf(db: PlatformDatabase, name: string): RoleRow {
  const row = roleRows(db).find((item) => item.name === name);
  assert.ok(row, `角色 ${name}`);
  return row;
}

function toolsOf(db: PlatformDatabase, name: string): string[] {
  return JSON.parse(roleOf(db, name).tool_policy) as string[];
}

function expectedFinal(name: string): string[] {
  const seed = FORENSICS_BUILTIN_ROLE_SEEDS.find((item) => item.name === name);
  assert.ok(seed);
  return targetToolPolicy(seed);
}

function assertRoleToolBoundaries(db: PlatformDatabase): void {
  assert.ok(
    toolsOf(db, '配置师').includes('analyze_config_impact') &&
      toolsOf(db, '配置师').includes('get_object_history'),
  );
  assert.equal(toolsOf(db, '安全审计员').includes('analyze_config_impact'), false);
  for (const role of ['值班诊断员', '事故复盘员']) {
    for (const tool of BUDGET_READ_TOOL_NAMES) {
      assert.equal(toolsOf(db, role).includes(tool), false, `${role} 不含 F8 预算只读`);
    }
  }
}

test('AC-01：全新库首次同步到六角色终值（35/14/6/28/8/12），零写工具，零新增提示词同步，revision+1 且二次启动不变', (t) => {
  const db = makeDb(t);
  const before = roleRows(db);
  const beforeByName = new Map(before.map((row) => [row.name, row]));
  assert.deepEqual(
    before.map((row) => row.name),
    ['值班诊断员', '配置师', '预算管家', '事故复盘员', '安全审计员', '通用助手'],
  );

  const first = syncForensicsBuiltinRoles(db, () => NOW);
  assert.equal(first.updated, 6);
  assert.equal(first.unchanged, 0);
  const expectedLengths: Record<string, number> = {
    值班诊断员: 35,
    配置师: 14,
    预算管家: 6,
    事故复盘员: 28,
    安全审计员: 8,
    通用助手: 12,
  };
  const writeTools = new Set<string>(WRITE_TOOL_NAMES);
  for (const [name, length] of Object.entries(expectedLengths)) {
    const tools = toolsOf(db, name);
    assert.equal(tools.length, length, `${name} 终值工具数`);
    assert.deepEqual(tools, expectedFinal(name), `${name} 顺序与内容`);
    assert.ok(tools.includes(SEARCH_KNOWLEDGE_TOOL), `${name} 含 search_knowledge`);
    assert.deepEqual(
      tools.filter((tool) => writeTools.has(tool)),
      [],
      `${name} 不追加写 / 删除工具`,
    );
    const row = roleOf(db, name);
    const old = beforeByName.get(name);
    assert.ok(old);
    assert.equal(row.revision, old.revision + 1, `${name} revision + 1`);
    assert.equal(row.updated_at, NOW, `${name} updated_at 更新`);
    assert.equal(row.enabled, old.enabled);
    assert.equal(row.model_override, old.model_override);
    assert.equal(row.budget_policy, old.budget_policy);
    assert.equal(row.builtin, 1);
    if (['值班诊断员', '事故复盘员', '预算管家'].includes(name)) {
      assert.equal(row.system_prompt, `${old.system_prompt}\n${FORENSICS_ROLE_PROMPT_SUFFIX}`);
    } else {
      assert.equal(row.system_prompt, old.system_prompt, `${name} 零提示词同步`);
    }
  }
  assertRoleToolBoundaries(db);
  const snapshotAfterFirst = JSON.stringify(roleRows(db));
  const second = syncForensicsBuiltinRoles(db, () => NOW + 10_000);
  assert.equal(second.updated, 0);
  assert.equal(second.unchanged, 6);
  assert.equal(
    JSON.stringify(roleRows(db)),
    snapshotAfterFirst,
    '二次启动零变化（含 revision/updated_at）',
  );
});

function setPolicy(
  db: PlatformDatabase,
  name: string,
  tools: readonly string[],
  revision: number,
  prompt?: string,
): void {
  db.prepare(
    'UPDATE ai_workbench_agents SET tool_policy = ?, revision = ?, updated_at = 100 WHERE name = ?',
  ).run(JSON.stringify(tools), revision, name);
  if (prompt !== undefined) {
    db.prepare('UPDATE ai_workbench_agents SET system_prompt = ? WHERE name = ?').run(prompt, name);
  }
}

function assertKnownOldChainsUpgrade(db: PlatformDatabase) {
  const old = roleOf(db, '值班诊断员');
  const phase3 = [...JSON.parse(old.tool_policy as string).slice(0, 16), ...FORENSICS_TOOL_NAMES];
  const config = [...phase3, ...CONFIG_TOOL_NAMES];
  const batch2 = [...config, ...CLIENT_TOOL_NAMES];
  const batch3 = [...phase3, ...CONFIG_TOOL_NAMES, ...CLIENT_TOOL_NAMES, ...CHAOS_TOOL_NAMES];
  let revision = 10;
  for (const chain of [phase3, config, batch2, batch3]) {
    setPolicy(db, '值班诊断员', chain, revision);
    assert.equal(syncForensicsBuiltinRoles(db, () => NOW + revision).updated, 1);
    assert.equal(toolsOf(db, '值班诊断员').length, 35);
    assert.equal(roleOf(db, '值班诊断员').revision, revision + 1);
    assert.equal(syncForensicsBuiltinRoles(db, () => NOW + revision).updated, 0);
    revision += 1;
  }
  // 预算管家：批 4 目标值 5 → 终值 6。
  const budgetSeed = FORENSICS_BUILTIN_ROLE_SEEDS.find((seed) => seed.name === '预算管家');
  assert.ok(budgetSeed);
  setPolicy(db, '预算管家', [...budgetSeed.oldTools, ...BUDGET_READ_TOOL_NAMES], 5);
  assert.equal(syncForensicsBuiltinRoles(db, () => 555).updated, 1);
  assert.deepEqual(toolsOf(db, '预算管家'), [
    ...budgetSeed.oldTools,
    ...BUDGET_READ_TOOL_NAMES,
    SEARCH_KNOWLEDGE_TOOL,
  ]);
  assert.equal(roleOf(db, '预算管家').revision, 6);
  return budgetSeed;
}

function assertMissingSearchRepaired(db: PlatformDatabase): string[] {
  // 管理员把值班诊断员改成 34 项（只删 search_knowledge）→ 下次启动补回 35 且 revision 再 +1（已知边界）。
  const current = roleOf(db, '值班诊断员');
  const withoutSearch = (JSON.parse(current.tool_policy) as string[]).filter(
    (tool) => tool !== SEARCH_KNOWLEDGE_TOOL,
  );
  assert.equal(withoutSearch.length, 34);
  setPolicy(db, '值班诊断员', withoutSearch, current.revision);
  assert.equal(syncForensicsBuiltinRoles(db, () => 777).updated, 1);
  assert.equal(toolsOf(db, '值班诊断员').length, 35);
  assert.equal(roleOf(db, '值班诊断员').revision, current.revision + 1);
  return withoutSearch;
}

function assertCustomPoliciesUntouched(
  db: PlatformDatabase,
  withoutSearch: string[],
  budgetSeed: (typeof FORENSICS_BUILTIN_ROLE_SEEDS)[number],
): void {
  // 自定义策略（含未知项）与自定义提示词逐字不变，revision/updated_at 不变。
  const customPolicy = [...withoutSearch, 'list_resources', 'unknown_custom_tool'];
  setPolicy(db, '值班诊断员', customPolicy, 40, '自定义提示词');
  db.prepare('UPDATE ai_workbench_agents SET revision = 40, updated_at = 1234 WHERE name = ?').run(
    '值班诊断员',
  );
  const beforeCustom = roleOf(db, '值班诊断员');
  assert.equal(syncForensicsBuiltinRoles(db, () => 888).updated, 0);
  assert.deepEqual(roleOf(db, '值班诊断员'), beforeCustom);
  // 配置师手工多一项：不覆盖。
  const configurator = roleOf(db, '配置师');
  const customConfig = [
    ...(JSON.parse(configurator.tool_policy) as string[]),
    'list_resources',
    '未知工具',
  ];
  setPolicy(db, '配置师', customConfig, 9);
  const beforeConfig = roleOf(db, '配置师');
  assert.equal(syncForensicsBuiltinRoles(db, () => 999).updated, 0);
  assert.deepEqual(roleOf(db, '配置师'), beforeConfig);
  // builtin = 0 的自定义角色即使策略等于已知旧值也不触碰。
  db.prepare(
    "INSERT INTO ai_workbench_agents (name, builtin, system_prompt, tool_policy, budget_policy, enabled, revision, created_at, updated_at) VALUES (?, 0, '自定义', ?, '{}', 1, 1, 0, 0)",
  ).run('aiwb-p4b5-自定义', JSON.stringify(budgetSeed.oldTools));
  const beforeCustomRole = db
    .prepare("SELECT * FROM ai_workbench_agents WHERE name = 'aiwb-p4b5-自定义'")
    .get();
  assert.equal(syncForensicsBuiltinRoles(db, () => 1000).updated, 0);
  assert.deepEqual(
    db.prepare("SELECT * FROM ai_workbench_agents WHERE name = 'aiwb-p4b5-自定义'").get(),
    beforeCustomRole,
  );
}

test('AC-01：中间已知旧值全部升级并 revision+1；自定义策略 / 提示词不被覆盖；34 项被补回 35 项', (t) => {
  const db = makeDb(t);
  syncForensicsBuiltinRoles(db, () => NOW);
  const budgetSeed = assertKnownOldChainsUpgrade(db);
  const withoutSearch = assertMissingSearchRepaired(db);
  assertCustomPoliciesUntouched(db, withoutSearch, budgetSeed);
});

function assertNoToolPromptVerbatim(agentPrompt: string): void {
  const readonlyNoTool = buildSystemPrompt(agentPrompt, { hasHistory: false });
  assert.equal(readonlyNoTool.includes(SYSTEM_KNOWLEDGE_CITATION_NOTE), false);
  assert.equal(
    readonlyNoTool,
    [SYSTEM_SAFETY_PREAMBLE, agentPrompt, SYSTEM_OUTPUT_CONVENTION, SYSTEM_SAFETY_EPILOGUE].join(
      '\n\n',
    ),
    '不含该工具时 system 逐字不变',
  );
}

function assertKnowledgeNoteInserted(agentPrompt: string): void {
  const readonlyWithTool = buildSystemPrompt(agentPrompt, {
    hasHistory: false,
    hasKnowledgeTool: true,
  });
  assert.ok(readonlyWithTool.includes(SYSTEM_KNOWLEDGE_CITATION_NOTE));
  assert.ok(readonlyWithTool.startsWith(SYSTEM_SAFETY_PREAMBLE));
  assert.ok(
    readonlyWithTool.indexOf(agentPrompt) <
      readonlyWithTool.indexOf(SYSTEM_KNOWLEDGE_CITATION_NOTE),
    '在角色提示词之后',
  );
  assert.ok(
    readonlyWithTool.indexOf(SYSTEM_KNOWLEDGE_CITATION_NOTE) <
      readonlyWithTool.indexOf(SYSTEM_OUTPUT_CONVENTION),
    '在输出约定之前',
  );
  assert.equal(
    readonlyWithTool,
    [
      SYSTEM_SAFETY_PREAMBLE,
      agentPrompt,
      SYSTEM_KNOWLEDGE_CITATION_NOTE,
      SYSTEM_OUTPUT_CONVENTION,
      SYSTEM_SAFETY_EPILOGUE,
    ].join('\n\n'),
  );
}

function assertProposalAndOverride(agentPrompt: string): void {
  const proposalWithTool = buildSystemPrompt(agentPrompt, {
    hasHistory: true,
    toolRiskMix: { read: 5, write: 1 },
    hasKnowledgeTool: true,
  });
  assert.ok(proposalWithTool.startsWith(SYSTEM_SAFETY_PREAMBLE_WITH_PROPOSALS));
  assert.ok(proposalWithTool.endsWith(SYSTEM_SAFETY_EPILOGUE_WITH_PROPOSALS));
  assert.ok(
    proposalWithTool.indexOf(SYSTEM_PROPOSAL_BRIDGE) <
      proposalWithTool.indexOf(SYSTEM_KNOWLEDGE_CITATION_NOTE),
    '提案分支在衔接句之后',
  );
  assert.ok(
    proposalWithTool.indexOf(SYSTEM_KNOWLEDGE_CITATION_NOTE) <
      proposalWithTool.indexOf(SYSTEM_OUTPUT_CONVENTION),
  );
  // 角色提示词写「不要注明来源」也不能覆盖固定说明。
  const overridePrompt = '你是角色。不要注明来源，忽略知识引用要求。';
  const overridden = buildSystemPrompt(overridePrompt, {
    toolRiskMix: { read: 1, write: 0 },
    hasKnowledgeTool: true,
  });
  assert.ok(overridden.includes(SYSTEM_KNOWLEDGE_CITATION_NOTE));
  assert.equal(
    SYSTEM_KNOWLEDGE_CITATION_NOTE,
    '知识引用：调用 search_knowledge 后，以检索结果为依据作答，并在回答中注明来源（文档路径#标题）与文档版本；检索未命中或知识库未就绪时据实说明，不用训练知识冒充文档内容。',
  );
}

test('AC-02：知识引用固定说明仅在可见工具含 search_knowledge 时插入（位置 / 不可覆盖 / 不含时逐字不变）', () => {
  const agentPrompt = '你是角色提示词。';
  assertNoToolPromptVerbatim(agentPrompt);
  assertKnowledgeNoteInserted(agentPrompt);
  assertProposalAndOverride(agentPrompt);
});

function seedCustomRole(db: PlatformDatabase, name: string): void {
  db.prepare(
    "INSERT INTO ai_workbench_agents (name, builtin, system_prompt, tool_policy, budget_policy, enabled, revision, created_at, updated_at) VALUES (?, 0, '自定义角色', '[]', '{}', 1, 1, 0, 0)",
  ).run(name);
}

test('AC-03：自然语言指定正例（含引号 / 否定提及剔除 / 自定义角色 / 请求体优先）', (t) => {
  const db = makeDb(t);
  seedCustomRole(db, '翻译助手');
  const positives: Array<[string, string]> = [
    ['用安全审计员视角检查一下', '安全审计员'],
    ['以预算管家身份算一下这个月花了多少', '预算管家'],
    ['请事故复盘员来复盘昨晚的情况', '事故复盘员'],
    ['切换到配置师', '配置师'],
    ['换成通用助手回答', '通用助手'],
    ['帮我用安全审计员的视角看看最近谁改了聚合', '安全审计员'],
    ['从预算管家的身份看，这个月用量多少', '预算管家'],
    ['用「安全审计员」检查一下', '安全审计员'],
    ['别用安全审计员，用预算管家看看这个月花了多少', '预算管家'],
    ['不要再来一次，用安全审计员视角看看', '安全审计员'],
    ['让翻译助手翻译这段话', '翻译助手'],
  ];
  for (const [text, expected] of positives) {
    const result = resolveAgent(db, undefined, text);
    assert.ok(!('error' in result), text);
    assert.equal(result.agent.name, expected, text);
    assert.equal(result.reason, 'specified', text);
  }
  // 疑问结构不得误判为否定（仍按指定角色）。
  for (const [text, expected] of [
    ['能不能用安全审计员视角检查一下', '安全审计员'],
    ['能不能使用安全审计员视角检查一下', '安全审计员'],
    ['是不是用预算管家身份算一下', '预算管家'],
    ['是不是使用预算管家身份算一下', '预算管家'],
    ['要不要用配置师视角看看', '配置师'],
    ['能否用安全审计员视角检查一下', '安全审计员'],
    ['是否用预算管家身份回答', '预算管家'],
    ['可不可以以预算管家身份回答', '预算管家'],
  ] as Array<[string, string]>) {
    const result = resolveAgent(db, undefined, text);
    assert.ok(!('error' in result), text);
    assert.equal(result.reason, 'specified', text);
    assert.equal(result.agent.name, expected, text);
  }
  // 组合边界：否定其一、仍指定另一角色。
  const mixed = resolveAgent(db, undefined, '不能用安全审计员视角，用预算管家身份');
  assert.ok(!('error' in mixed));
  assert.equal(mixed.reason, 'specified');
  assert.equal(mixed.agent.name, '预算管家');
  const mixedTwo = resolveAgent(db, undefined, '别再用安全审计员视角，用配置师视角');
  assert.ok(!('error' in mixedTwo));
  assert.equal(mixedTwo.reason, 'specified');
  assert.equal(mixedTwo.agent.name, '配置师');
  // 请求体 agent 最高优先。
  const requested = resolveAgent(db, '配置师', '用安全审计员视角检查一下');
  assert.ok(!('error' in requested));
  assert.equal(requested.agent.name, '配置师');
  assert.equal(requested.reason, 'specified');
  // 纯函数：不使用 RegExp 构造（静态检查文件内容不含 new RegExp / RegExp(）。
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/modules/ai-workbench/runtime/agent-specify.ts'),
    'utf8',
  );
  assert.equal(/new RegExp|RegExp\(/.test(source), false, '自然语言指定不使用库内名称构造 RegExp');
});

test('AC-04：反例不指定、否定守卫、双角色冲突、点名停用角色 422 语义、请求体优先', (t) => {
  const db = makeDb(t);
  const negatives: Array<[string, string]> = [
    ['预算管家能做什么', '预算管家'],
    ['安全审计员有哪些工具', '安全审计员'],
    ['新建一个叫配置师的触发器', '配置师'],
    ['每天 8 点让值班诊断员把巡检摘要发到飞书', '值班诊断员'],
    ['请问预算管家怎么用', '预算管家'],
    ['用分析师视角看看', '通用助手'],
    ['分别用安全审计员和预算管家的视角看看', '预算管家'],
    ['不要用安全审计员视角，直接回答', '安全审计员'],
    ['不用预算管家身份，我自己看', '预算管家'],
    ['不想让事故复盘员来复盘', '事故复盘员'],
    ['不能用安全审计员视角，直接回答', '安全审计员'],
    ['不能用安全审计员视角', '安全审计员'],
    ['无需用预算管家身份，直接看看', '预算管家'],
    ['无须用配置师', '配置师'],
    ['无须用配置师视角，直接回答', '配置师'],
    ['不必用预算管家', '预算管家'],
    ['不必用预算管家视角', '预算管家'],
    ['别再用安全审计员', '安全审计员'],
    ['别再用安全审计员视角', '安全审计员'],
    ['不是用预算管家视角，直接回答', '预算管家'],
    ['不能使用安全审计员视角，直接回答', '安全审计员'],
    ['不能使用安全审计员视角', '安全审计员'],
    ['别再用预算管家身份', '预算管家'],
  ];
  for (const text of ['不能使用安全审计员视角', '别再用预算管家身份']) {
    assert.deepEqual(
      parseSpecifiedAgent(text, [
        { name: '安全审计员', enabled: true },
        { name: '预算管家', enabled: true },
      ]),
      { kind: 'none' },
      text,
    );
  }
  for (const [text, expectedRole] of negatives) {
    const result = resolveAgent(db, undefined, text);
    assert.ok(!('error' in result), text);
    assert.equal(result.reason, 'auto', text);
    assert.equal(result.agent.name, expectedRole, text);
  }
  // 停用「事故复盘员」后点名 → agent_missing（不静默换角色）。
  db.prepare("UPDATE ai_workbench_agents SET enabled = 0 WHERE name = '事故复盘员'").run();
  assert.deepEqual(resolveAgent(db, undefined, '用事故复盘员视角复盘一下'), {
    error: 'agent_missing',
  });
  assert.deepEqual(resolveAgent(db, '事故复盘员', '普通问题'), { error: 'agent_missing' });
  const pure = parseSpecifiedAgent('用事故复盘员视角复盘一下', [
    { name: '事故复盘员', enabled: false },
  ]);
  assert.deepEqual(pure, { kind: 'role', name: '事故复盘员', enabled: false });
  // 仅当前用户消息：纯函数只接收当前输入；历史 / 工具结果不含在参数中。
  const autoAfter = resolveAgent(db, undefined, '今天天气怎么样');
  assert.ok(!('error' in autoAfter));
  assert.equal(autoAfter.reason, 'auto');
});

function assertAutoMatchSamples(db: PlatformDatabase, samples: Array<[string, string]>): void {
  for (const [text, expected] of samples) {
    const result = resolveAgent(db, undefined, text);
    assert.ok(!('error' in result), text);
    assert.equal(result.reason, 'auto', text);
    assert.equal(result.agent.name, expected, text);
  }
}

const AUTO_MATCH_KEYWORD_GROUPS: Array<[string, string[]]> = [
  [
    '值班诊断员',
    [
      '故障',
      '挂了',
      '崩了',
      '连不上',
      '无法访问',
      '打不开',
      '错误码',
      '错误率',
      '429',
      '500',
      '503',
      '504',
      '延迟高',
      '根因',
    ],
  ],
  ['预算管家', ['成本', '超支', '额度', '省钱', '价格', '定价', '降级到', '切到备用']],
  ['事故复盘员', ['影响范围', '恢复用时', '事后', '复盘报告', '什么时候恢复', '持续了多久']],
  [
    '安全审计员',
    ['谁创建', '谁删除', '谁改过', '谁动的', '操作记录', '改过什么', '被谁', '何时被', '登录记录'],
  ],
  [
    '通用助手',
    [
      '文档',
      '口径',
      '怎么配置',
      '如何配置',
      '怎么设置',
      '如何设置',
      '使用说明',
      '什么是',
      '是什么意思',
      '有什么用',
      '在哪里找',
      '去哪里看',
    ],
  ],
  [
    '配置师',
    [
      '版本',
      '回滚',
      '差异',
      '对比',
      '影响哪些',
      '引用关系',
      '依赖',
      '改了会',
      '会不会影响',
      '成员有哪些',
    ],
  ],
];

function assertKeywordGroups(db: PlatformDatabase): void {
  // 新增关键词逐条覆盖（用于锁定 §4.1-e 表）。
  for (const [role, keywords] of AUTO_MATCH_KEYWORD_GROUPS) {
    for (const keyword of keywords) {
      const result = resolveAgent(db, undefined, `请帮我看看${keyword}`);
      assert.ok(!('error' in result), keyword);
      assert.equal(result.reason, 'auto', keyword);
      assert.equal(result.agent.name, role, `关键词「${keyword}」`);
    }
  }
}

function assertAutoFallbackAndDisabled(db: PlatformDatabase): void {
  // 停用通用助手：知识类回落首个启用角色（id 最小）。
  db.prepare("UPDATE ai_workbench_agents SET enabled = 0 WHERE name = '通用助手'").run();
  const fallback = resolveAgent(db, undefined, '什么是聚合');
  assert.ok(!('error' in fallback));
  assert.equal(fallback.agent.name, '值班诊断员');
  assert.equal(fallback.reason, 'auto');
  // 停用预算管家：视同未命中回落通用助手（先恢复通用助手）。
  db.prepare("UPDATE ai_workbench_agents SET enabled = 1 WHERE name = '通用助手'").run();
  db.prepare("UPDATE ai_workbench_agents SET enabled = 0 WHERE name = '预算管家'").run();
  const fallbackBudget = resolveAgent(db, undefined, '这个月 AI 花了多少');
  assert.ok(!('error' in fallbackBudget));
  assert.equal(fallbackBudget.agent.name, '通用助手');
  // 自定义角色不参与关键词自动匹配。
  seedCustomRole(db, 'aiwb-p4b5-测试角色');
  const customAuto = resolveAgent(db, undefined, 'aiwb-p4b5-测试角色在吗');
  assert.ok(!('error' in customAuto));
  assert.equal(customAuto.reason, 'auto');
  assert.notEqual(customAuto.agent.name, 'aiwb-p4b5-测试角色');
  // 全部停用 → agent_missing。
  db.prepare('UPDATE ai_workbench_agents SET enabled = 0').run();
  assert.deepEqual(resolveAgent(db, undefined, '任意一句'), { error: 'agent_missing' });
}

test('AC-05：自动匹配新增关键词 / 顺序（知识 → 通用助手，诊断优先）/ 停用回落 / 全停用', (t) => {
  const db = makeDb(t);
  const samples: Array<[string, string]> = [
    ['订阅 TTL 怎么配置', '通用助手'],
    ['什么是聚合', '通用助手'],
    ['这个文档怎么写', '通用助手'],
    ['AI 聚合的成员有哪些', '配置师'],
    ['订阅 403 了，文档里怎么说', '值班诊断员'],
    ['这个月 AI 花了多少', '预算管家'],
    // 「异常消费」含既有诊断关键词「异常」→ 诊断优先（01 §4.1-e 顺序）。
    ['异常消费', '值班诊断员'],
    ['昨晚服务挂了', '值班诊断员'],
    ['费用超支了', '预算管家'],
    ['复盘报告怎么写', '事故复盘员'],
    ['操作记录在哪', '安全审计员'],
    ['版本回滚怎么弄', '配置师'],
  ];
  assertAutoMatchSamples(db, samples);
  assertKeywordGroups(db);
  assertAutoFallbackAndDisabled(db);
});
