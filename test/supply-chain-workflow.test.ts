/**
 * W4-3 供应链静态契约：Sigstore keyless、job 级最小权限、无长期私钥、digest 绑定、
 * fail-closed、licenses:check 联动与签名/验证文档。只读静态检查，不触发 workflow。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const workflow = read('.github/workflows/docker-publish.yml');

function jobSection(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `缺少 job：${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z-]*:\n/);
  return next >= 0 ? rest.slice(0, next + 1) : rest;
}

test('顶层只读、触发语义不变、无 PR/自托管、job 级最小 OIDC 权限', () => {
  assert.match(workflow, /^on:\s*\n\s+push:\s*\n\s+tags: \['v\*'\]\s*\n\s+workflow_dispatch:/m);
  assert.match(workflow, /^permissions:\s*\n\s+contents: read\s*$/m);
  assert.doesNotMatch(workflow, /pull_request|pull_request_target|runs-on: self-hosted/);
  assert.doesNotMatch(workflow, /contents: write|packages: write|security-events: write|write-all/);
  const publish = jobSection('publish');
  const sign = jobSection('sign');
  const license = jobSection('license-check');
  for (const section of [publish, license]) {
    assert.ok(!section.includes('id-token: write'), 'OIDC 权限不得出现在发布/许可证 job');
  }
  assert.match(sign, /^ {4}permissions:\s*\n {6}contents: read\s*\n {6}id-token: write\s*$/m);
  const idTokenCount = (workflow.match(/id-token: write/g) || []).length;
  assert.equal(idTokenCount, 1, 'id-token: write 只能出现一次且位于 sign job');
  const attestationWrite = workflow.match(/attestations: write/g) || [];
  assert.ok(attestationWrite.length === 0 || sign.includes('attestations: write'));
});

test('licenses:check 与 SBOM 在前、发布依赖、签名依赖发布', () => {
  const license = jobSection('license-check');
  const publish = jobSection('publish');
  const sign = jobSection('sign');
  for (const needle of [
    'npm ci --ignore-scripts',
    'npm run licenses:check',
    'npm sbom --omit=dev --sbom-format=cyclonedx',
    'name: release-sbom-cyclonedx',
    'persist-credentials: false',
    "node-version-file: '.node-version'",
  ]) {
    assert.ok(license.includes(needle), `license-check 缺少：${needle}`);
  }
  assert.match(publish, /^ {4}needs: license-check$/m);
  assert.match(sign, /^ {4}needs: publish$/m);
  assert.match(publish, /id: build\n\s+uses: docker\/build-push-action@[0-9a-f]{40}/);
});

test('构建推送输出 digest 且校验格式；签名任务只按 digest 操作', () => {
  const publish = jobSection('publish');
  const sign = jobSection('sign');
  assert.match(publish, /^ {4}outputs:\s*\n {6}digest: \$\{\{ steps\.build\.outputs\.digest \}\}/m);
  assert.match(publish, /^ {6}version: \$\{\{ steps\.version\.outputs\.version \}\}$/m);
  assert.match(publish, /grep -Eq '\^sha256:\[0-9a-f\]\{64\}\$'/);
  assert.match(sign, /needs\.publish\.outputs\.digest/);
  assert.match(sign, /grep -Eq '\^sha256:\[0-9a-f\]\{64\}\$'/);
  assert.match(sign, /IMAGE="z499738316\/subdeck@\$\{IMAGE_DIGEST\}"/);
  assert.ok(!sign.includes('subdeck:latest'), '签名任务不得签可变 tag');
  assert.match(sign, /test -s sbom\.cdx\.json/);
  assert.match(publish, /provenance: true/);
  assert.match(publish, /sbom: true/);
  assert.match(publish, /platforms: linux\/amd64,linux\/arm64/);
});

test('Sigstore keyless：固定身份/issuer、sign+attest+verify、失败阻断无静默跳过', () => {
  const sign = jobSection('sign');
  assert.match(workflow, /sigstore\/cosign-installer@[0-9a-f]{40}/);
  assert.match(sign, /cosign-release: 'v\d+\.\d+\.\d+'/);
  for (const needle of [
    'cosign sign --yes "$IMAGE"',
    'cosign attest --yes --type cyclonedx --predicate sbom.cdx.json "$IMAGE"',
    'cosign verify --certificate-identity-regexp "$IDENTITY" --certificate-oidc-issuer "$ISSUER" "$IMAGE"',
    'cosign verify-attestation --type cyclonedx --certificate-identity-regexp "$IDENTITY" --certificate-oidc-issuer "$ISSUER" "$IMAGE"',
    'https://token.actions.githubusercontent.com',
    'docker-publish[.]yml@refs/',
  ]) {
    assert.ok(sign.includes(needle), `sign job 缺少：${needle}`);
  }
  assert.ok(!workflow.includes('--insecure-ignore-tlog'), '不得跳过透明日志校验');
  assert.ok(!workflow.includes('continue-on-error'), '不得静默跳过签名/证明失败');
  const signForbidden = ['|| true', 'COSIGN_PRIVATE_KEY', 'COSIGN_PASSWORD', 'AGENT_SIGNING_KEY'];
  for (const needle of signForbidden)
    assert.ok(!sign.includes(needle), `sign job 不得包含：${needle}`);
  const lines = sign.split('\n');
  const signingIndex = lines.findIndex((line) => line.includes('Sign image and SBOM attestation'));
  assert.ok(signingIndex >= 0);
  const signingBlock = lines.slice(signingIndex, signingIndex + 20).join('\n');
  assert.ok(!/\n\s+if:/.test(signingBlock), '签名/验证步骤不得条件跳过');
});

test('无新增长期私钥/secret、AGENT_SIGNING_KEY 仅用于采集器构建', () => {
  const secretRefs = [
    ...new Set([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1])),
  ];
  assert.deepEqual(secretRefs.sort(), [
    'AGENT_SIGNING_KEY',
    'DOCKERHUB_TOKEN',
    'DOCKERHUB_USERNAME',
  ]);
  assert.ok(!workflow.includes('COSIGN_PRIVATE_KEY'));
  assert.ok(!workflow.includes('COSIGN_PASSWORD'));
  const publish = jobSection('publish');
  const sign = jobSection('sign');
  assert.ok(publish.includes('secrets.AGENT_SIGNING_KEY'));
  assert.ok(publish.includes('secret-files: |\n            agent_signing_key='));
  assert.ok(publish.includes('Remove signing key'));
  assert.ok(!sign.includes('AGENT_SIGNING_KEY'));
  const checkoutBlocks = workflow.split('uses: actions/checkout@').slice(1);
  assert.ok(checkoutBlocks.length >= 2);
  for (const block of checkoutBlocks) {
    assert.match(block.slice(0, 120), /persist-credentials: false/);
  }
  for (const name of [
    'ci.yml',
    'e2e.yml',
    'codeql.yml',
    'dependency-review.yml',
    'docker-build.yml',
    'nightly.yml',
  ]) {
    const text = read(`.github/workflows/${name}`);
    assert.doesNotMatch(text, /secrets\.|id-token: write/, `${name} 不得新增 secrets/OIDC`);
  }
});

test('第三方 action 固定 40 位 SHA，新增下载 action 固定 SHA', () => {
  const refs = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (/^(actions|github)\//.test(ref)) continue;
    assert.match(ref, /@[0-9a-f]{40}$/, `第三方 action 未固定 SHA：${ref}`);
  }
  assert.match(workflow, /sigstore\/cosign-installer@fb28c2b6339dcd94da6e4cbcbc5e888961f6f8c3/);
  assert.match(workflow, /actions\/download-artifact@[0-9a-f]{40}/);
});

test('actions/* 无浮动 ref（主版本标签或 40 位 SHA），cosign 版本显式固定', () => {
  const refs = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  const actionRefs = refs.filter((ref) => ref.startsWith('actions/'));
  assert.ok(actionRefs.length >= 4);
  for (const ref of actionRefs) {
    assert.match(ref, /^actions\/[a-z-]+@(?:v\d+|[0-9a-f]{40})$/, `非法 actions ref：${ref}`);
    assert.ok(!/@(?:main|master|HEAD)$/.test(ref));
  }
  assert.match(workflow, /actions\/download-artifact@[0-9a-f]{40}/);
  const sign = jobSection('sign');
  assert.match(
    sign,
    /uses: sigstore\/cosign-installer@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+cosign-release: 'v\d+\.\d+\.\d+'/,
  );
});

test('workflow_dispatch 仅允许 refs/heads/main，push 仅 SemVer v* tag，校验在构建/推送前', () => {
  const publish = jobSection('publish');
  assert.match(publish, /EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  assert.match(publish, /TRIGGER_REF: \$\{\{ github\.ref \}\}/);
  assert.match(publish, /if \[ "\$TRIGGER_REF" != "refs\/heads\/main" \]/);
  assert.match(publish, /refs\/tags\/v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+/);
  assert.match(publish, /workflow_dispatch is only allowed from refs\/heads\/main/);
  const refIndex = publish.indexOf('Validate trigger ref');
  const checkoutIndex = publish.indexOf('uses: actions/checkout@');
  const buildIndex = publish.indexOf('Build and push multi-arch image');
  const loginIndex = publish.indexOf('docker/login-action');
  assert.ok(refIndex >= 0 && refIndex < checkoutIndex, 'ref 校验应在 checkout 之前');
  assert.ok(refIndex < loginIndex && refIndex < buildIndex, 'ref 校验应在登录/构建/推送之前');
  assert.ok(!/TRIGGER_REF:.*\$\{\{ github\.event\.inputs/.test(publish));
});

test('中英文文档写清 digest 绑定、验证命令、工具与失败/回滚策略', () => {
  const zh = read('docs/release-policy.md');
  const en = read('docs/en/deployment.md');
  for (const [name, text] of [
    ['release-policy', zh],
    ['en/deployment', en],
  ]) {
    for (const needle of [
      '@sha256:<digest>',
      'cosign verify',
      'cosign verify-attestation',
      '--certificate-identity-regexp',
      '--certificate-oidc-issuer',
      'token.actions.githubusercontent.com',
      'buildx imagetools inspect',
      'SBOM',
      'provenance',
      'licenses:check',
    ]) {
      assert.ok(text.includes(needle), `${name} 缺少：${needle}`);
    }
  }
  for (const needle of ['只读', '无长期', 'fail-closed', '失败', '回滚', '幂等'])
    assert.ok(zh.includes(needle), `release-policy 缺少：${needle}`);
  for (const needle of ['read-only', 'no long-lived', 'fail-closed', 'Rollback', 'idempotent'])
    assert.ok(en.toLowerCase().includes(needle.toLowerCase()), `en/deployment 缺少：${needle}`);
  const enDocs = fs
    .readdirSync(path.join(ROOT, 'docs/en'))
    .filter((n) => n.endsWith('.md'))
    .sort();
  assert.deepEqual(enDocs, ['deployment.md', 'security.md']);
});

test('许可证清单与 SBOM 覆盖范围如实描述，不宣称口径一致', () => {
  const zh = read('docs/release-policy.md');
  const en = read('docs/en/deployment.md');
  assert.ok(zh.includes('前端打包闭包'));
  assert.ok(zh.includes('不包含前端打包闭包'));
  assert.ok(zh.includes('npm sbom --omit=dev --sbom-format=cyclonedx'));
  assert.ok(zh.includes('组件范围不同'));
  assert.ok(!zh.includes('口径一致'));
  assert.ok(en.includes('frontend bundling closure'));
  assert.ok(en.includes('does not include the frontend bundling closure'));
  assert.ok(en.includes('npm sbom --omit=dev --sbom-format=cyclonedx'));
  assert.ok(en.includes('scopes differ'));
  assert.ok(!en.includes('matches the SBOM scope'));
  const license = jobSection('license-check');
  assert.ok(license.includes('npm run licenses:check'));
  assert.ok(license.includes('npm sbom --omit=dev --sbom-format=cyclonedx'));
});

test('文档记录先推送后签名残余风险与 workflow_dispatch ref 限制', () => {
  const zh = read('docs/release-policy.md');
  const en = read('docs/en/deployment.md');
  for (const needle of [
    '残余风险',
    '先推送',
    'sign',
    '回滚',
    'refs/heads/main',
    'cosign-release',
  ]) {
    assert.ok(zh.includes(needle), `release-policy 缺少：${needle}`);
  }
  for (const needle of [
    'Residual risk',
    'push-before-sign',
    'not withdrawn automatically',
    'refs/heads/main',
    'cosign-release',
  ]) {
    assert.ok(en.includes(needle), `en/deployment 缺少：${needle}`);
  }
});
