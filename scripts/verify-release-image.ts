#!/usr/bin/env node
// 只读验证发布镜像：检查 Sigstore keyless 签名、SBOM attestation 与 buildx provenance
// 均绑定到同一个不可变镜像 digest；不写文件、不修改镜像仓库、不调用任何签名/推送命令。
// 用法：
//   node scripts/verify-release-image.ts <image>@sha256:<64hex>
//   node scripts/verify-release-image.ts --image <image> --digest sha256:<64hex>
// 测试可注入 CommandRunner；默认使用 spawnSync 只读调用 cosign 与 docker buildx。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const IDENTITY_PATTERN =
  '^https://github[.]com/z499738316/subdeck/[.]github/workflows/docker-publish[.]yml@refs/(tags/v[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?|heads/main)$';

const IMAGE_RE = /^[a-z0-9][a-z0-9._/-]*$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export interface CommandResult {
  status: number | null;
  stdout?: string;
  stderr?: string;
  errorCode?: string;
  timedOut?: boolean;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: { timeoutMs: number },
) => CommandResult;

export type FailureKind =
  | 'tool_missing'
  | 'timeout'
  | 'network'
  | 'signature_missing'
  | 'identity_mismatch'
  | 'attestation_missing'
  | 'digest_mismatch'
  | 'unknown';

export interface CheckResult {
  name: 'signature' | 'sbom' | 'provenance';
  ok: boolean;
  failure?: FailureKind;
  message: string;
}

export interface VerifyResult {
  ok: boolean;
  image: string;
  digest: string;
  checks: CheckResult[];
}

export interface ParsedTarget {
  image: string;
  digest: string;
}

export function defaultRunner(
  command: string,
  args: string[],
  { timeoutMs }: { timeoutMs: number },
): CommandResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: MAX_OUTPUT_BYTES,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const code = result.error && 'code' in result.error ? String(result.error.code) : undefined;
  return {
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    errorCode: code,
    timedOut: code === 'ETIMEDOUT' || result.signal === 'SIGTERM',
  };
}

export function validateImageName(image: string): string {
  if (typeof image !== 'string' || !image || image.startsWith('-')) {
    throw new Error('镜像名非法：不能为空或以 - 开头');
  }
  if (!IMAGE_RE.test(image) || image.includes('..') || image.includes('//')) {
    throw new Error('镜像名非法：仅允许小写字母、数字、. _ - /，不接受标签或其它字符');
  }
  return image;
}

export function validateDigest(digest: string): string {
  if (typeof digest !== 'string' || digest.startsWith('-') || !DIGEST_RE.test(digest)) {
    throw new Error('digest 非法：必须是 sha256:<64 位小写十六进制>');
  }
  return digest;
}

export function parseImageTarget(text: string): ParsedTarget {
  if (typeof text !== 'string' || !text || text.startsWith('-')) {
    throw new Error('镜像引用非法：不能为空或以 - 开头');
  }
  const at = text.indexOf('@');
  if (at < 0 || text.indexOf('@', at + 1) >= 0) {
    throw new Error('镜像引用必须为 <image>@sha256:<64hex>，不接受标签或可变引用');
  }
  const image = validateImageName(text.slice(0, at));
  const digest = validateDigest(text.slice(at + 1));
  return { image, digest };
}

