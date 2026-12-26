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
const CONTROLLED_WORKFLOWS = ['nightly.yml'];
const RELEASE_WORKFLOWS = ['docker-publish.yml'];
const AUTOMATION_WORKFLOWS = [
  'dependabot-notices.yml',
  'dependabot-auto-merge.yml',
  'dependabot-update-branches.yml',
];
const NO_CHECKOUT_WORKFLOWS = ['dependabot-auto-merge.yml', 'dependabot-update-branches.yml'];
const WORKFLOWS = [
  ...CI_WORKFLOWS,
  ...CONTROLLED_WORKFLOWS,
  ...RELEASE_WORKFLOWS,
  ...AUTOMATION_WORKFLOWS,
];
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

function runBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  const runRe = /^(\s*)(?:-\s+)?run:\s*(.*)$/;
  for (let index = 0; index < lines.length; index += 1) {
    const match = runRe.exec(lines[index]);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2].trim();
    if (rest && rest !== '|' && rest !== '>' && rest !== '>-') {
      blocks.push(rest);
      continue;
    }
    const collected: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (!line.trim()) {
        collected.push('');
        cursor += 1;
        continue;
      }
      const lineIndent = (line.match(/^(\s*)/)?.[1] ?? '').length;
      if (lineIndent <= indent) break;
      collected.push(line);
      cursor += 1;
    }
    blocks.push(collected.join('\n'));
  }
  return blocks;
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
    if (blocks.length === 0) {
      assert.ok(NO_CHECKOUT_WORKFLOWS.includes(name), `${name} 未找到 checkout`);
      continue;
    }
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
    'npm run check:size:all',
    'npm run format:check:all',
    'npm run check:skip-baseline',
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
  assert.match(docsStatic, /^ {6}- run: npm run check:size:all$/m);
  assert.match(docsStatic, /^ {6}- run: npm run format:check:all$/m);
  assert.match(docsStatic, /^ {6}- run: npm run check:skip-baseline$/m);
});

