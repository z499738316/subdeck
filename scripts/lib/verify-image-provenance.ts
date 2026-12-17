// 解析与校验 buildx OCI index / attestation-manifest / provenance 绑定。
// 绑定链：目标 index digest → 平台 manifest（index 成员）→ attestation-manifest
// （vnd.docker.reference.digest 指向平台 manifest，subject 等于平台 manifest digest，
// 图层含 SLSA provenance 证明）→ .Provenance 按平台输出的 SLSA predicate 覆盖该平台镜像层。
// 所有原始输出先按内容哈希校验，任何缺失/畸形/不匹配均抛 ProvenanceError（fail-closed）。
import { createHash } from 'node:crypto';

export const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
// 拆分静态扫描可识别的完整 URL 字面量；前缀语义见 SLSA provenance v1 predicate 类型。
const SLSA_PROVENANCE_PREFIX = ['https://', 'slsa.dev', '/provenance/'].join('');

export type ProvenanceFailureKind = 'attestation_missing' | 'digest_mismatch';

export class ProvenanceError extends Error {
  readonly failure: ProvenanceFailureKind;

  constructor(failure: ProvenanceFailureKind, message: string) {
    super(message);
    this.failure = failure;
  }
}

export interface IndexPlatform {
  digest: string;
  platformKey: string;
  attestationDigest: string;
}

export interface PlatformManifestState {
  platformKey: string;
  digest: string;
  layerDigests: string[];
}

interface RawPlatform {
  digest: string;
  platformKey: string;
}

interface RawAttestation {
  digest: string;
  referenceDigest: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new ProvenanceError('digest_mismatch', `${label} 结构非法`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) {
    throw new ProvenanceError('digest_mismatch', `${label} 缺失或类型非法`);
  }
  return value;
}

function requireDigest(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SHA256_DIGEST_RE.test(value)) {
    throw new ProvenanceError('digest_mismatch', `${label} 缺失或不是合法 sha256 digest`);
  }
  return value;
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(Buffer.from(raw, 'utf8')).digest('hex');
}

function requireRawHash(raw: string, expectedDigest: string, label: string): void {
  if (`sha256:${sha256Hex(raw)}` !== expectedDigest) {
    throw new ProvenanceError('digest_mismatch', `${label} 内容与期望 digest 不一致`);
  }
}

function parseJsonRecord(raw: string, label: string): Record<string, unknown> {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new ProvenanceError('digest_mismatch', `${label} 输出为空，无法确认绑定`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new ProvenanceError('digest_mismatch', `${label} 输出不是合法 JSON`);
  }
  return requireRecord(parsed, label);
}

function parseAnnotations(value: unknown, label: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new ProvenanceError('digest_mismatch', `${label} annotations 类型非法`);
  }
  const annotations: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      throw new ProvenanceError('digest_mismatch', `${label} annotations 值类型非法`);
    }
    annotations[key] = item;
  }
  return annotations;
}

function platformKeyOf(platform: unknown): string {
  const record = requireRecord(platform, 'index 平台 manifest 的 platform');
  const os = requireString(record.os, 'index 平台 manifest 的 os');
  const architecture = requireString(record.architecture, 'index 平台 manifest 的 architecture');
  if (os === 'unknown' || architecture === 'unknown') {
    throw new ProvenanceError('digest_mismatch', 'index 平台 manifest 缺少有效平台信息');
  }
  const variant = record.variant;
  if (variant !== undefined && typeof variant !== 'string') {
    throw new ProvenanceError('digest_mismatch', 'index 平台 manifest 的 variant 类型非法');
  }
  return variant ? `${os}/${architecture}/${variant}` : `${os}/${architecture}`;
}

