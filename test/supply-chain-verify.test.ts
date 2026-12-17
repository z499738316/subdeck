/**
 * W4-3 镜像验证脚本（只读、可注入 runner）：覆盖成功、签名缺失、身份不匹配、
 * attestation/SBOM 与 provenance 绑定/不匹配、工具缺失、超时与网络错误的非 0 分类。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  OIDC_ISSUER,
  IDENTITY_PATTERN,
  extractSubjectDigests,
  formatResult,
  main,
  parseArgs,
  parseImageTarget,
  verifyReleaseImage,
} from '../scripts/verify-release-image.ts';
import type { CommandResult, CommandRunner } from '../scripts/verify-release-image.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;
const IMAGE = 'z499738316/subdeck';
const TARGET = { image: IMAGE, digest: DIGEST };
const ROOT = path.resolve(import.meta.dirname, '..');

function sbomOutput(hex: string): string {
  const statement = {
    subject: [{ name: IMAGE, digest: { sha256: hex } }],
    predicateType: 'cyclonedx',
  };
  const payload = Buffer.from(JSON.stringify(statement), 'utf8').toString('base64');
  return `${JSON.stringify({ payloadType: 'application/vnd.in-toto+json', payload })}\n`;
}

function provenanceOutput(hex: string): string {
  return JSON.stringify({
    _type: 'in-toto-statement',
    subject: [{ name: IMAGE, digest: { sha256: hex } }],
  });
}

interface StubHandlers {
  signature?: CommandResult;
  sbom?: CommandResult;
  provenance?: CommandResult;
}

function stubRunner(handlers: StubHandlers = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const defaults: Record<string, CommandResult> = {
    verify: { status: 0, stdout: 'verified' },
    'verify-attestation': { status: 0, stdout: sbomOutput(DIGEST.slice(7)) },
    docker: { status: 0, stdout: provenanceOutput(DIGEST.slice(7)) },
  };
  const runner: CommandRunner = (command, args) => {
    calls.push({ command, args });
    if (command === 'cosign' && args[0] === 'verify') {
      return handlers.signature ?? defaults.verify;
    }
    if (command === 'cosign' && args[0] === 'verify-attestation') {
      return handlers.sbom ?? defaults['verify-attestation'];
    }
    if (command === 'docker') return handlers.provenance ?? defaults.docker;
    return { status: 1, stderr: 'unexpected command' };
  };
  return { runner, calls };
}

function checkByName(result: ReturnType<typeof verifyReleaseImage>, name: string) {
  return result.checks.find((item) => item.name === name);
}

test('输入校验：只接受 image@sha256:<64hex> 或 --image/--digest，拒绝注入参数', () => {
  assert.deepEqual(parseImageTarget(`${IMAGE}@${DIGEST}`), TARGET);
  assert.deepEqual(parseArgs(['--image', IMAGE, '--digest', DIGEST]), TARGET);
  for (const bad of [
    `${IMAGE}:latest`,
    `${IMAGE}@sha256:${'A'.repeat(64)}`,
    `${IMAGE}@sha256:${'a'.repeat(63)}`,
    `-${IMAGE}@${DIGEST}`,
    `${IMAGE}@${DIGEST}@x`,
    `../evil@${DIGEST}`,
  ]) {
    assert.throws(() => parseImageTarget(bad), /./, bad);
  }
  assert.throws(() => parseArgs(['--image', IMAGE]));
  assert.throws(() => parseArgs(['--image', `-${IMAGE}`, '--digest', DIGEST]));
  assert.throws(() => parseArgs(['--digest', OTHER]));
  assert.throws(() => parseArgs(['--unknown', 'x']));
  assert.throws(() => parseArgs([]));
});

test('成功路径：三项只读校验通过且命令/参数保持只读与固定身份', () => {
  const { runner, calls } = stubRunner();
  const result = verifyReleaseImage(TARGET, runner, 1000);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.checks.length, 3);
  assert.ok(result.checks.every((item) => item.ok));
  assert.equal(calls.length, 3);
  const ref = `${IMAGE}@${DIGEST}`;
  assert.deepEqual(calls[0], {
    command: 'cosign',
    args: [
      'verify',
      '--certificate-identity-regexp',
      IDENTITY_PATTERN,
      '--certificate-oidc-issuer',
      OIDC_ISSUER,
      ref,
    ],
  });
  assert.equal(calls[1].command, 'cosign');
  assert.equal(calls[1].args[0], 'verify-attestation');
  assert.ok(calls[1].args.includes('cyclonedx'));
  assert.ok(calls[1].args.includes(IDENTITY_PATTERN));
  assert.ok(calls[1].args.includes(OIDC_ISSUER));
  assert.equal(calls[1].args.at(-1), ref);
  assert.deepEqual(calls[2], {
    command: 'docker',
    args: ['buildx', 'imagetools', 'inspect', '--format', '{{json .Provenance}}', ref],
  });
  for (const call of calls) {
    for (const arg of call.args) {
      assert.ok(!/^--insecure|^--skip|tlog-upload=false/.test(arg), `禁止跳过校验参数：${arg}`);
      assert.ok(!['sign', 'attest', 'push', 'login', 'delete', 'rm'].includes(arg));
    }
  }
  assert.deepEqual(formatResult(result).slice(-1), ['verify-release-image: PASSED']);
});

test('签名缺失、身份不匹配、网络错误、工具缺失与超时均非 0 且分类明确', () => {
  const cases: Array<[string, CommandResult, string]> = [
    ['signature_missing', { status: 1, stderr: 'no signatures found' }, '签名缺失'],
    ['identity_mismatch', { status: 1, stderr: 'none of the expected identities matched' }, '身份'],
    ['network', { status: 1, stderr: 'dial tcp: connection refused' }, '网络不可用'],
    ['tool_missing', { status: null, errorCode: 'ENOENT' }, '工具不可用'],
    ['timeout', { status: null, timedOut: true, errorCode: 'ETIMEDOUT' }, '超时'],
  ];
  for (const [kind, signature, keyword] of cases) {
    const { runner } = stubRunner({ signature });
    const result = verifyReleaseImage(TARGET, runner, 1000);
    assert.equal(result.ok, false, kind);
    const check = checkByName(result, 'signature');
    assert.ok(check && !check.ok);
    assert.equal(check.failure, kind);
    assert.ok(check.message.includes(keyword), `${kind}: ${check.message}`);
    assert.ok(formatResult(result).at(-1)?.includes('FAILED'));
  }
});

test('SBOM attestation：缺失/主体 digest 不一致/非法输出均失败', () => {
  const missing = verifyReleaseImage(
    TARGET,
    stubRunner({ sbom: { status: 1, stderr: 'no matching attestations found' } }).runner,
    1000,
  );
  const missingCheck = checkByName(missing, 'sbom');
  assert.ok(missingCheck && !missingCheck.ok && missingCheck.failure === 'attestation_missing');
  const mismatch = verifyReleaseImage(
    TARGET,
    stubRunner({ sbom: { status: 0, stdout: sbomOutput(OTHER.slice(7)) } }).runner,
    1000,
  );
  const mismatchCheck = checkByName(mismatch, 'sbom');
  assert.ok(mismatchCheck && !mismatchCheck.ok && mismatchCheck.failure === 'digest_mismatch');
  const empty = verifyReleaseImage(
    TARGET,
    stubRunner({ sbom: { status: 0, stdout: 'not-json' } }).runner,
    1000,
  );
  assert.equal(empty.ok, false);
  assert.equal(checkByName(empty, 'sbom')?.failure, 'digest_mismatch');
});

test('provenance：主体 digest 不一致、空输出、网络/工具错误均失败', () => {
  const mismatch = verifyReleaseImage(
    TARGET,
    stubRunner({ provenance: { status: 0, stdout: provenanceOutput(OTHER.slice(7)) } }).runner,
    1000,
  );
  assert.equal(mismatch.ok, false);
  assert.equal(checkByName(mismatch, 'provenance')?.failure, 'digest_mismatch');
  const empty = verifyReleaseImage(
    TARGET,
    stubRunner({ provenance: { status: 0, stdout: '' } }).runner,
    1000,
  );
  assert.equal(checkByName(empty, 'provenance')?.failure, 'digest_mismatch');
  const network = verifyReleaseImage(
    TARGET,
    stubRunner({ provenance: { status: 1, stderr: 'dial tcp: i/o timeout' } }).runner,
    1000,
  );
  assert.equal(checkByName(network, 'provenance')?.failure, 'network');
  const tool = verifyReleaseImage(
    TARGET,
    stubRunner({ provenance: { status: 127, errorCode: 'ENOENT' } }).runner,
    1000,
  );
  assert.equal(checkByName(tool, 'provenance')?.failure, 'tool_missing');
});

test('extractSubjectDigests 支持 DSSE、原始 statement、数组与主体字段', () => {
  const hex = DIGEST.slice(7);
  assert.deepEqual(extractSubjectDigests(sbomOutput(hex)), [hex]);
  assert.deepEqual(extractSubjectDigests(provenanceOutput(hex)), [hex]);
  const statement = JSON.stringify({ subject: [{ digest: { sha256: OTHER.slice(7) } }] });
  assert.deepEqual(extractSubjectDigests(`[${statement}]`), [OTHER.slice(7)]);
  const envelope = JSON.stringify({
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from(statement, 'utf8').toString('base64'),
  });
  assert.deepEqual(extractSubjectDigests(envelope), [OTHER.slice(7)]);
  assert.deepEqual(extractSubjectDigests('plain text'), []);
  assert.deepEqual(extractSubjectDigests(''), []);
});

test('CLI 非法输入返回 2；脚本静态只读、无 shell 拼接与跳过校验参数', () => {
  assert.equal(main(['not-a-ref']), 2);
  const source = fs.readFileSync(path.join(ROOT, 'scripts/verify-release-image.ts'), 'utf8');
  assert.match(source, /spawnSync\(command, args,/);
  assert.ok(!source.includes('shell: true'));
  assert.ok(!source.includes('--insecure-ignore-tlog'));
  assert.ok(!source.includes('exec('));
  assert.ok(!/['"]sign['"]/.test(source), '验证脚本不得调用签名命令');
  assert.ok(!/['"]push['"]/.test(source), '验证脚本不得调用推送命令');
  assert.ok(!source.includes('process.env.COSIGN'));
});
