/*
 * LF 放行边界（Phase 4 批 6，AC-14）：ALLOW_LF_FIELD_PATHS 恰 4 项；
 * 触发器 promptTemplate / 产出 markdown 经同一 validateWriteArgs 放行 LF，其余字段与工具仍拒。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOW_LF_FIELD_PATHS,
  hasControlChars,
  hasControlCharsExceptLf,
} from '../src/modules/ai-workbench/tools/validate.js';
import { validateWriteArgs } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';

const CREATE_TRIGGER = {
  body: {
    name: '多行模板',
    type: 'cron',
    schedule: '0 8 * * *',
    promptTemplate: '第一行\n第二行 / 100% 正常',
  },
};
const UPDATE_TRIGGER = {
  id: 1,
  body: { promptTemplate: '第一行\n第二行' },
};
const CREATE_POSTMORTEM = {
  body: {
    title: '复盘',
    type: 'postmortem',
    definition: { markdown: '第一行\n第二行', sourceEventId: 1 },
  },
};

function validate(tool: string, args: Record<string, unknown>): unknown {
  const schema = (WRITE_TOOL_INPUT_SCHEMAS as Record<string, unknown>)[tool];
  assert.ok(schema, `schema ${tool}`);
  return validateWriteArgs(
    JSON.stringify(schema),
    args,
    tool === 'create_output' || tool === 'update_output'
      ? 'tool:output/create'
      : 'tool:trigger/create',
    tool,
  );
}

function rejects(tool: string, args: Record<string, unknown>, label: string): void {
  const schema = (WRITE_TOOL_INPUT_SCHEMAS as Record<string, unknown>)[tool];
  assert.ok(schema, `schema ${tool}`);
  assert.throws(
    () => validateWriteArgs(JSON.stringify(schema), args, 'tool:trigger/create', tool),
    (error: unknown) => error instanceof ToolDispatchError && error.code === 'invalid_args',
    label,
  );
}

test('AC-14 允许清单恰四项且校验器本体口径未改', () => {
  assert.deepEqual([...ALLOW_LF_FIELD_PATHS].sort(), [
    'create_output:body.definition.markdown',
    'create_trigger:body.promptTemplate',
    'update_output:body.definition.markdown',
    'update_trigger:body.promptTemplate',
  ]);
  assert.equal(hasControlChars('\n'), true, '通用校验仍拒 LF');
  assert.equal(hasControlCharsExceptLf('\n'), false, '仅显式清单路径放行 LF');
  assert.equal(hasControlCharsExceptLf('\r'), true);
  assert.equal(hasControlCharsExceptLf('\t'), true);
});

const REJECT_CASES: Array<[string, Record<string, unknown>, string]> = [
  ['create_trigger', { body: { ...CREATE_TRIGGER.body, name: '名\n字' } }, 'name 含 LF'],
  ['create_trigger', { body: { ...CREATE_TRIGGER.body, promptTemplate: '含\r回车' } }, '模板含 CR'],
  ['create_trigger', { body: { ...CREATE_TRIGGER.body, promptTemplate: '含\tTAB' } }, '模板含 TAB'],
  [
    'create_trigger',
    { body: { ...CREATE_TRIGGER.body, promptTemplate: '含\u0000NUL' } },
    '模板含 NUL',
  ],
  [
    'create_trigger',
    { body: { ...CREATE_TRIGGER.body, promptTemplate: '含\u007fDEL' } },
    '模板含 DEL',
  ],
  [
    'create_trigger',
    { body: { ...CREATE_TRIGGER.body, promptTemplate: '字'.repeat(8001) } },
    '模板 8001 字',
  ],
  ['update_trigger', { id: 1, body: { promptTemplate: 'a\r\nb' } }, 'update 模板含 CR'],
  [
    'create_digest_trigger',
    { body: { period: 'daily', schedule: '0 8\n* * *' } },
    'digest schedule 含 LF',
  ],
  [
    'create_digest_trigger',
    { body: { period: 'daily', schedule: '0 8 * * *', promptTemplate: '甲\n乙' } },
    'digest 不收 promptTemplate',
  ],
  ['create_output', { body: { ...CREATE_POSTMORTEM.body, title: '标\n题' } }, '产出 title 含 LF'],
  [
    'create_output',
    {
      body: {
        ...CREATE_POSTMORTEM.body,
        definition: { markdown: 'x', sourceEventId: 1, extra: { a: '1\n2' } },
      },
    },
    '嵌套非白名单值含 LF',
  ],
];

test('AC-14 正向：4 个显式路径放行 LF 且原样保留', () => {
  const created = validate('create_trigger', CREATE_TRIGGER) as {
    body: { promptTemplate: string };
  };
  assert.equal(created.body.promptTemplate, CREATE_TRIGGER.body.promptTemplate);
  const updated = validate('update_trigger', UPDATE_TRIGGER) as {
    body: { promptTemplate: string };
  };
  assert.equal(updated.body.promptTemplate, '第一行\n第二行');
  const output = validate('create_output', CREATE_POSTMORTEM) as {
    body: { definition: { markdown: string } };
  };
  assert.equal(output.body.definition.markdown, '第一行\n第二行');
  const postmortemUpdate = {
    id: 1,
    body: { definition: { markdown: '新\n正文', sourceEventId: 1 } },
  };
  const updatedOutput = validate('update_output', postmortemUpdate) as {
    body: { definition: { markdown: string } };
  };
  assert.equal(updatedOutput.body.definition.markdown, '新\n正文');
});

test('AC-14 负向：其余字段/工具仍拒 LF、CR/TAB/NUL/DEL、超长与嵌套非白名单', () => {
  for (const [tool, args, label] of REJECT_CASES) rejects(tool, args, label);
});

test('AC-14 触发器占位符：未声明占位符在创建/修改时拒绝（与 LF 独立）', async () => {
  // 触发域校验（非 schema 层）：未声明占位符返回固定文案；由 dryRun 拒绝时零提案由集成测试覆盖。
  const { validateTemplatePlaceholders } =
    await import('../src/modules/ai-workbench/triggers/render.js');
  assert.match(
    String(validateTemplatePlaceholders('你好 {{unknown_field}}\n第二行', '')),
    /未声明的占位符/,
  );
  assert.equal(validateTemplatePlaceholders('你好 {{triggerName}}\n第二行', 'service_down'), null);
  // U+2028 / U+2029 不在不可见字符表内（已知边界，文档写明）；LF 放行不外扩路径。
  const lineSep = validate('create_trigger', {
    body: { ...CREATE_TRIGGER.body, promptTemplate: '含\u2028行分隔' },
  });
  assert.ok(lineSep);
});