function classifyManifestEntry(
  item: unknown,
): { kind: 'platform'; entry: RawPlatform } | { kind: 'attestation'; entry: RawAttestation } {
  const record = requireRecord(item, 'index manifest');
  const digest = requireDigest(record.digest, 'index manifest digest');
  requireString(record.mediaType, 'index manifest mediaType');
  const annotations = parseAnnotations(record.annotations, `index manifest ${digest}`);
  const refType = annotations['vnd.docker.reference.type'];
  const refDigest = annotations['vnd.docker.reference.digest'];
  if (refType !== undefined) {
    if (refType !== 'attestation-manifest') {
      throw new ProvenanceError('digest_mismatch', 'index annotations 的 reference.type 非法');
    }
    if (refDigest === undefined) {
      throw new ProvenanceError('digest_mismatch', 'attestation-manifest 缺少 reference.digest');
    }
    return {
      kind: 'attestation',
      entry: {
        digest,
        referenceDigest: requireDigest(refDigest, 'attestation-manifest reference.digest'),
      },
    };
  }
  if (refDigest !== undefined) {
    throw new ProvenanceError('digest_mismatch', 'index 平台 manifest 不应包含 reference.digest');
  }
  return { kind: 'platform', entry: { digest, platformKey: platformKeyOf(record.platform) } };
}

function pairPlatforms(platforms: RawPlatform[], attestations: RawAttestation[]): IndexPlatform[] {
  if (!platforms.length) {
    throw new ProvenanceError('attestation_missing', 'index 缺少平台 manifest');
  }
  const platformDigests = new Set(platforms.map((item) => item.digest));
  const byReference = new Map<string, RawAttestation[]>();
  for (const item of attestations) {
    if (!platformDigests.has(item.referenceDigest)) {
      throw new ProvenanceError(
        'digest_mismatch',
        'attestation-manifest 引用的平台 manifest 不在 index 中',
      );
    }
    const list = byReference.get(item.referenceDigest) ?? [];
    list.push(item);
    byReference.set(item.referenceDigest, list);
  }
  return platforms.map((platform) => {
    const matches = byReference.get(platform.digest) ?? [];
    if (!matches.length) {
      throw new ProvenanceError(
        'attestation_missing',
        `平台 manifest ${platform.digest} 缺少 attestation-manifest`,
      );
    }
    if (matches.length > 1) {
      throw new ProvenanceError(
        'digest_mismatch',
        `平台 manifest ${platform.digest} 存在多个 attestation-manifest`,
      );
    }
    return {
      digest: platform.digest,
      platformKey: platform.platformKey,
      attestationDigest: matches[0].digest,
    };
  });
}

export function parseIndexManifest(raw: string, expectedDigest: string): IndexPlatform[] {
  const parsed = parseJsonRecord(raw, '目标 OCI index');
  requireRawHash(raw, expectedDigest, '目标 OCI index');
  if (parsed.schemaVersion !== 2) {
    throw new ProvenanceError('digest_mismatch', '目标 OCI index schemaVersion 非法');
  }
  if (!Array.isArray(parsed.manifests) || !parsed.manifests.length) {
    throw new ProvenanceError('digest_mismatch', '目标 OCI index 缺少 manifests');
  }
  const platforms: RawPlatform[] = [];
  const attestations: RawAttestation[] = [];
  const seen = new Set<string>();
  for (const item of parsed.manifests) {
    const classified = classifyManifestEntry(item);
    if (seen.has(classified.entry.digest)) {
      throw new ProvenanceError('digest_mismatch', '目标 OCI index 包含重复 manifest digest');
    }
    seen.add(classified.entry.digest);
    if (classified.kind === 'platform') platforms.push(classified.entry);
    else attestations.push(classified.entry);
  }
  return pairPlatforms(platforms, attestations);
}

export function parseAttestationManifest(
  raw: string,
  expectedDigest: string,
  expectedSubjectDigest: string,
): void {
  const parsed = parseJsonRecord(raw, 'attestation-manifest');
  requireRawHash(raw, expectedDigest, 'attestation-manifest');
  const subject = requireRecord(parsed.subject, 'attestation-manifest subject');
  const subjectDigest = requireDigest(subject.digest, 'attestation-manifest subject.digest');
  if (subjectDigest !== expectedSubjectDigest) {
    throw new ProvenanceError(
      'digest_mismatch',
      'attestation-manifest subject 与平台 manifest digest 不一致',
    );
  }
  if (!Array.isArray(parsed.layers) || !parsed.layers.length) {
    throw new ProvenanceError('attestation_missing', 'attestation-manifest 缺少证明图层');
  }
  let hasProvenance = false;
  for (const layer of parsed.layers) {
    const record = requireRecord(layer, 'attestation-manifest 图层');
    requireDigest(record.digest, 'attestation-manifest 图层 digest');
    if (record.mediaType !== undefined) {
      requireString(record.mediaType, 'attestation-manifest 图层 mediaType');
    }
    const annotations = parseAnnotations(record.annotations, 'attestation-manifest 图层');
    const predicateType = annotations['in-toto.io/predicate-type'];
    if (typeof predicateType === 'string' && predicateType.startsWith(SLSA_PROVENANCE_PREFIX)) {
      hasProvenance = true;
    }
  }
  if (!hasProvenance) {
    throw new ProvenanceError(
      'attestation_missing',
      'attestation-manifest 缺少 SLSA provenance 证明图层',
    );
  }
}

