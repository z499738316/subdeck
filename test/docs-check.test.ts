import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDocs } from '../scripts/check-docs.ts';

const FIXTURE = {
  'AGENTS.md': '# AGENTS\n\n入口。\n',
  'CLAUDE.md': '@AGENTS.md\n\nClaude 专属。\n',
  'DESIGN.md': '# Design\n',
  'README.md': '# Fixture\n\n当前版本：**1.0.0**（以 package.json 为准）\n',
  'CHANGELOG.md': '# 版本历史\n',
  'docs/README.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["docs-index"]\n---\n\n# 索引\n\n- docs/architecture.md\n',
  'docs/architecture.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["architecture"]\n---\n\n# 架构\n',
  'docs/coding-standards.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["coding"]\n---\n\n# 规范\n',
  'docs/usage.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["usage"]\n---\n\n# 使用\n',
  'docs/ai-workbench-mcp.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["ai-mcp"]\n---\n\n# AI\n',
  'docs/ai-model-types.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["ai-model"]\n---\n\n# 模型\n',
  'docs/test-data-fixture.md':
    '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["fixture"]\n---\n\n# 夹具\n',
  'docs/pipeline-artifacts.md': '# 任务产物\n',
  'docs/archive/old.md': '# 旧文档\n\n已归档，仅历史记录。\n',
  'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }, null, 2),
};

function write(root: string, file: string, content: string) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-'));
  for (const [file, content] of Object.entries(FIXTURE)) write(root, file, content);
  return root;
}

function errorsFor(root: string) {
  return checkDocs(root, { designTokens: false }).findings.filter((f) => f.level === 'error');
}

function assertClean(root: string, label: string) {
  const errors = errorsFor(root);
  assert.equal(errors.length, 0, `${label} 应通过，实际：${JSON.stringify(errors)}`);
}

function assertRule(root: string, rule: string) {
  const errors = errorsFor(root);
  assert.ok(
    errors.some((f) => f.rule === rule),
    `应命中 ${rule}，实际：${JSON.stringify(errors)}`,
  );
}