test('nightly 受控工作流：触发器/只读权限/输入校验/无 secrets 与生产默认值', () => {
  const nightly = workflows['nightly.yml'];
  assert.match(nightly, /^on:\s*\n\s*schedule:/m);
  assert.match(nightly, /workflow_dispatch:/);
  assert.doesNotMatch(nightly, /^\s*pull_request:/m);
  assert.doesNotMatch(nightly, /^\s*push:/m);
  assert.match(nightly, /^permissions:\s*\n\s+contents: read\s*$/m);
  assert.match(nightly, /timeout-minutes:\s*\d+/);
  assert.match(nightly, /scripts\/run-controlled-tests\.ts/);
  for (const forbidden of [
    'secrets.',
    'pull_request_target',
    'write-all',
    'contents: write',
    'packages: write',
    'id-token: write',
    'runs-on: self-hosted',
    'docker push',
    'https://',
    'http://',
  ]) {
    assert.ok(!nightly.includes(forbidden), `nightly 含禁用/外链写法：${forbidden}`);
  }
  for (const needle of [
    'mode:',
    'realdata_dir:',
    'perf_suites:',
    'choice',
    'case "$mode" in',
    'all|realdata|perf',
    'case "$perf" in',
    'none|fixture|bench|all',
    '${#dir}',
    '512',
    'grep -Eq',
    'must be a single line',
    'SUBDECK_REALTEST_DIR',
    'FIXTURE_PERF=1',
    'W1_BENCH=1',
  ]) {
    assert.ok(nightly.includes(needle), `nightly 缺少输入校验/受控配置：${needle}`);
  }
  const blocks = runBlocks(nightly);
  assert.ok(blocks.length > 0, 'nightly 应有 run 步骤');
  for (const block of blocks) {
    assert.doesNotMatch(block, /github\.event\.inputs/, '禁止把 event inputs 直接插入 run');
    assert.doesNotMatch(block, /\$\{\{\s*github\.event\./, 'run 中禁止直接插值 event 数据');
  }
  const validation = blocks.find((block) => block.includes('DISPATCH_MODE')) || '';
  assert.match(validation, /case "\$mode" in/);
  assert.ok(validation.includes("grep -Eq '^[A-Za-z0-9._/-]+$'"), validation);
  assert.match(validation, /printf 'SUBDECK_REALTEST_DIR=%s\\n'/);
  const refs = [...nightly.matchAll(/uses:\s*([^\s#]+)/g)].map((match) => match[1]);
  assert.ok(refs.length >= 2, 'nightly 应包含 checkout 与 setup-node');
  for (const ref of refs) {
    assert.match(ref, /@[0-9a-f]{40}$/, `nightly action 未固定完整 commit SHA：${ref}`);
  }
});

test('2FA e2e 断言失败消息不含响应体原文', () => {
  const spec = read('e2e/security/two-factor.spec.ts');
  assert.equal(spec.includes('.text()'), false, '2FA e2e 不得把响应体原文拼入断言消息');
  assert.ok(spec.includes('读取 2FA 状态应返回 200'));
  assert.ok(spec.includes('2FA 验证应返回 200'));
});

test('默认 PR/push 工作流不运行受控 realdata/perf，不含受控环境默认值', () => {
  for (const name of ['ci.yml', 'e2e.yml']) {
    const text = workflows[name];
    for (const needle of [
      'scripts/run-controlled-tests.ts',
      'SUBDECK_REALTEST_DIR',
      'FIXTURE_PERF',
      'W1_BENCH',
      'E2E_VM_URL',
      'secrets.',
    ]) {
      assert.ok(!text.includes(needle), `${name} 不应包含受控配置：${needle}`);
    }
  }
});

test('受控外部真实服务 e2e 仅显式环境门控，默认不指向生产', () => {
  const spec = read('e2e/monitor/monitor-history-real-vm.spec.ts');
  assert.match(spec, /Boolean\(process\.env\.E2E_VM_URL\)/);
  assert.match(spec, /process\.env\.E2E_VM_ENABLED === '1'/);
  assert.match(spec, /test\.skip\(!REAL_VM/);
  assert.doesNotMatch(spec, /https?:\/\//);
  const config = read('e2e/playwright.config.ts');
  assert.match(config, /VM_ENABLED: process\.env\.E2E_VM_ENABLED \|\| '0'/);
  assert.match(config, /VM_URL: process\.env\.E2E_VM_URL \|\| ''/);
  const nightly = workflows['nightly.yml'];
  assert.doesNotMatch(nightly, /E2E_VM_URL\s*[:=]\s*\S/);
});

test('发布 workflow 只允许受控 secret、tag/手动触发与多架构推送', () => {
  const release = workflows['docker-publish.yml'];
  assert.match(release, /^on:\s*\n\s+push:\s*\n\s+tags: \['v\*'\]\s*\n\s+workflow_dispatch:/m);
  assert.match(release, /^permissions:\s*\n\s+contents: read\s*$/m);
  assert.match(release, /docker\/login-action@[0-9a-f]{40}/);
  assert.match(release, /push: true/);
  assert.match(release, /platforms: linux\/amd64,linux\/arm64/);
  assert.doesNotMatch(release, /pull_request/);
  assert.doesNotMatch(release, /contents: write|packages: write|write-all/);
  const signStart = release.indexOf('\n  sign:');
  assert.ok(signStart > release.indexOf('\njobs:'), '缺少独立 sign job');
  const idTokenAt = release.indexOf('id-token: write');
  assert.ok(idTokenAt > signStart, 'id-token: write 只能出现在签名 job 级');
  assert.equal(
    release.indexOf('id-token: write', idTokenAt + 1),
    -1,
    'id-token: write 只能出现一次',
  );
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
  assert.match(sync, /APPROVE_TOKEN: \$\{\{ secrets\.DEPENDABOT_APPROVE_TOKEN \}\}/);
  assert.match(sync, /status=action_required/);
  assert.match(sync, /actions\/runs\/\$\{run_id\}\/approve/);
  assert.match(sync, /permissions:\s*\n\s+contents: write\s*\n\s+actions: write/);
  for (const name of ['ci.yml', 'e2e.yml', 'docker-build.yml', 'codeql.yml'])
    assert.match(workflows[name], /^ {2}workflow_dispatch:$/m);
});

test('Dependabot PR（含 major）自动启用 squash 合并', () => {
  const autoMerge = workflows['dependabot-auto-merge.yml'];
  assert.match(autoMerge, /^ {2}pull_request_target:/m);
  assert.match(autoMerge, /github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'/);
  assert.match(
    autoMerge,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  assert.doesNotMatch(autoMerge, /fetch-metadata|semver-patch|semver-minor|semver-major/);
  assert.match(autoMerge, /gh pr merge --auto --squash "\$PR_URL"/);
  assert.match(autoMerge, /permissions:\s*\n\s+contents: write\s*\n\s+pull-requests: write/);
  assert.ok(!autoMerge.includes('actions/checkout'), '自动合并 workflow 不应 checkout PR 代码');
});

test('自动更新落后的 Dependabot PR 分支、批准待审批运行并补启用 auto-merge', () => {
  const update = workflows['dependabot-update-branches.yml'];
  assert.match(update, /^on:\s*\n\s+push:\s*\n\s+branches: \[main\]\n\s+schedule:/m);
  assert.match(update, /workflow_dispatch:/);
  assert.match(update, /repos\/\$\{GH_REPO\}\/pulls\?state=open&per_page=100/);
  assert.match(update, /\[ "\$author" = "dependabot\[bot\]" \]/);
  assert.match(update, /\[ "\$head_repo" = "\$GH_REPO" \]/);
  assert.match(
    update,
    /gh api "repos\/\$\{GH_REPO\}\/compare\/\$\{BASE_SHA\}\.\.\.\$\{head_sha\}" --jq '\.behind_by'/,
  );
  assert.match(
    update,
    /gh api -X PUT "repos\/\$\{GH_REPO\}\/pulls\/\$\{pr\}\/update-branch" -f update_method=merge/,
  );
  assert.match(update, /APPROVE_TOKEN: \$\{\{ secrets\.DEPENDABOT_APPROVE_TOKEN \}\}/);
  assert.match(update, /status=action_required/);
  assert.match(update, /actions\/runs\/\$\{run_id\}\/approve/);
  assert.match(update, /approve_pending_runs "\$new_sha" "\$pr" 10/);
  assert.match(update, /for workflow in ci\.yml e2e\.yml docker-build\.yml codeql\.yml; do/);
  assert.match(update, /gh workflow run "\$workflow" --repo "\$GH_REPO" --ref "\$head_ref"/);
  assert.match(update, /gh pr merge "\$pr" --repo "\$GH_REPO" --auto --squash/);
  assert.doesNotMatch(update, /major_of|is_patch_or_minor|from_major/);
  assert.match(update, /if \[ "\$has_auto" != "true" \]; then/);
  assert.match(
    update,
    /permissions:\s*\n\s+contents: write\s*\n\s+pull-requests: write\s*\n\s+actions: write/,
  );
  assert.ok(!update.includes('actions/checkout'), '更新分支 workflow 不应 checkout PR 代码');
});

test('CI/E2E/Docker 工作流支持 merge_group 事件（供将来 merge queue 复用）', () => {
  for (const name of ['ci.yml', 'e2e.yml', 'docker-build.yml']) {
    const text = workflows[name];
    assert.match(text, /^ {2}merge_group:$/m, `${name} 缺少 merge_group 触发`);
    assert.match(text, /^ {2}pull_request:$/m, `${name} 应保留 pull_request 触发`);
  }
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