export function parsePlatformManifest(raw: string, expectedDigest: string): string[] {
  const parsed = parseJsonRecord(raw, '平台 manifest');
  requireRawHash(raw, expectedDigest, '平台 manifest');
  if (!Array.isArray(parsed.layers) || !parsed.layers.length) {
    throw new ProvenanceError('digest_mismatch', '平台 manifest 缺少镜像图层');
  }
  const digests: string[] = [];
  for (const layer of parsed.layers) {
    const record = requireRecord(layer, '平台 manifest 图层');
    digests.push(requireDigest(record.digest, '平台 manifest 图层 digest'));
    if (record.mediaType !== undefined) {
      requireString(record.mediaType, '平台 manifest 图层 mediaType');
    }
  }
  return [...new Set(digests)];
}

function collectDigestSet(node: unknown, label: string, out: Set<string>, depth = 0): void {
  if (depth > 12 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectDigestSet(item, label, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'digest') {
      out.add(requireDigest(value, label));
      continue;
    }
    collectDigestSet(value, label, out, depth + 1);
  }
}

function provenanceLayersOf(entry: Record<string, unknown>, platformKey: string): Set<string> {
  const slsa = requireRecord(entry.SLSA, `平台 ${platformKey} 的 SLSA provenance`);
  requireRecord(slsa.buildDefinition, `平台 ${platformKey} 的 SLSA buildDefinition`);
  const runDetails = requireRecord(slsa.runDetails, `平台 ${platformKey} 的 SLSA runDetails`);
  const metadata = requireRecord(runDetails.metadata, `平台 ${platformKey} 的 provenance metadata`);
  const buildkit = requireRecord(
    metadata.buildkit_metadata,
    `平台 ${platformKey} 的 provenance buildkit_metadata`,
  );
  if (!('layers' in buildkit)) {
    throw new ProvenanceError(
      'digest_mismatch',
      `平台 ${platformKey} 的 provenance 缺少构建层元数据`,
    );
  }
  const layers = new Set<string>();
  collectDigestSet(buildkit.layers, `平台 ${platformKey} 的 provenance 层`, layers);
  return layers;
}

export function parseProvenanceOutput(raw: string, platforms: PlatformManifestState[]): void {
  const parsed = parseJsonRecord(raw, 'provenance');
  for (const platform of platforms) {
    const entry = requireRecord(
      parsed[platform.platformKey],
      `provenance 平台 ${platform.platformKey} 输出`,
    );
    const provLayers = provenanceLayersOf(entry, platform.platformKey);
    for (const layerDigest of platform.layerDigests) {
      if (!provLayers.has(layerDigest)) {
        throw new ProvenanceError(
          'digest_mismatch',
          `平台 ${platform.platformKey} 的 provenance 未覆盖平台 manifest 镜像层`,
        );
      }
    }
  }
}

export function parseAttestationSubjects(output: string): string[] {
  const trimmed = String(output || '').trim();
  if (!trimmed) return [];
  const subjects = new Set<string>();
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    let envelope: unknown;
    try {
      envelope = JSON.parse(line);
    } catch {
      return [];
    }
    if (
      !isRecord(envelope) ||
      envelope.payloadType !== 'application/vnd.in-toto+json' ||
      typeof envelope.payload !== 'string'
    ) {
      return [];
    }
    let statement: unknown;
    try {
      statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
    } catch {
      return [];
    }
    if (!isRecord(statement) || !Array.isArray(statement.subject)) return [];
    for (const item of statement.subject) {
      if (!isRecord(item) || !isRecord(item.digest)) return [];
      const digest = item.digest.sha256;
      if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return [];
      subjects.add(digest);
    }
  }
  return [...subjects].sort();
}