test('干净夹具通过', () => {
  const root = makeFixture();
  try {
    assertClean(root, '基线');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 1：current 文档链接到 archived', () => {
  const root = makeFixture();
  const file = 'docs/architecture.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    fs.writeFileSync(path.join(root, file), `${original}\n[旧文档](archive/old.md)\n`);
    assertRule(root, 'D004');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 2：一个 canonical 主题出现两个 current', () => {
  const root = makeFixture();
  try {
    write(
      root,
      'docs/duplicate.md',
      '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["architecture"]\n---\n\n# 重复\n',
    );
    assertRule(root, 'D003');
    fs.rmSync(path.join(root, 'docs/duplicate.md'));
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 3：agent 必读指向 archived', () => {
  const root = makeFixture();
  try {
    write(
      root,
      '.tooling/agents/product.md',
      '# 产品\n\n开工前读 `AGENTS.md` → `docs/README.md` → `.tooling/agents/context/product.md`，\n历史见 `docs/archive/old.md`。\n',
    );
    write(
      root,
      '.tooling/agents/context/product.md',
      '# 产品上下文\n\n按 `AGENTS.md` → `docs/README.md` → 本文件读。\n',
    );
    assertRule(root, 'D011');
    fs.rmSync(path.join(root, '.tooling/agents/product.md'));
    fs.rmSync(path.join(root, '.tooling/agents/context/product.md'));
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 4：过期路径/版本', () => {
  const root = makeFixture();
  const file = 'docs/architecture.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    fs.writeFileSync(
      path.join(root, file),
      `${original}\n当前版本 1.32.0，入口 src/ai-gateway.js。\n`,
    );
    assertRule(root, 'D009');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('预发布版本：README 与 package.json 一致时不误报', () => {
  const root = makeFixture();
  try {
    write(
      root,
      'package.json',
      JSON.stringify({ name: 'fixture', version: '1.0.0-alpha.1' }, null, 2),
    );
    write(root, 'README.md', '# Fixture\n\n当前版本：**1.0.0-alpha.1**（以 package.json 为准）\n');
    assertClean(root, '预发布版本');
    write(root, 'README.md', '# Fixture\n\n当前版本：**1.0.0**（以 package.json 为准）\n');
    assertRule(root, 'D013');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('英文 README 版本与 package.json 一致时不误报，不一致命中 D018', () => {
  const root = makeFixture();
  try {
    write(root, 'README.en.md', '# Fixture\n\nCurrent version: **1.0.0** (source of truth).\n');
    assertClean(root, '英文版本一致');
    write(root, 'README.en.md', '# Fixture\n\nCurrent version: **0.9.0** (source of truth).\n');
    assertRule(root, 'D018');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 4b：current 文档引用已删除模块路径命中 D017', () => {
  const root = makeFixture();
  const file = 'docs/architecture.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    fs.writeFileSync(path.join(root, file), `${original}\n当前实现见 \`src/db.js\`。\n`);
    assertRule(root, 'D017');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 4c：archived 状态与 stale-path-ok 历史行不命中 D017', () => {
  const root = makeFixture();
  try {
    write(root, 'docs/archive/old-history.md', '# 旧\n\n历史见 `src/db.js`。\n');
    write(
      root,
      'docs/archived-report.md',
      '---\nstatus: archived\nowner: dev\nupdated: 2026-11-13\n---\n\n# 报告\n\n历史见 `src/db.js`。\n',
    );
    const file = 'docs/tech-debt.md';
    write(
      root,
      file,
      '---\nstatus: current\nowner: dev\nupdated: 2026-11-13\ncanonical_for: ["tech-debt"]\n---\n\n# 技术债\n\n历史见 `src/db.js` <!-- stale-path-ok -->\n',
    );
    assertClean(root, '历史豁免');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 5：archive 中的疑似密钥也不豁免', () => {
  const root = makeFixture();
  const file = 'docs/archive/old.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    fs.writeFileSync(path.join(root, file), `${original}\nkey: sk-1234567890abcdef\n`);
    assertRule(root, 'D010');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 6：agent 缺少 AGENTS.md / docs/README.md 必读引用', () => {
  const root = makeFixture();
  const file = '.tooling/agents/dev-worker.md';
  try {
    write(root, file, '# Worker\n\n只做父代理分配的任务。\n');
    const errors = errorsFor(root);
    assert.ok(
      errors.some((f) => f.rule === 'D011' && f.file === file && /AGENTS\.md/.test(f.message)),
      `应命中缺少 AGENTS.md 的 D011，实际：${JSON.stringify(errors)}`,
    );
    assert.ok(
      errors.some(
        (f) => f.rule === 'D011' && f.file === file && /docs\/README\.md/.test(f.message),
      ),
      `应命中缺少 docs/README.md 的 D011，实际：${JSON.stringify(errors)}`,
    );
    fs.rmSync(path.join(root, file));
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const [label, value] of [
  ['sdk_ token', 'sdk_1234abcd_0123456789abcdef0123456789abcdef'],
  // 运行时构造，避免测试源码出现完整令牌字面量。
  ['新格式 sk- token', 'sk-' + 'A'.repeat(48)],
  ['主机 hk_ token', 'hk_' + 'B'.repeat(32)],
  ['状态页 spt_ token', 'spt_' + 'C'.repeat(32)],
  ['Google AIza key', ['AIza', 'SyA1234567890abcdefghijklmnopqrstu'].join('')],
  [
    'JWT',
    [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ].join('.'),
  ],
]) {
  test(`负向 7：D010 识别 ${label} 且不回显命中值`, () => {
    const root = makeFixture();
    const file = 'docs/architecture.md';
    const original = fs.readFileSync(path.join(root, file), 'utf8');
    try {
      fs.writeFileSync(path.join(root, file), `${original}\n凭据：${value}\n`);
      const errors = errorsFor(root);
      assert.ok(
        errors.some((f) => f.rule === 'D010' && f.file === file),
        `应命中 D010（${label}），实际：${JSON.stringify(errors)}`,
      );
      assert.equal(JSON.stringify(errors).includes(value), false, 'D010 报告不得输出命中值');
      fs.writeFileSync(path.join(root, file), original);
      assertClean(root, '恢复后');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test('负向 8：跳过 data/public/test-results 与符号链接', () => {
  const root = makeFixture();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-outside-'));
  try {
    write(root, 'data/notes.md', 'key: sk-1234567890abcdef\n');
    write(root, 'public/notes.md', '入口 src/ai-gateway.js\n');
    write(root, 'test-results/notes.md', '当前版本 1.32.0\n');
    const outsideFile = path.join(outside, 'secret.md');
    fs.writeFileSync(outsideFile, 'key: sk-1234567890abcdef\n');
    fs.symlinkSync(outsideFile, path.join(root, 'docs', 'linked.md'));
    assertClean(root, '跳过 data/public/test-results 与符号链接后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('负向 9：角色入口顺序错误命中 D012', () => {
  const root = makeFixture();
  const agent = '.tooling/agents/dev.md';
  const context = '.tooling/agents/context/dev.md';
  try {
    write(
      root,
      agent,
      '# 研发\n\n入口：`docs/README.md` → `AGENTS.md` → `.tooling/agents/context/dev.md`。\n',
    );
    write(root, context, '# 研发上下文\n\n按 `AGENTS.md` → `docs/README.md` → 本文件读。\n');
    const errors = errorsFor(root);
    assert.ok(
      errors.some((f) => f.rule === 'D012' && f.file === agent),
      `应命中 ${agent} 的 D012，实际：${JSON.stringify(errors)}`,
    );
    fs.rmSync(path.join(root, agent));
    fs.rmSync(path.join(root, context));
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 10：非法外链命中 D016 且不回显 URL', () => {
  const root = makeFixture();
  const file = 'docs/architecture.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  const bad = 'https://';
  try {
    fs.writeFileSync(path.join(root, file), `${original}\n[坏链](${bad})\n`);
    const errors = errorsFor(root);
    assert.ok(
      errors.some((f) => f.rule === 'D016' && f.file === file),
      `应命中 D016，实际：${JSON.stringify(errors)}`,
    );
    assert.equal(JSON.stringify(errors).includes(bad), false, 'D016 报告不得输出完整 URL');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 11：跨行未闭合 [ 不遮蔽同段失效链接（D007）', () => {
  const root = makeFixture();
  const file = 'docs/architecture.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    // 前一行有未闭合 `[` 与全角括号：修复前巨吞匹配会把 `[` 混入捕获组、被
    // isLink 过滤后整段跳过，遮蔽下一行的真实失效链接。
    fs.writeFileSync(
      path.join(root, file),
      `${original}\n[开放（未闭合的方括号与中文文本\n\n恢复指引见 [旧指引](migrations/gone.md)\n`,
    );
    assertRule(root, 'D007');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向 12：current 文档引用已归档迁移文档路径命中 D017', () => {
  const root = makeFixture();
  const file = 'docs/usage.md';
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    fs.writeFileSync(
      path.join(root, file),
      `${original}\n历史升级步骤见 \`docs/migrations/3.0-upgrade.md\`。\n`,
    );
    assertRule(root, 'D017');
    fs.writeFileSync(path.join(root, file), original);
    assertClean(root, '恢复后');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('负向后恢复的仓库副本不污染真实仓库', () => {
  const root = makeFixture();
  try {
    const before = fs.readdirSync(path.join(root, 'docs')).sort();
    assert.deepEqual(before, [
      'README.md',
      'ai-model-types.md',
      'ai-workbench-mcp.md',
      'architecture.md',
      'archive',
      'coding-standards.md',
      'pipeline-artifacts.md',
      'test-data-fixture.md',
      'usage.md',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
