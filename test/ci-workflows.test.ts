/**
 * GitHub Actions 工作流静态契约：只读文件，不依赖 YAML 解析库。
 * 目标：权限最小化、无 secrets/自托管/推送、checkout 不持久化凭据、action 固定版本。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const CI_WORKFLOWS = [
  'ci.yml',
  'e2e.yml',
  'codeql.yml',
  'dependency-review.yml',
  'docker-build.yml',
];
const RELEASE_WORKFLOWS = ['docker-publish.yml'];
const AUTOMATION_WORKFLOWS = ['dependabot-notices.yml'];
const WORKFLOWS = [...CI_WORKFLOWS, ...RELEASE_WORKFLOWS, ...AUTOMATION_WORKFLOWS];
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');
const workflows = Object.fromEntries(
  WORKFLOWS.map((name) => [name, read(`.github/workflows/${name}`)]),
);
const ciWorkflows = Object.fromEntries(
  CI_WORKFLOWS.map((name) => [name, read(`.github/workflows/${name}`)]),
);

function setupNodeCount(text: string) {
  return [...text.matchAll(/uses:\s*actions\/setup-node@/g)].length;
}

function checkoutBlocks(text: string) {
  const lines = text.split('\n');
  return lines.flatMap((line: string, index: number) =>
    /uses:\s*actions\/checkout@/.test(line) ? [lines.slice(index, index + 8).join('\n')] : [],
  );
}

function artifactPaths(text: string) {
  return [...text.matchAll(/^\s*path:\s*(\S+)\s*$/gm)].map((match) => match[1]);
}

test('workflow 与 dependabot 文件齐全', () => {
  for (const name of WORKFLOWS)
    assert.ok(fs.existsSync(path.join(root, '.github/workflows', name)));
  assert.ok(fs.existsSync(path.join(root, '.github', 'dependabot.yml')));
});

test('每个 workflow 有顶层只读权限', () => {
  for (const [name, text] of Object.entries(workflows)) {
    assert.match(text, /^permissions:\s*\n\s+contents: read\s*$/m, `${name} 缺少顶层只读权限`);
  }
});

test('CI workflow 不含禁用写法', () => {
  const forbidden = [
    'pull_request_target',
    'secrets.',
    'write-all',
    'contents: write',
    'packages: write',
    'id-token: write',
    'runs-on: self-hosted',
    'push: true',
    'docker push',
    'docker/login-action',
  ];
  for (const [name, text] of Object.entries(ciWorkflows))
    for (const needle of forbidden)
      assert.ok(!text.includes(needle), `${name} 含禁用写法：${needle}`);
});

test('所有 checkout 关闭凭据持久化', () => {
  for (const [name, text] of Object.entries(workflows)) {
    const blocks = checkoutBlocks(text);
    assert.ok(blocks.length > 0, `${name} 未找到 checkout`);
    for (const block of blocks)
      assert.match(block, /persist-credentials:\s*false/, `${name} checkout 未关闭凭据持久化`);
  }
});

test('Node 版本统一引用 .node-version，不再硬编码版本号', () => {
  assert.match(read('.node-version'), /^\d+\.\d+\.\d+\n$/);
  let total = 0;
  for (const [name, text] of Object.entries(workflows)) {
    const setupCount = setupNodeCount(text);
    const fileRefs = [...text.matchAll(/node-version-file:\s*['"]?\.node-version['"]?/g)];
    assert.equal(fileRefs.length, setupCount, `${name} 的 setup-node 必须全部引用 .node-version`);
    assert.doesNotMatch(text, /^\s*node-version\s*:/m, `${name} 不得硬编码 node-version`);
    total += setupCount;
  }
  assert.ok(total > 0, 'workflow 未设置 setup-node');
});

test('CI 覆盖静态检查/测试/门禁/审计命令', () => {
  const ci = workflows['ci.yml'];
  for (const command of [
    'npm run docs:check',
    'npm run licenses:check',
    'npm run public:check',
    'npm run contract:check',
    'npm run check:size',
    'npm run check:no-new-js',
    'npm test',
    'npm run test:web',
    'npm run gate:dev',
    'npm audit --omit=dev --audit-level=high',
    'npm sbom --omit=dev --sbom-format=cyclonedx',
  ])
    assert.ok(ci.includes(command), `ci.yml 缺少命令：${command}`);
  assert.match(ci, /uses: actions\/upload-artifact@v\d+/);
  // npm sbom 需要已安装依赖；审计 job 必须先 npm ci，否则干净 checkout 会 ESBOMPROBLEMS。
  const auditJob = ci.slice(ci.indexOf('  audit:'), ci.indexOf('\n  audit:') + 5000);
  assert.match(auditJob, /^ {6}- run: npm ci$/m);
  // 批次 10k：禁 JS 规则在静态检查 job 内显式执行（不依赖 gate:dev 复用）。
  const docsStatic = ci.slice(ci.indexOf('  docs-static:'), ci.indexOf('\n  backend-test:'));
  assert.match(docsStatic, /^ {6}- run: npm run check:no-new-js$/m);
});

test('发布 workflow 只允许受控 secret、tag/手动触发与多架构推送', () => {
  const release = workflows['docker-publish.yml'];
  assert.match(release, /^on:\s*\n\s+push:\s*\n\s+tags: \['v\*'\]\s*\n\s+workflow_dispatch:/m);
  assert.match(release, /^permissions:\s*\n\s+contents: read\s*$/m);
  assert.match(release, /docker\/login-action@[0-9a-f]{40}/);
  assert.match(release, /push: true/);
  assert.match(release, /platforms: linux\/amd64,linux\/arm64/);
  assert.doesNotMatch(release, /pull_request/);
  assert.doesNotMatch(release, /contents: write|packages: write|id-token: write/);
  const secretRefs = [...new Set([...release.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))];
  assert.deepEqual(secretRefs.sort(), [
    'AGENT_SIGNING_KEY',
    'DOCKERHUB_TOKEN',
    'DOCKERHUB_USERNAME',
  ]);
});

test('e2e workflow 安装 Chromium 并跑并行 e2e', () => {
  const e2e = workflows['e2e.yml'];
  assert.match(e2e, /npx playwright install --with-deps chromium/);
  assert.match(e2e, /npm run e2e:sharded/);
  assert.match(e2e, /uses: actions\/upload-artifact@v\d+/);
  assert.match(e2e, /path: test-results\//);
  assert.match(e2e, /if: failure\(\)/);
});

test('docker 构建不推送且只用临时测试 key', () => {
  const docker = workflows['docker-build.yml'];
  assert.match(docker, /^ {2}push:/m);
  assert.match(docker, /^ {2}pull_request:/m);
  assert.match(docker, /openssl genpkey -algorithm ed25519/);
  assert.match(docker, /chmod 600/);
  assert.match(docker, /AGENT_TEST_BUILD=1/);
  assert.match(docker, /AGENT_TEST_PUBLIC_KEY_B64=/);
  assert.match(docker, /--secret id=agent_signing_key,src=/);
  assert.match(docker, /-t sub-deck:dev-test \./);
  assert.match(docker, /docker run --rm --entrypoint ls sub-deck:dev-test \/app\/licenses/);
});

test('第三方 action 固定完整 commit SHA', () => {
  for (const [name, text] of Object.entries(workflows)) {
    const refs = [...text.matchAll(/uses:\s*([^\s#]+)/g)].map((match) => match[1]);
    for (const ref of refs) {
      if (/^(actions|github)\//.test(ref)) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${name} 第三方 action 未固定 SHA：${ref}`);
    }
  }
});

test('CodeQL 权限最小化', () => {
  const codeql = workflows['codeql.yml'];
  assert.match(codeql, /github\/codeql-action\/init@v\d+/);
  assert.match(codeql, /github\/codeql-action\/analyze@v\d+/);
  assert.match(codeql, /languages: javascript-typescript/);
  assert.match(codeql, /schedule:/);
  assert.match(codeql, /security-events: write/);
  assert.ok(
    codeql.indexOf('security-events: write') > codeql.indexOf('\njobs:'),
    'security-events: write 只能出现在 job 级',
  );
});

test('dependency-review 高危阻断且只读', () => {
  const review = workflows['dependency-review.yml'];
  assert.match(review, /^ {2}pull_request:/m);
  assert.match(review, /uses: actions\/dependency-review-action@v\d+/);
  assert.match(review, /fail-on-severity: high/);
  assert.doesNotMatch(review, /pull-requests:\s*write/);
});

test('dependabot 覆盖 npm/actions/docker 且每周检查', () => {
  const dependabot = read('.github/dependabot.yml');
  for (const ecosystem of ['npm', 'github-actions', 'docker'])
    assert.match(dependabot, new RegExp(`package-ecosystem:\\s*${ecosystem}\\b`));
  assert.ok((dependabot.match(/interval: weekly/g) || []).length >= 3);
  assert.doesNotMatch(dependabot, /automerge|auto-merge/i);
});

test('Dependabot PR 自动同步许可证清单与基础镜像引用并重新触发检查', () => {
  const sync = workflows['dependabot-notices.yml'];
  assert.match(sync, /^ {2}pull_request_target:/m);
  assert.match(sync, /github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'/);
  assert.match(sync, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(sync, /npm ci --ignore-scripts/);
  assert.match(sync, /check-licenses\.ts --write/);
  assert.match(sync, /check-licenses\.ts --write-docker/);
  assert.match(sync, /unexpected files in Dependabot PR/);
  assert.match(sync, /actions\/workflows\/\$\{workflow\}\/dispatches/);
  assert.match(sync, /permissions:\s*\n\s+contents: write\s*\n\s+actions: write/);
  for (const name of ['ci.yml', 'e2e.yml', 'docker-build.yml', 'codeql.yml'])
    assert.match(workflows[name], /^ {2}workflow_dispatch:$/m);
});

test('artifact 上传路径不含敏感数据', () => {
  for (const [name, text] of Object.entries(workflows)) {
    assert.ok(!text.includes('secret.key'), `${name} 不应出现 secret.key`);
    for (const artifactPath of artifactPaths(text))
      assert.doesNotMatch(
        artifactPath,
        /(^|\/)(data|\.env|secret\.key)(\/|$)/,
        `${name} artifact 路径可能包含敏感数据：${artifactPath}`,
      );
  }
});
