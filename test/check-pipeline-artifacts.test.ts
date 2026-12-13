import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'check-pipeline-artifacts.ts');

const REQ_OK = '# 01 需求：夹具\n\n- AC1：场景一\n- AC2：场景二\n';
const REQ_NO_AC = '# 01 需求：夹具\n\n需求描述：只有文字，没有任何编号条目。\n';
const DEV_OK =
  '# 03 研发：夹具\n\n## 2. AC 覆盖对照\n\n| AC | 实现 |\n| --- | --- |\n| AC-01 | 已实现 |\n| AC-02 | 已实现 |\n';
const DEV_NO_TABLE = '# 03 研发：夹具\n\n实现说明：AC-01、AC-02 均已完成。\n';
const DEV_MISSING_AC2 =
  '# 03 研发：夹具\n\n## 2. AC 覆盖对照\n\n| AC | 实现 |\n| --- | --- |\n| AC-01 | 已实现 |\n';
const TEST_OK =
  '# 04 测试：夹具\n\n| AC | 结论 |\n| --- | --- |\n| AC-01 | 通过 |\n| AC-02 | 通过 |\n';
const TEST_NO_CONCLUSION =
  '# 04 测试：夹具\n\n| AC | 结论 |\n| --- | --- |\n| AC-01 | 通过 |\n| AC-02 | 观察中 |\n';
const DEPLOY_RELEASE_FULL =
  '# 05 部署：夹具\n\n## 回滚\n\n回退到上一版。\n\n## 备份\n\n已备份。\n\n## 冒烟\n\n已完成冒烟。\n\n## 不兼容变更\n\n无。\n\n## 镜像 digest\n\ndigest 已记录。\n';
const DEPLOY_RELEASE_NO_ROLLBACK =
  '# 05 部署：夹具\n\n## 备份\n\n已备份。\n\n## 冒烟\n\n已完成冒烟。\n\n## 不兼容变更\n\n无。\n\n## 镜像 digest\n\ndigest 已记录。\n';
const DEPLOY_SKIP_FULL =
  '# 05 部署记录\n\n- 跳过原因：本任务不发布。\n- 回滚：git revert 对应提交。\n- 不兼容变更：无。\n- 备份：不适用。\n- 冒烟：不适用。\n- 镜像 digest：不适用。\n';
const DEPLOY_SKIP_NO_REASON =
  '# 05 部署记录\n\n- 回滚：git revert 对应提交。\n- 不兼容变更：无。\n- 备份：不适用。\n- 冒烟：不适用。\n- 镜像 digest：不适用。\n';
const DEPLOY_SKIP_WARN_ONLY =
  '# 05 部署记录\n\n- 跳过原因：本任务不发布。\n- 回滚：git revert 对应提交。\n- 不兼容变更：无。\n';

interface ArtifactFinding {
  level: string;
  stage: string;
  file: string;
  message: string;
  fix: string;
  ac: number | null;
}

interface ArtifactPayload {
  fails: number;
  warns: number;
  findings: ArtifactFinding[];
}

