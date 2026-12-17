/**
 * W4-3 镜像验证脚本（只读、可注入 runner）：按真实 buildx OCI index / attestation-manifest /
 * in-toto 绑定链覆盖成功与失败分类，保持 fail-closed 与只读命令白名单。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  OIDC_ISSUER,
  IDENTITY_PATTERN,
  formatResult,
  main,
  parseArgs,
  parseImageTarget,
  verifyReleaseImage,
} from '../scripts/verify-release-image.ts';
import type { CommandResult, CommandRunner } from '../scripts/verify-release-image.ts';
import { parseAttestationSubjects } from '../scripts/lib/verify-image-provenance.ts';

const IMAGE = 'z499738316/subdeck';
const OTHER_DIGEST = `sha256:${'b'.repeat(64)}`;
const ROOT = path.resolve(import.meta.dirname, '..');

const LAYER_A = `sha256:${'1'.repeat(64)}`;
const LAYER_B = `sha256:${'2'.repeat(64)}`;
const LAYER_C = `sha256:${'3'.repeat(64)}`;
const SBOM_BLOB = `sha256:${'4'.repeat(64)}`;
const PROV_BLOB = `sha256:${'5'.repeat(64)}`;
const CONFIG_DIGEST = `sha256:${'6'.repeat(64)}`;

function sha256(raw: string): string {
  return `sha256:${createHash('sha256').update(Buffer.from(raw, 'utf8')).digest('hex')}`;
}

function rawJson(value: unknown): string {
  return JSON.stringify(value);
}

function docUrl(host: string, pathname: string): string {
  return `https://${host}${pathname}`;
}

function sbomOutput(hex: string): string {
  const statement = {
    _type: docUrl('in-toto.io', '/Statement/v0.1'),
    predicateType: docUrl('cyclonedx.org', '/bom'),
    subject: [{ name: IMAGE, digest: { sha256: hex } }],
  };
  const payload = Buffer.from(JSON.stringify(statement), 'utf8').toString('base64');
  return `${JSON.stringify({
    payloadType: 'application/vnd.in-toto+json',
    payload,
    signatures: [],
  })}\n`;
}

interface TestPlatform {
  key: string;
  os: string;
  arch: string;
  variant?: string;
  layers: string[];
  platformManifest: Record<string, unknown>;
  platformRaw: string;
  platformDigest: string;
  attestationManifest: Record<string, unknown>;
  attestationRaw: string;
  attestationDigest: string;
}

interface TestModel {
  platforms: TestPlatform[];
  rawByDigest: Record<string, string>;
  indexObj: {
    schemaVersion: number;
    mediaType: string;
    manifests: Array<Record<string, unknown>>;
  };
  provenanceObj: Record<string, unknown>;
}

interface Fixture {
  model: TestModel;
  indexRaw: string;
  indexDigest: string;
  rawByDigest: Record<string, string>;
  provenanceRaw: string;
  sbomOutput: string;
}

function platformObj(key: string, os: string, arch: string, layers: string[], variant?: string) {
  const platform: Record<string, unknown> = { os, architecture: arch };
  if (variant) platform.variant = variant;
  const manifest = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: {
      mediaType: 'application/vnd.oci.image.config.v1+json',
      digest: CONFIG_DIGEST,
      size: 1,
    },
    layers: layers.map((digest) => ({
      mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
      digest,
      size: 1,
    })),
  };
  const raw = rawJson(manifest);
  return { key, os, arch, variant, layers, manifest, raw, digest: sha256(raw), platform };
}

function buildAttestation(def: ReturnType<typeof platformObj>) {
  const attestation = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    artifactType: 'application/vnd.docker.attestation.manifest.v1+json',
    config: {
      mediaType: 'application/vnd.oci.empty.v1+json',
      digest: `sha256:${'0'.repeat(64)}`,
      size: 2,
    },
    layers: [
      {
        mediaType: 'application/vnd.in-toto+json',
        digest: SBOM_BLOB,
        size: 1,
        annotations: { 'in-toto.io/predicate-type': docUrl('spdx.dev', '/Document') },
      },
      {
        mediaType: 'application/vnd.in-toto+json',
        digest: PROV_BLOB,
        size: 1,
        annotations: { 'in-toto.io/predicate-type': docUrl('slsa.dev', '/provenance/v1') },
      },
    ],
    subject: {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: def.digest,
      size: def.raw.length,
    },
  };
  const raw = rawJson(attestation);
  return { attestation, raw, digest: sha256(raw) };
}

function buildProvenanceEntry(layers: string[]) {
  return {
    SLSA: {
      buildDefinition: {
        buildType:
          'https://github.com/moby/buildkit/blob/master/docs/attestations/slsa-definitions.md',
      },
      runDetails: {
        builder: { id: 'https://github.com/z499738316/subdeck/actions/runs/1/attempts/1' },
        metadata: {
          buildkit_metadata: {
            layers: {
              'step0:0': [
                layers.map((digest) => ({
                  digest,
                  mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
                  size: 1,
                })),
              ],
            },
          },
        },
      },
    },
  };
}

function addPlatformToModel(
  def: ReturnType<typeof platformObj>,
  model: {
    platforms: TestPlatform[];
    indexManifests: Array<Record<string, unknown>>;
    rawByDigest: Record<string, string>;
    provenanceObj: Record<string, unknown>;
  },
): void {
  const att = buildAttestation(def);
  model.rawByDigest[def.digest] = def.raw;
  model.rawByDigest[att.digest] = att.raw;
  model.indexManifests.push(
    {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: def.digest,
      size: def.raw.length,
      platform: def.platform,
    },
    {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: att.digest,
      size: att.raw.length,
      annotations: {
        'vnd.docker.reference.digest': def.digest,
        'vnd.docker.reference.type': 'attestation-manifest',
      },
      platform: { architecture: 'unknown', os: 'unknown' },
    },
  );
  model.platforms.push({
    key: def.key,
    os: def.os,
    arch: def.arch,
    variant: def.variant,
    layers: def.layers,
    platformManifest: def.manifest,
    platformRaw: def.raw,
    platformDigest: def.digest,
    attestationManifest: att.attestation,
    attestationRaw: att.raw,
    attestationDigest: att.digest,
  });
  model.provenanceObj[def.key] = buildProvenanceEntry(def.layers);
}

function buildModel(): TestModel {
  const defs = [
    platformObj('linux/amd64', 'linux', 'amd64', [LAYER_A, LAYER_B]),
    platformObj('linux/arm64', 'linux', 'arm64', [LAYER_C]),
  ];
  const working = {
    platforms: [] as TestPlatform[],
    indexManifests: [] as Array<Record<string, unknown>>,
    rawByDigest: {} as Record<string, string>,
    provenanceObj: {} as Record<string, unknown>,
  };
  for (const def of defs) addPlatformToModel(def, working);
  return {
    platforms: working.platforms,
    rawByDigest: working.rawByDigest,
    provenanceObj: working.provenanceObj,
    indexObj: {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: working.indexManifests,
    },
  };
}

function finalizeModel(model: TestModel): Fixture {
  const indexRaw = rawJson(model.indexObj);
  const indexDigest = sha256(indexRaw);
  return {
    model,
    indexRaw,
    indexDigest,
    rawByDigest: model.rawByDigest,
    provenanceRaw: rawJson(model.provenanceObj),
    sbomOutput: sbomOutput(indexDigest.slice('sha256:'.length)),
  };
}

function baseFixture(): Fixture {
  return finalizeModel(buildModel());
}

function attestationIndexEntry(model: TestModel, platform: TestPlatform) {
  const entry = model.indexObj.manifests.find(
    (item) =>
      (item.annotations as Record<string, unknown> | undefined)?.['vnd.docker.reference.digest'] ===
      platform.platformDigest,
  );
  assert.ok(entry, '缺少 attestation index 项');
  return entry;
}

function rebuildAttestation(model: TestModel, platform: TestPlatform): void {
  const old = platform.attestationDigest;
  delete model.rawByDigest[old];
  platform.attestationRaw = rawJson(platform.attestationManifest);
  platform.attestationDigest = sha256(platform.attestationRaw);
  model.rawByDigest[platform.attestationDigest] = platform.attestationRaw;
  const entry = model.indexObj.manifests.find(
    (item) =>
      (item.annotations as Record<string, unknown> | undefined)?.['vnd.docker.reference.digest'] ===
      platform.platformDigest,
  );
  if (entry) {
    entry.digest = platform.attestationDigest;
    entry.size = platform.attestationRaw.length;
  }
}

function rebuildPlatform(model: TestModel, platform: TestPlatform): void {
  const old = platform.platformDigest;
  delete model.rawByDigest[old];
  platform.platformRaw = rawJson(platform.platformManifest);
  platform.platformDigest = sha256(platform.platformRaw);
  model.rawByDigest[platform.platformDigest] = platform.platformRaw;
  const platformEntry = model.indexObj.manifests.find(
    (item) => item.digest === old && item.annotations === undefined,
  );
  if (platformEntry) {
    platformEntry.digest = platform.platformDigest;
    platformEntry.size = platform.platformRaw.length;
  }
  const attEntry = model.indexObj.manifests.find(
    (item) =>
      (item.annotations as Record<string, unknown> | undefined)?.['vnd.docker.reference.digest'] ===
      old,
  );
  if (attEntry) {
    (attEntry.annotations as Record<string, unknown>)['vnd.docker.reference.digest'] =
      platform.platformDigest;
  }
  platform.attestationManifest.subject = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: platform.platformDigest,
    size: platform.platformRaw.length,
  };
  rebuildAttestation(model, platform);
}

function fixtureContext(fixture: Fixture) {
  const ref = `${IMAGE}@${fixture.indexDigest}`;
  return {
    ref,
    target: { image: IMAGE, digest: fixture.indexDigest },
    platformCalls: fixture.model.platforms.map((item) => ({
      platform: item,
      target: `${IMAGE}@${item.platformDigest}`,
      attestationTarget: `${IMAGE}@${item.attestationDigest}`,
    })),
  };
}

interface RunnerOverrides {
  signature?: CommandResult;
  sbom?: CommandResult;
  indexRaw?: string;
  indexResult?: CommandResult;
  provenanceRaw?: string;
  provenanceResult?: CommandResult;
  rawOverride?: Record<string, CommandResult>;
}

function fixtureRunner(fixture: Fixture, overrides: RunnerOverrides = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const { ref } = fixtureContext(fixture);
  const runner: CommandRunner = (command, args) => {
    calls.push({ command, args });
    if (command === 'cosign' && args[0] === 'verify') {
      return overrides.signature ?? { status: 0, stdout: 'verified' };
    }
    if (command === 'cosign' && args[0] === 'verify-attestation') {
      return overrides.sbom ?? { status: 0, stdout: fixture.sbomOutput };
    }
    if (command !== 'docker') return { status: 1, stderr: 'unexpected command' };
    if (args[3] === '--raw' && args[2] === 'inspect') {
      const rest = args[4] ?? '';
      const at = rest.indexOf('@');
      const digest = at >= 0 ? rest.slice(at + 1) : '';
      if (digest === fixture.indexDigest) {
        return (
          overrides.indexResult ?? { status: 0, stdout: overrides.indexRaw ?? fixture.indexRaw }
        );
      }
      if (overrides.rawOverride && digest in overrides.rawOverride) {
        return overrides.rawOverride[digest];
      }
      if (digest in fixture.rawByDigest) return { status: 0, stdout: fixture.rawByDigest[digest] };
      return { status: 1, stderr: 'manifest unknown' };
    }
    if (
      args[3] === '--format' &&
      args[4] === '{{json .Provenance}}' &&
      args[2] === 'inspect' &&
      args[5] === ref
    ) {
      return (
        overrides.provenanceResult ?? {
          status: 0,
          stdout: overrides.provenanceRaw ?? fixture.provenanceRaw,
        }
      );
    }
    return { status: 1, stderr: `unexpected docker args: ${args.join(' ')}` };
  };
  return { runner, calls };
}

function checkByName(result: ReturnType<typeof verifyReleaseImage>, name: string) {
  return result.checks.find((item) => item.name === name);
}

function expectProvenanceFailure(
  fixture: Fixture,
  overrides: RunnerOverrides,
  failure: string,
  keyword: string,
) {
  const result = verifyReleaseImage(
    fixtureContext(fixture).target,
    fixtureRunner(fixture, overrides).runner,
    1000,
  );
  assert.equal(result.ok, false);
  const check = checkByName(result, 'provenance');
  assert.ok(check && !check.ok, 'provenance 应失败');
  assert.equal(check.failure, failure, JSON.stringify(check));
  assert.ok(check.message.includes(keyword), `${failure}: ${check.message}`);
  assert.ok(formatResult(result).at(-1)?.includes('FAILED'));
}

test('输入校验：只接受 image@sha256:<64hex> 或 --image/--digest，拒绝注入参数', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  assert.deepEqual(parseImageTarget(`${IMAGE}@${digest}`), { image: IMAGE, digest });
  assert.deepEqual(parseArgs(['--image', IMAGE, '--digest', digest]), { image: IMAGE, digest });
  for (const bad of [
    `${IMAGE}:latest`,
    `${IMAGE}@sha256:${'A'.repeat(64)}`,
    `${IMAGE}@sha256:${'a'.repeat(63)}`,
    `-${IMAGE}@${digest}`,
    `${IMAGE}@${digest}@x`,
    `../evil@${digest}`,
  ]) {
    assert.throws(() => parseImageTarget(bad), /./, bad);
  }
  assert.throws(() => parseArgs(['--image', IMAGE]));
  assert.throws(() => parseArgs(['--image', `-${IMAGE}`, '--digest', digest]));
  assert.throws(() => parseArgs(['--digest', OTHER_DIGEST]));
  assert.throws(() => parseArgs(['--unknown', 'x']));
  assert.throws(() => parseArgs([]));
});

test('真实 buildx 格式正向：index/attestation/平台 manifest/证明层完整绑定且命令只读', () => {
  const fixture = baseFixture();
  const { runner, calls } = fixtureRunner(fixture);
  const { target, ref, platformCalls } = fixtureContext(fixture);
  const result = verifyReleaseImage(target, runner, 1000);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.checks.length, 3);
  assert.ok(result.checks.every((item) => item.ok));
  assert.deepEqual(formatResult(result).slice(-1), ['verify-release-image: PASSED']);
  assert.equal(calls.length, 2 + 1 + platformCalls.length * 2 + 1);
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
  const dockerCalls = calls.filter((call) => call.command === 'docker');
  assert.deepEqual(dockerCalls[0].args, ['buildx', 'imagetools', 'inspect', '--raw', ref]);
  const rawTargets = dockerCalls
    .filter((call) => call.args[3] === '--raw')
    .map((call) => call.args[4]);
  for (const entry of platformCalls) {
    assert.ok(rawTargets.includes(entry.target), `缺少平台 manifest 读取：${entry.target}`);
    assert.ok(rawTargets.includes(entry.attestationTarget), `缺少 attestation 读取`);
    assert.ok(rawTargets.every((item) => /^z499738316\/subdeck@sha256:[0-9a-f]{64}$/.test(item)));
  }
  const last = dockerCalls.at(-1);
  assert.deepEqual(last?.args, [
    'buildx',
    'imagetools',
    'inspect',
    '--format',
    '{{json .Provenance}}',
    ref,
  ]);
  for (const call of calls) {
    if (call.command === 'cosign') {
      assert.ok(['verify', 'verify-attestation'].includes(call.args[0]));
    } else {
      assert.equal(call.args.slice(0, 3).join(' '), 'buildx imagetools inspect');
    }
    for (const arg of call.args) {
      assert.ok(!/^--insecure|^--skip|tlog-upload=false/.test(arg), `禁止跳过校验参数：${arg}`);
      assert.ok(!['sign', 'attest', 'push', 'login', 'delete', 'rm'].includes(arg));
    }
  }
});

test('签名缺失、身份不匹配、网络错误、工具缺失与超时均非 0 且分类明确', () => {
  const fixture = baseFixture();
  const cases: Array<[string, CommandResult, string]> = [
    ['signature_missing', { status: 1, stderr: 'no signatures found' }, '签名缺失'],
    ['identity_mismatch', { status: 1, stderr: 'none of the expected identities matched' }, '身份'],
    ['network', { status: 1, stderr: 'dial tcp: connection refused' }, '网络不可用'],
    ['tool_missing', { status: null, errorCode: 'ENOENT' }, '工具不可用'],
    ['timeout', { status: null, timedOut: true, errorCode: 'ETIMEDOUT' }, '超时'],
  ];
  for (const [kind, signature, keyword] of cases) {
    const result = verifyReleaseImage(
      fixtureContext(fixture).target,
      fixtureRunner(fixture, { signature }).runner,
      1000,
    );
    assert.equal(result.ok, false, kind);
    const check = checkByName(result, 'signature');
    assert.ok(check && !check.ok);
    assert.equal(check.failure, kind);
    assert.ok(check.message.includes(keyword), `${kind}: ${check.message}`);
    assert.ok(formatResult(result).at(-1)?.includes('FAILED'));
  }
});

test('SBOM attestation：仅接受顶层 subject；缺失/主体不一致/嵌套后门/非法输出均失败', () => {
  const fixture = baseFixture();
  const hex = fixture.indexDigest.slice('sha256:'.length);
  const missing = verifyReleaseImage(
    fixtureContext(fixture).target,
    fixtureRunner(fixture, {
      sbom: { status: 1, stderr: 'no matching attestations found' },
    }).runner,
    1000,
  );
  assert.equal(checkByName(missing, 'sbom')?.failure, 'attestation_missing');
  const mismatch = verifyReleaseImage(
    fixtureContext(fixture).target,
    fixtureRunner(fixture, { sbom: { status: 0, stdout: sbomOutput('b'.repeat(64)) } }).runner,
    1000,
  );
  assert.equal(checkByName(mismatch, 'sbom')?.failure, 'digest_mismatch');
  for (const stdout of ['not-json', '', '[]', JSON.stringify({ payloadType: 'x', payload: 'x' })]) {
    const result = verifyReleaseImage(
      fixtureContext(fixture).target,
      fixtureRunner(fixture, { sbom: { status: 0, stdout } }).runner,
      1000,
    );
    assert.equal(result.ok, false);
    assert.equal(checkByName(result, 'sbom')?.failure, 'digest_mismatch', stdout);
  }
  const nestedStatement = {
    _type: docUrl('in-toto.io', '/Statement/v0.1'),
    predicateType: docUrl('cyclonedx.org', '/bom'),
    predicate: { subject: [{ digest: { sha256: hex } }] },
  };
  const nested = JSON.stringify({
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from(JSON.stringify(nestedStatement), 'utf8').toString('base64'),
  });
  const nestedResult = verifyReleaseImage(
    fixtureContext(fixture).target,
    fixtureRunner(fixture, { sbom: { status: 0, stdout: nested } }).runner,
    1000,
  );
  assert.equal(nestedResult.ok, false);
  assert.equal(checkByName(nestedResult, 'sbom')?.failure, 'digest_mismatch');
});

test('index 输出负向：哈希/空输出/非 JSON/结构非法/缺 manifests 均失败', () => {
  const fixture = baseFixture();
  expectProvenanceFailure(
    fixture,
    { indexRaw: fixture.indexRaw.replace(/\s/g, '') + ' ' },
    'digest_mismatch',
    'digest',
  );
  expectProvenanceFailure(fixture, { indexRaw: '' }, 'digest_mismatch', '为空');
  expectProvenanceFailure(fixture, { indexRaw: 'not-json' }, 'digest_mismatch', 'JSON');
  expectProvenanceFailure(fixture, { indexRaw: '[]' }, 'digest_mismatch', '结构非法');
  const emptyModel = buildModel();
  emptyModel.indexObj.manifests = [];
  expectProvenanceFailure(finalizeModel(emptyModel), {}, 'digest_mismatch', 'manifests');
});

test('index attestation 绑定负向：缺失/孤立/重复/非法 annotations 均失败', () => {
  const noAttModel = buildModel();
  noAttModel.indexObj.manifests = noAttModel.indexObj.manifests.filter(
    (item) =>
      !(item.annotations as Record<string, unknown> | undefined)?.['vnd.docker.reference.type'],
  );
  expectProvenanceFailure(
    finalizeModel(noAttModel),
    {},
    'attestation_missing',
    'attestation-manifest',
  );

  const orphanModel = buildModel();
  orphanModel.indexObj.manifests.push({
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: `sha256:${'9'.repeat(64)}`,
    size: 1,
    annotations: {
      'vnd.docker.reference.digest': `sha256:${'8'.repeat(64)}`,
      'vnd.docker.reference.type': 'attestation-manifest',
    },
  });
  expectProvenanceFailure(finalizeModel(orphanModel), {}, 'digest_mismatch', '不在 index');

  const duplicateAttModel = buildModel();
  const first = duplicateAttModel.platforms[0];
  const firstEntry = attestationIndexEntry(duplicateAttModel, first);
  const dupRaw = rawJson({
    ...first.attestationManifest,
    config: { mediaType: 'application/vnd.oci.empty.v1+json', digest: SBOM_BLOB, size: 1 },
  });
  const dupDigest = sha256(dupRaw);
  duplicateAttModel.rawByDigest[dupDigest] = dupRaw;
  duplicateAttModel.indexObj.manifests.push({
    ...firstEntry,
    digest: dupDigest,
    size: dupRaw.length,
  });
  expectProvenanceFailure(
    finalizeModel(duplicateAttModel),
    {},
    'digest_mismatch',
    '多个 attestation-manifest',
  );

  const invalidAnnoModel = buildModel();
  const badEntry = attestationIndexEntry(invalidAnnoModel, invalidAnnoModel.platforms[0]);
  (badEntry.annotations as Record<string, unknown>)['vnd.docker.reference.type'] = 123;
  expectProvenanceFailure(finalizeModel(invalidAnnoModel), {}, 'digest_mismatch', 'annotations');

  const unknownTypeModel = buildModel();
  const unknownEntry = attestationIndexEntry(unknownTypeModel, unknownTypeModel.platforms[0]);
  (unknownEntry.annotations as Record<string, unknown>)['vnd.docker.reference.type'] = 'other';
  expectProvenanceFailure(finalizeModel(unknownTypeModel), {}, 'digest_mismatch', 'reference.type');
});

test('attestation/平台 manifest 负向：哈希、subject、证明层与图层结构', () => {
  const fixture = baseFixture();
  const target = fixtureContext(fixture).target;

  const hashModel = buildModel();
  const hashPlatform = hashModel.platforms[0];
  hashPlatform.attestationRaw += ' ';
  hashModel.rawByDigest[hashPlatform.attestationDigest] = hashPlatform.attestationRaw;
  expectProvenanceFailure(finalizeModel(hashModel), {}, 'digest_mismatch', '内容与期望 digest');

  const subjectModel = buildModel();
  subjectModel.platforms[0].attestationManifest.subject = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: OTHER_DIGEST,
    size: 1,
  };
  rebuildAttestation(subjectModel, subjectModel.platforms[0]);
  expectProvenanceFailure(finalizeModel(subjectModel), {}, 'digest_mismatch', 'subject');

  const platformHashModel = buildModel();
  platformHashModel.platforms[0].platformRaw += ' ';
  const platformHashFixture = finalizeModel(platformHashModel);
  platformHashFixture.rawByDigest[platformHashModel.platforms[0].platformDigest] =
    platformHashModel.platforms[0].platformRaw;
  expectProvenanceFailure(platformHashFixture, {}, 'digest_mismatch', '内容与期望 digest');

  const missingPlatformResult = verifyReleaseImage(
    target,
    fixtureRunner(fixture, {
      rawOverride: {
        [fixture.model.platforms[0].platformDigest]: { status: 1, stderr: 'manifest unknown' },
      },
    }).runner,
    1000,
  );
  assert.equal(missingPlatformResult.ok, false);
  assert.equal(checkByName(missingPlatformResult, 'provenance')?.failure, 'digest_mismatch');

  const noLayersModel = buildModel();
  noLayersModel.platforms[1].platformManifest.layers = [];
  rebuildPlatform(noLayersModel, noLayersModel.platforms[1]);
  expectProvenanceFailure(finalizeModel(noLayersModel), {}, 'digest_mismatch', '缺少镜像图层');
});

test('attestation 负向：引用不存在、缺 SLSA 图层与非法图层 annotations 均失败', () => {
  const missingAttRefModel = buildModel();
  const missingEntry = attestationIndexEntry(missingAttRefModel, missingAttRefModel.platforms[1]);
  (missingEntry.annotations as Record<string, unknown>)['vnd.docker.reference.digest'] =
    `sha256:${'d'.repeat(64)}`;
  expectProvenanceFailure(finalizeModel(missingAttRefModel), {}, 'digest_mismatch', '不在 index');

  for (const removeProvenance of [true, false]) {
    const layerModel = buildModel();
    const att = layerModel.platforms[0].attestationManifest;
    if (removeProvenance) {
      att.layers = (att.layers as Array<Record<string, unknown>>).filter(
        (layer) =>
          (layer.annotations as Record<string, unknown>)['in-toto.io/predicate-type'] !==
          docUrl('slsa.dev', '/provenance/v1'),
      );
    } else {
      att.layers = [
        {
          mediaType: 'application/vnd.in-toto+json',
          digest: PROV_BLOB,
          size: 1,
          annotations: { 'in-toto.io/predicate-type': 123 },
        },
      ];
    }
    rebuildAttestation(layerModel, layerModel.platforms[0]);
    expectProvenanceFailure(
      finalizeModel(layerModel),
      {},
      removeProvenance ? 'attestation_missing' : 'digest_mismatch',
      removeProvenance ? 'SLSA provenance' : 'annotations',
    );
  }
});

test('provenance 输出负向：空/非 JSON/旧伪 subject/缺平台均失败', () => {
  const fixture = baseFixture();
  const target = fixtureContext(fixture).target;
  const oldStub = rawJson({
    _type: 'in-toto-statement',
    subject: [{ name: IMAGE, digest: { sha256: fixture.indexDigest.slice('sha256:'.length) } }],
  });
  for (const stdout of ['', 'not-json', '[]', oldStub]) {
    const result = verifyReleaseImage(
      target,
      fixtureRunner(fixture, { provenanceRaw: stdout }).runner,
      1000,
    );
    assert.equal(result.ok, false, stdout);
    assert.equal(checkByName(result, 'provenance')?.failure, 'digest_mismatch', stdout);
  }
  const missingPlatform = structuredClone(fixture.model.provenanceObj);
  delete missingPlatform['linux/arm64'];
  expectProvenanceFailure(
    fixture,
    { provenanceRaw: rawJson(missingPlatform) },
    'digest_mismatch',
    'linux/arm64',
  );
});

test('provenance 输出负向：缺元数据/未覆盖平台层/层 digest 非法均失败', () => {
  const fixture = baseFixture();
  const badStructure = structuredClone(fixture.model.provenanceObj) as Record<
    string,
    { SLSA: { runDetails: Record<string, unknown> } }
  >;
  badStructure['linux/amd64'].SLSA.runDetails = {};
  expectProvenanceFailure(
    fixture,
    { provenanceRaw: rawJson(badStructure) },
    'digest_mismatch',
    'metadata',
  );
  const noLayers = structuredClone(fixture.model.provenanceObj) as Record<
    string,
    { SLSA: { runDetails: { metadata: { buildkit_metadata: Record<string, unknown> } } } }
  >;
  delete noLayers['linux/amd64'].SLSA.runDetails.metadata.buildkit_metadata.layers;
  expectProvenanceFailure(
    fixture,
    { provenanceRaw: rawJson(noLayers) },
    'digest_mismatch',
    '构建层元数据',
  );
  const uncovered = structuredClone(fixture.model.provenanceObj) as Record<
    string,
    { SLSA: { runDetails: { metadata: { buildkit_metadata: Record<string, unknown> } } } }
  >;
  uncovered['linux/amd64'].SLSA.runDetails.metadata.buildkit_metadata.layers = {
    'step0:0': [[{ digest: LAYER_A, mediaType: 'x', size: 1 }]],
  };
  expectProvenanceFailure(
    fixture,
    { provenanceRaw: rawJson(uncovered) },
    'digest_mismatch',
    '未覆盖',
  );
  const badDigest = structuredClone(fixture.model.provenanceObj) as Record<
    string,
    { SLSA: { runDetails: { metadata: { buildkit_metadata: Record<string, unknown> } } } }
  >;
  badDigest['linux/amd64'].SLSA.runDetails.metadata.buildkit_metadata.layers = {
    'step0:0': [[{ digest: 'not-a-digest', mediaType: 'x', size: 1 }]],
  };
  expectProvenanceFailure(
    fixture,
    { provenanceRaw: rawJson(badDigest) },
    'digest_mismatch',
    'digest',
  );
});

test('provenance 检查的工具/网络/超时与非零退出分类保持 fail-closed', () => {
  const fixture = baseFixture();
  const target = fixtureContext(fixture).target;
  const cases: Array<[RunnerOverrides, string, string]> = [
    [{ indexResult: { status: 1, stderr: 'dial tcp: connection refused' } }, 'network', '网络'],
    [{ indexResult: { status: null, timedOut: true, errorCode: 'ETIMEDOUT' } }, 'timeout', '超时'],
    [{ indexResult: { status: null, errorCode: 'ENOENT' } }, 'tool_missing', '工具'],
    [{ indexResult: { status: 1, stderr: 'some unknown failure' } }, 'unknown', 'provenance'],
    [{ provenanceResult: { status: 1, stderr: 'dial tcp: i/o timeout' } }, 'network', '网络'],
    [{ provenanceResult: { status: null, errorCode: 'ENOENT' } }, 'tool_missing', '工具'],
    [
      { provenanceResult: { status: null, timedOut: true, errorCode: 'ETIMEDOUT' } },
      'timeout',
      '超时',
    ],
  ];
  for (const [overrides, failure, keyword] of cases) {
    const result = verifyReleaseImage(target, fixtureRunner(fixture, overrides).runner, 1000);
    assert.equal(result.ok, false);
    const check = checkByName(result, 'provenance');
    assert.equal(check?.failure, failure);
    assert.ok(check?.message.includes(keyword), `${failure}: ${check?.message}`);
  }
  const missingAttestation = verifyReleaseImage(
    target,
    fixtureRunner(fixture, {
      rawOverride: {
        [fixture.model.platforms[0].attestationDigest]: { status: 1, stderr: 'manifest unknown' },
      },
    }).runner,
    1000,
  );
  assert.equal(missingAttestation.ok, false);
  assert.equal(checkByName(missingAttestation, 'provenance')?.failure, 'digest_mismatch');
});

test('parseAttestationSubjects 严格解析 DSSE 顶层 subject，拒绝嵌套与畸形输入', () => {
  const hex = 'a'.repeat(64);
  assert.deepEqual(parseAttestationSubjects(sbomOutput(hex)), [hex]);
  assert.deepEqual(parseAttestationSubjects('plain text'), []);
  assert.deepEqual(parseAttestationSubjects(''), []);
  assert.deepEqual(
    parseAttestationSubjects(JSON.stringify({ payloadType: 'x', payload: 'x' })),
    [],
  );
  const nested = {
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from(
      JSON.stringify({ predicate: { subject: [{ digest: { sha256: hex } }] } }),
    ).toString('base64'),
  };
  assert.deepEqual(parseAttestationSubjects(JSON.stringify(nested)), []);
  const invalidDigest = {
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from(JSON.stringify({ subject: [{ digest: { sha256: 'XYZ' } }] })).toString(
      'base64',
    ),
  };
  assert.deepEqual(parseAttestationSubjects(JSON.stringify(invalidDigest)), []);
});

test('CLI 非法输入返回 2；脚本与解析模块静态只读、无 shell 拼接与跳过校验参数', () => {
  assert.equal(main(['not-a-ref']), 2);
  const script = fs.readFileSync(path.join(ROOT, 'scripts/verify-release-image.ts'), 'utf8');
  const lib = fs.readFileSync(path.join(ROOT, 'scripts/lib/verify-image-provenance.ts'), 'utf8');
  for (const source of [script, lib]) {
    assert.ok(!source.includes('shell: true'));
    assert.ok(!source.includes('exec('));
    assert.ok(!source.includes('--insecure-ignore-tlog'));
    assert.ok(!source.includes('process.env.COSIGN'));
    assert.ok(!/['"](?:sign|attest|push|login|delete|rm)['"]/.test(source));
  }
  assert.match(script, /spawnSync\(command, args,/);
  assert.match(script, /'buildx', 'imagetools', 'inspect', '--raw'/);
  assert.match(
    script,
    /'buildx', 'imagetools', 'inspect', '--format', '\{\{json \.Provenance\}\}'/,
  );
  assert.ok(!/require\(['"]node:http/.test(lib));
});