export function parseArgs(argv: string[]): ParsedTarget {
  if (argv.length === 1 && !argv[0].startsWith('-')) return parseImageTarget(argv[0]);
  let image = '';
  let digest = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg !== '--image' && arg !== '--digest') throw new Error(`未知参数：${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('-')) throw new Error(`${arg} 缺少合法参数值`);
    if (arg === '--image') image = value;
    else digest = value;
    i += 1;
  }
  if (!image || !digest) throw new Error('需要同时提供 --image 与 --digest');
  return { image: validateImageName(image), digest: validateDigest(digest) };
}

function failureFromResult(name: CheckResult['name'], result: CommandResult): CheckResult {
  if (result.errorCode === 'ENOENT' || result.status === 127) {
    return { name, ok: false, failure: 'tool_missing', message: '工具不可用（未安装或不可执行）' };
  }
  if (result.timedOut || result.errorCode === 'ETIMEDOUT') {
    return { name, ok: false, failure: 'timeout', message: '验证超时或网络不可用' };
  }
  const stderr = String(result.stderr || '').toLowerCase();
  const networkHit =
    /dial tcp|connection refused|no such host|network is unreachable|tls handshake|context deadline|i\/o timeout|server misbehaving|connection reset/.test(
      stderr,
    );
  const identityHit =
    /expected identities|none of the expected|certificate identity|issuer.*match|identity.*match/.test(
      stderr,
    );
  const missingHit =
    /no signatures? found|no matching signatures|no attestations? found|no matching attestations|attestation.*not found/.test(
      stderr,
    );
  if (identityHit) {
    return {
      name,
      ok: false,
      failure: 'identity_mismatch',
      message: '签名身份或 OIDC issuer 不匹配',
    };
  }
  if (networkHit) {
    return { name, ok: false, failure: 'network', message: '网络不可用，无法完成验证' };
  }
  if (missingHit) {
    const kind = name === 'signature' ? 'signature_missing' : 'attestation_missing';
    const message = name === 'signature' ? '签名缺失或校验失败' : '证明缺失或校验失败';
    return { name, ok: false, failure: kind, message };
  }
  const fallback: Record<CheckResult['name'], string> = {
    signature: '签名校验失败',
    sbom: 'SBOM 证明校验失败',
    provenance: 'provenance 校验失败',
  };
  return { name, ok: false, failure: 'unknown', message: fallback[name] };
}

function decodePayload(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function collectSubjectDigests(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > 12 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectSubjectDigests(item, out, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  if (typeof record.payload === 'string' && record.payloadType !== undefined) {
    collectSubjectDigests(decodePayload(record.payload), out, depth + 1);
  }
  for (const key of Object.keys(record).sort()) {
    if (key === 'payload') continue;
    const value = record[key];
    if (key === 'subject' && Array.isArray(value)) {
      for (const subject of value) {
        const digest = (subject as { digest?: { sha256?: unknown } })?.digest?.sha256;
        if (typeof digest === 'string') out.add(digest.toLowerCase().replace(/^sha256:/, ''));
      }
      continue;
    }
    if (key === 'subject' && value && typeof value === 'object') {
      collectSubjectDigests(value, out, depth + 1);
      continue;
    }
    collectSubjectDigests(value, out, depth + 1);
  }
}

export function extractSubjectDigests(output: string): string[] {
  const digests = new Set<string>();
  const trimmed = String(output || '').trim();
  if (!trimmed) return [];
  const whole = (() => {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  })();
  if (whole !== null) collectSubjectDigests(whole, digests);
  if (!digests.size) {
    for (const line of trimmed.split('\n')) {
      if (!line.trim()) continue;
      try {
        collectSubjectDigests(JSON.parse(line), digests);
      } catch {
        // 非 JSON 行不作为 digest 证据。
      }
    }
  }
  return [...digests].sort();
}

function expectedHex(digest: string): string {
  return digest.slice('sha256:'.length);
}

function verifySignature(ref: string, runner: CommandRunner, timeoutMs: number): CheckResult {
  const args = [
    'verify',
    '--certificate-identity-regexp',
    IDENTITY_PATTERN,
    '--certificate-oidc-issuer',
    OIDC_ISSUER,
    ref,
  ];
  const result = runner('cosign', args, { timeoutMs });
  if (result.status !== 0 || result.errorCode) return failureFromResult('signature', result);
  return { name: 'signature', ok: true, message: 'keyless 签名校验通过（身份与 issuer 匹配）' };
}

function verifySubjectEvidence(
  name: 'sbom' | 'provenance',
  ref: string,
  command: string,
  args: string[],
  expected: string,
  runner: CommandRunner,
  timeoutMs: number,
): CheckResult {
  const result = runner(command, args, { timeoutMs });
  if (result.status !== 0 || result.errorCode) return failureFromResult(name, result);
  const digests = extractSubjectDigests(String(result.stdout || ''));
  if (!digests.length) {
    return {
      name,
      ok: false,
      failure: 'digest_mismatch',
      message: `${name === 'sbom' ? 'SBOM attestation' : 'provenance'} 输出无法确认与镜像 digest 绑定`,
    };
  }
  if (!digests.includes(expected)) {
    return {
      name,
      ok: false,
      failure: 'digest_mismatch',
      message: `${name === 'sbom' ? 'SBOM attestation' : 'provenance'} subject digest 与镜像 digest 不一致`,
    };
  }
  return {
    name,
    ok: true,
    message: `${name === 'sbom' ? 'SBOM attestation' : 'provenance'} 绑定同一 digest`,
  };
}

export function verifyReleaseImage(
  target: ParsedTarget,
  runner: CommandRunner = defaultRunner,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): VerifyResult {
  const ref = `${target.image}@${target.digest}`;
  const expected = expectedHex(target.digest);
  const checks: CheckResult[] = [];
  checks.push(verifySignature(ref, runner, timeoutMs));
  checks.push(
    verifySubjectEvidence(
      'sbom',
      ref,
      'cosign',
      [
        'verify-attestation',
        '--type',
        'cyclonedx',
        '--certificate-identity-regexp',
        IDENTITY_PATTERN,
        '--certificate-oidc-issuer',
        OIDC_ISSUER,
        ref,
      ],
      expected,
      runner,
      timeoutMs,
    ),
  );
  checks.push(
    verifySubjectEvidence(
      'provenance',
      ref,
      'docker',
      ['buildx', 'imagetools', 'inspect', '--format', '{{json .Provenance}}', ref],
      expected,
      runner,
      timeoutMs,
    ),
  );
  return {
    ok: checks.every((check) => check.ok),
    image: target.image,
    digest: target.digest,
    checks,
  };
}

export function formatResult(result: VerifyResult): string[] {
  const lines = [`image=${result.image}`, `digest=${result.digest}`];
  for (const check of result.checks) {
    lines.push(`${check.ok ? '[OK]' : '[FAIL]'} ${check.name}: ${check.message}`);
  }
  lines.push(`verify-release-image: ${result.ok ? 'PASSED' : 'FAILED'}`);
  return lines;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let target: ParsedTarget;
  try {
    target = parseArgs(argv);
  } catch (error) {
    console.error(
      `[verify-release-image] ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error(
      '用法：node scripts/verify-release-image.ts <image>@sha256:<64hex> 或 --image <image> --digest sha256:<64hex>',
    );
    return 2;
  }
  const result = verifyReleaseImage(target);
  console.log(formatResult(result).join('\n'));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