function makeRoot(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-artifacts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function state(ui: string, deploy: string) {
  return JSON.stringify({ stages: { ui: { status: ui }, deploy: { status: deploy } } });
}

function makeTask(root: string, id: string, files: Record<string, string>) {
  const dir = path.join(root, '.claude', 'pipeline', id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

function run(root: string, args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
  const payload: ArtifactPayload | null = args.includes('--json')
    ? JSON.parse(result.stdout)
    : null;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, payload };
}

function payloadOf(value: ArtifactPayload | null): ArtifactPayload {
  assert.ok(value, '--json 运行时必须返回 payload');
  return value;
}

function assertFindingShape(finding: ArtifactFinding) {
  assert.ok(['FAIL', 'WARN'].includes(finding.level));
  assert.ok(['product', 'ui', 'dev', 'test', 'deploy'].includes(finding.stage));
  assert.ok(finding.file);
  assert.ok(finding.message);
  assert.ok(typeof finding.fix === 'string' && finding.fix.length > 0);
  assert.ok(finding.ac === null || Number.isInteger(finding.ac));
}

test('01 无 AC 编号：FAIL stage=product ac=null fix 非空，strict 退出 1', (t) => {
  const root = makeRoot(t);
  makeTask(root, 'case', {
    '01-requirements.md': REQ_NO_AC,
    '03-dev.md': DEV_OK,
    '04-test.md': TEST_OK,
    '05-deploy.md': DEPLOY_RELEASE_FULL,
    'state.json': state('skipped', 'done'),
  });
  const { status, payload } = run(root, ['--task', 'case', '--stage', 'dev', '--strict', '--json']);
  assert.equal(status, 1);
  assert.equal(payloadOf(payload).fails, 1);
  assert.equal(payloadOf(payload).warns, 0);
  const [finding] = payloadOf(payload).findings;
  assertFindingShape(finding);
  assert.equal(finding.level, 'FAIL');
  assert.equal(finding.stage, 'product');
  assert.equal(finding.file, '01-requirements.md');
  assert.equal(finding.ac, null);
});

test('03 缺覆盖对照章节或未提及 AC：FAIL stage=dev，后者带 ac=2', (t) => {
  const noTable = makeRoot(t);
  makeTask(noTable, 'case', {
    '01-requirements.md': REQ_OK,
    '03-dev.md': DEV_NO_TABLE,
    'state.json': state('skipped', 'done'),
  });
  const a = run(noTable, ['--task', 'case', '--stage', 'dev', '--strict', '--json']);
  assert.equal(a.status, 1);
  assert.equal(payloadOf(a.payload).fails, 1);
  assert.equal(payloadOf(a.payload).findings[0].stage, 'dev');
  assert.equal(payloadOf(a.payload).findings[0].file, '03-dev.md');
  assert.match(payloadOf(a.payload).findings[0].message, /AC 覆盖对照/);

  const missing = makeRoot(t);
  makeTask(missing, 'case', {
    '01-requirements.md': REQ_OK,
    '03-dev.md': DEV_MISSING_AC2,
    'state.json': state('skipped', 'done'),
  });
  const b = run(missing, ['--task', 'case', '--stage', 'dev', '--strict', '--json']);
  assert.equal(b.status, 1);
  assert.equal(payloadOf(b.payload).fails, 1);
  assert.equal(payloadOf(b.payload).findings[0].stage, 'dev');
  assert.equal(payloadOf(b.payload).findings[0].ac, 2);
  assertFindingShape(payloadOf(b.payload).findings[0]);
});

test('04 未提及 AC → FAIL；提及但同行无结论 → WARN 且 strict 不阻断', (t) => {
  const missing = makeRoot(t);
  makeTask(missing, 'case', {
    '01-requirements.md': REQ_OK,
    '04-test.md': '# 04 测试\n\n| AC | 结论 |\n| --- | --- |\n| AC-01 | 通过 |\n',
    'state.json': state('skipped', 'done'),
  });
  const a = run(missing, ['--task', 'case', '--stage', 'test', '--strict', '--json']);
  assert.equal(a.status, 1);
  assert.equal(payloadOf(a.payload).fails, 1);
  assert.equal(payloadOf(a.payload).findings[0].stage, 'test');
  assert.equal(payloadOf(a.payload).findings[0].ac, 2);

  const noConclusion = makeRoot(t);
  makeTask(noConclusion, 'case', {
    '01-requirements.md': REQ_OK,
    '04-test.md': TEST_NO_CONCLUSION,
    'state.json': state('skipped', 'done'),
  });
  const b = run(noConclusion, ['--task', 'case', '--stage', 'test', '--strict', '--json']);
  assert.equal(b.status, 0);
  assert.equal(payloadOf(b.payload).fails, 0);
  assert.equal(payloadOf(b.payload).warns, 1);
  assert.equal(payloadOf(b.payload).findings[0].level, 'WARN');
  assert.equal(payloadOf(b.payload).findings[0].stage, 'test');
  assert.equal(payloadOf(b.payload).findings[0].ac, 2);
});

test('02-ui 仅在 UI 非 skipped/pending 且缺失时 FAIL', (t) => {
  for (const [status, expected] of [
    ['running', 1],
    ['done', 1],
    ['skipped', 0],
    ['pending', 0],
  ] as Array<[string, number]>) {
    const root = makeRoot(t);
    makeTask(root, 'case', {
      '01-requirements.md': REQ_OK,
      '03-dev.md': DEV_OK,
      'state.json': state(status, 'done'),
    });
    const result = run(root, ['--task', 'case', '--stage', 'dev', '--strict', '--json']);
    assert.equal(result.status, expected === 1 ? 1 : 0, status);
    const uiFindings = payloadOf(result.payload).findings.filter((f) => f.file === '02-ui.md');
    assert.equal(uiFindings.length, expected, status);
    if (expected) {
      assert.equal(uiFindings[0].level, 'FAIL');
      assert.equal(uiFindings[0].stage, 'ui');
      assert.equal(uiFindings[0].ac, null);
    }
  }
});

test('05 缺失在任何 deploy 状态都 FAIL；release 缺回滚逐项 FAIL', (t) => {
  for (const status of ['done', 'running', 'pending', 'skipped', 'unknown']) {
    const root = makeRoot(t);
    makeTask(root, 'case', {
      '01-requirements.md': REQ_OK,
      'state.json': state('skipped', status),
    });
    const result = run(root, ['--task', 'case', '--stage', 'deploy', '--strict', '--json']);
    assert.equal(result.status, 1, status);
    assert.equal(payloadOf(result.payload).fails, 1, status);
    const [finding] = payloadOf(result.payload).findings;
    assert.equal(finding.level, 'FAIL');
    assert.equal(finding.stage, 'deploy');
    assert.equal(finding.file, '05-deploy.md');
    assert.equal(finding.ac, null);
  }

  const root = makeRoot(t);
  makeTask(root, 'case', {
    '01-requirements.md': REQ_OK,
    '05-deploy.md': DEPLOY_RELEASE_NO_ROLLBACK,
    'state.json': state('skipped', 'done'),
  });
  const result = run(root, ['--task', 'case', '--stage', 'deploy', '--strict', '--json']);
  assert.equal(result.status, 1);
  assert.equal(payloadOf(result.payload).fails, 1);
  assert.match(payloadOf(result.payload).findings[0].message, /回滚/);
});

test('deploy skipped 的 05：缺跳过原因/回滚/不兼容变更 FAIL，缺备份/冒烟/digest 仅 WARN', (t) => {
  const noReason = makeRoot(t);
  makeTask(noReason, 'case', {
    '01-requirements.md': REQ_OK,
    '05-deploy.md': DEPLOY_SKIP_NO_REASON,
    'state.json': state('skipped', 'skipped'),
  });
  const a = run(noReason, ['--task', 'case', '--stage', 'deploy', '--strict', '--json']);
  assert.equal(a.status, 1);
  assert.equal(payloadOf(a.payload).fails, 1);
  assert.match(payloadOf(a.payload).findings[0].message, /跳过原因/);

  const warnOnly = makeRoot(t);
  makeTask(warnOnly, 'case', {
    '01-requirements.md': REQ_OK,
    '05-deploy.md': DEPLOY_SKIP_WARN_ONLY,
    'state.json': state('skipped', 'skipped'),
  });
  const b = run(warnOnly, ['--task', 'case', '--stage', 'deploy', '--strict', '--json']);
  assert.equal(b.status, 0);
  assert.equal(payloadOf(b.payload).fails, 0);
  assert.equal(payloadOf(b.payload).warns, 3);
  assert.deepEqual(
    payloadOf(b.payload)
      .findings.map((f) => f.message)
      .sort(),
    ['缺少「备份」相关内容', '缺少「冒烟」相关内容', '缺少「镜像 digest」相关内容'].sort(),
  );

  const full = makeRoot(t);
  makeTask(full, 'case', {
    '01-requirements.md': REQ_OK,
    '05-deploy.md': DEPLOY_SKIP_FULL,
    'state.json': state('skipped', 'skipped'),
  });
  const c = run(full, ['--task', 'case', '--stage', 'deploy', '--strict', '--json']);
  assert.equal(c.status, 0);
  assert.equal(payloadOf(c.payload).fails, 0);
  assert.equal(payloadOf(c.payload).warns, 0);
});

test('JSON 旧字段保留、人读含 stage/AC/修复、退出码契约不变', (t) => {
  const root = makeRoot(t);
  makeTask(root, 'case', {
    '01-requirements.md': REQ_OK,
    '03-dev.md': DEV_MISSING_AC2,
    'state.json': state('skipped', 'done'),
  });

  const json = run(root, ['--task', 'case', '--stage', 'dev', '--strict', '--json']);
  assert.deepEqual(
    ['task', 'stage', 'strict', 'fails', 'warns', 'findings'].filter(
      (key) => !Object.hasOwn(payloadOf(json.payload), key),
    ),
    [],
  );
  for (const finding of payloadOf(json.payload).findings) {
    for (const key of ['level', 'file', 'message', 'stage', 'fix', 'ac']) {
      assert.ok(Object.hasOwn(finding, key), key);
    }
    assertFindingShape(finding);
  }

  const human = run(root, ['--task', 'case', '--stage', 'dev', '--strict']);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /stage=dev/);
  assert.match(human.stdout, /AC-02/);
  assert.match(human.stdout, /修复：/);

  const nonStrict = run(root, ['--task', 'case', '--stage', 'dev', '--json']);
  assert.equal(nonStrict.status, 0);
  assert.equal(payloadOf(nonStrict.payload).fails, 1);

  const badStage = run(root, ['--task', 'case', '--stage', 'bogus']);
  assert.equal(badStage.status, 2);
  const missingTask = run(root, ['--task', 'no-such-task', '--stage', 'all', '--strict']);
  assert.equal(missingTask.status, 2);
});
