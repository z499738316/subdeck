/* 备份 bundle 文件级只读校验：secret.key 成对与 SHA256SUMS 逐条复核（供 backup-verify.ts 使用）。
 *
 * 只读：lstat 不跟随符号链接、只读取 bundle 内文件；SHA256SUMS 条目名先过 isSafeChecksumEntry（词法），
 * 再对路径逐级 lstat（bundle 内任一段为符号链接即拒绝），不越界读取。失败项逐条追加到 issues，不短路；
 * 文件读取失败区分「缺失」与「不可读（错误码）」，如实报原因而不回显路径。回显的 bundle 内容统一剥离
 * 控制字符（pushIssue / sanitize），防 stdout/stderr/汇总被伪造。输出不含绝对路径、密钥值与密钥文件 SHA256。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from './crypto.js';
import type { BackupManifest } from './backup.js';

export type VerifyIssue = { code: string; message: string };

/* db-backup 写出格式：`<sha256>  <相对名>`（两个空格），行以 \n 结尾；与 fs-ops.parseChecksumLines 同一格式。 */
const CHECKSUM_LINE = /^([0-9a-f]{64}) {2}(.+)$/;

/** 回显时剥离的字符：C0/C1 控制字符、行/段分隔符、零宽与双向控制字符。 */
const CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex -- 输出卫生：剥离 C0/C1 控制字符、行分隔符、零宽与双向控制字符，防 stdout/stderr/汇总被伪造
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** 剥离控制字符；同时去掉换行，调用方若需保留多行结构须先自行压行（见 oneLine）。 */
export function sanitize(value: string): string {
  return value.replace(CONTROL_CHARS, '');
}

/** 多行 SQLite 报告压成单行并截断，保证 stdout 的 key=value 行不被换行打断。 */
export function oneLine(value: string, max = 160): string {
  const flat = sanitize(value.replace(/\s*\n\s*/g, ' | ')).trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** SQLite 错误只取 message（node:sqlite 消息不含路径）；保险起见把路径形态子串替换为 <path>。 */
export function sqliteMessage(err: unknown): string {
  const raw = err instanceof Error && err.message ? err.message : '未知错误';
  return oneLine(raw.replace(/(?:[A-Za-z]:)?\/[^\s'"]*/g, '<path>'));
}

/** 系统错误码（ENOENT/EACCES/EPERM…）；非系统错误给 UNKNOWN，绝不回显 message 里的路径。 */
export function fsErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

/** 失败项统一入口：消息经 sanitize，表名/条目名/版本号等 bundle 内容不得带控制字符进入输出。 */
export function pushIssue(issues: VerifyIssue[], code: string, message: string): void {
  issues.push({ code, message: sanitize(message) });
}

/** 与 restore.assertSimpleFileName 同口径：manifest 内文件名只允许单段简单名。 */
export function isSimpleFileName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('/') &&
    !value.includes('\\') &&
    value !== '.' &&
    value !== '..'
  );
}

/** SHA256SUMS 条目名必须是 bundle 内相对路径：拒绝绝对路径、`..`/`.`/空段与反斜杠。 */
export function isSafeChecksumEntry(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\')) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** 文件探针失败态：missing=ENOENT，invalid=符号链接或非普通文件，unreadable=其他系统错误；code 供如实报原因。 */
export type FileFailure = { problem: 'missing' | 'invalid' | 'unreadable'; code: string };

export type FileProbe = { stat: fs.Stats } | FileFailure;

/** 普通文件 lstat（不跟随符号链接）；ENOENT 记缺失，其他系统错误记不可读并保留错误码，符号链接/非普通文件记非法。 */
export function probeFile(filePath: string): FileProbe {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    const code = fsErrorCode(err);
    return code === 'ENOENT' ? { problem: 'missing', code } : { problem: 'unreadable', code };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { problem: 'invalid', code: 'EINVAL' };
  return { stat };
}

/** 读文件并算 SHA256；缺失/不可读以 problem 返回而不是抛错（不可读保留错误码）。 */
export function digestFile(filePath: string): { digest: string } | FileFailure {
  const probe = probeFile(filePath);
  if ('problem' in probe) return probe;
  try {
    return { digest: sha256File(filePath) };
  } catch (err) {
    const code = fsErrorCode(err);
    return code === 'ENOENT' ? { problem: 'missing', code } : { problem: 'unreadable', code };
  }
}

/** 把 probe/read 的失败翻译成可读文案；不可读时只带错误码，不带路径。 */
export function describeProblem(
  probe: FileFailure,
  missing: string,
  invalid: string,
  label: string,
): string {
  if (probe.problem === 'missing') return missing;
  if (probe.problem === 'invalid') return invalid;
  return `${label} 不可读（${probe.code}）`;
}

export type KeyStep = { ok: boolean; present: boolean };

/** secret.key 成对校验：present=true 要求存在/普通文件/0600/32 字节/字节数与 SHA256 一致；present=false 要求缺席。 */
export function verifySecretKey(
  bundleDir: string,
  info: BackupManifest['secret_key'],
  issues: VerifyIssue[],
): KeyStep {
  const present = Boolean(info?.present);
  const keyPath = path.join(bundleDir, 'secret.key');
  if (!present) {
    const probe = probeFile(keyPath);
    if ('problem' in probe && probe.problem === 'missing') return { ok: true, present: false };
    pushIssue(issues, 'VERIFY_KEY_UNEXPECTED', 'manifest 标记无密钥但 bundle 内存在 secret.key');
    return { ok: false, present: false };
  }
  if (!isSimpleFileName(info?.file)) {
    pushIssue(issues, 'VERIFY_KEY_INVALID', 'manifest 密钥文件名非法');
    return { ok: false, present: true };
  }
  const target = path.join(bundleDir, info.file);
  const probe = probeFile(target);
  if ('problem' in probe) {
    const code = probe.problem === 'missing' ? 'VERIFY_KEY_MISSING' : 'VERIFY_KEY_UNREADABLE';
    pushIssue(
      issues,
      code,
      describeProblem(probe, '备份 secret.key 缺失', '备份 secret.key 不是普通文件', 'secret.key'),
    );
    return { ok: false, present: true };
  }
  const { stat } = probe;
  let ok = true;
  if ((stat.mode & 0o777) !== 0o600) {
    pushIssue(issues, 'VERIFY_KEY_MODE', 'secret.key 权限不是 600');
    ok = false;
  }
  if (Number(info.size) !== stat.size || stat.size !== 32) {
    pushIssue(issues, 'VERIFY_KEY_TAMPERED', 'secret.key 字节数与 manifest 不一致');
    ok = false;
  }
  const result = digestFile(target);
  if ('problem' in result) {
    pushIssue(issues, 'VERIFY_KEY_UNREADABLE', describeProblem(result, '', '', 'secret.key'));
    ok = false;
  } else if (result.digest !== info.sha256) {
    pushIssue(issues, 'VERIFY_KEY_TAMPERED', 'secret.key 与 manifest 记录不一致');
    ok = false;
  }
  return { ok, present: true };
}

/**
 * SHA256SUMS 条目路径逐级 lstat：bundle 内任一段为符号链接即拒绝且不读取其目标（目标可能在 bundle 外），
 * 中间段必须是目录、末段必须是普通文件；失败返回 false 并记失败项。
 */
function assertEntryPathInsideBundle(
  bundleDir: string,
  name: string,
  issues: VerifyIssue[],
): boolean {
  const segments = name.split('/');
  let current = bundleDir;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      const code = fsErrorCode(err);
      if (code === 'ENOENT') {
        pushIssue(issues, 'VERIFY_CHECKSUMS_MISSING', `SHA256SUMS 条目缺失：${name}`);
      } else {
        pushIssue(
          issues,
          'VERIFY_CHECKSUMS_UNREADABLE',
          `SHA256SUMS 条目不可读（${code}）：${name}`,
        );
      }
      return false;
    }
    const last = index === segments.length - 1;
    if (stat.isSymbolicLink()) {
      pushIssue(issues, 'VERIFY_CHECKSUMS_SYMLINK', `SHA256SUMS 条目路径含符号链接：${name}`);
      return false;
    }
    if (!last && !stat.isDirectory()) {
      pushIssue(issues, 'VERIFY_CHECKSUMS_INVALID', `SHA256SUMS 条目路径中间段不是目录：${name}`);
      return false;
    }
    if (last && !stat.isFile()) {
      pushIssue(issues, 'VERIFY_CHECKSUMS_INVALID', `SHA256SUMS 条目不是普通文件：${name}`);
      return false;
    }
  }
  return true;
}

/** 复核单条 SHA256SUMS 条目（条目名已过词法校验）；失败项含条目相对名，不含绝对路径。 */
function verifyChecksumEntry(
  bundleDir: string,
  name: string,
  digest: string,
  issues: VerifyIssue[],
): void {
  if (!assertEntryPathInsideBundle(bundleDir, name, issues)) return;
  const result = digestFile(path.join(bundleDir, name));
  if ('problem' in result) {
    const detail =
      result.problem === 'missing'
        ? `SHA256SUMS 条目缺失：${name}`
        : result.problem === 'invalid'
          ? `SHA256SUMS 条目不是普通文件：${name}`
          : `SHA256SUMS 条目不可读（${result.code}）：${name}`;
    pushIssue(
      issues,
      result.problem === 'missing' ? 'VERIFY_CHECKSUMS_MISSING' : 'VERIFY_CHECKSUMS_UNREADABLE',
      detail,
    );
    return;
  }
  if (result.digest !== digest) {
    pushIssue(issues, 'VERIFY_CHECKSUMS_MISMATCH', `SHA256SUMS 校验不符：${name}`);
  }
}

/** 解析并复核一行；返回条目名（格式/路径非法时返回 null 并记失败项）。 */
function verifyChecksumLine(bundleDir: string, line: string, issues: VerifyIssue[]): string | null {
  const match = CHECKSUM_LINE.exec(line);
  if (!match) {
    pushIssue(issues, 'VERIFY_CHECKSUMS_FORMAT', 'SHA256SUMS 存在与写出格式不符的行');
    return null;
  }
  const name = sanitize(match[2]);
  if (!isSafeChecksumEntry(name)) {
    pushIssue(issues, 'VERIFY_CHECKSUMS_PATH', 'SHA256SUMS 条目名非法（绝对路径或包含 ..）');
    return null;
  }
  verifyChecksumEntry(bundleDir, name, match[1], issues);
  return name;
}

export type SumsStep = { ok: boolean; entries: number; seen: Set<string> };

/** SHA256SUMS 逐条复核；required 为必须被覆盖的 bundle 内文件名（核心文件），缺一记失败。 */
export function verifyChecksumsFile(
  bundleDir: string,
  required: string[],
  issues: VerifyIssue[],
): SumsStep {
  const start = issues.length;
  const sumsPath = path.join(bundleDir, 'SHA256SUMS');
  const probe = probeFile(sumsPath);
  if ('problem' in probe) {
    pushIssue(
      issues,
      probe.problem === 'missing' ? 'VERIFY_CHECKSUMS_MISSING' : 'VERIFY_CHECKSUMS_UNREADABLE',
      describeProblem(probe, '备份缺少 SHA256SUMS', 'SHA256SUMS 不是普通文件', 'SHA256SUMS'),
    );
    return { ok: false, entries: 0, seen: new Set() };
  }
  let text: string;
  try {
    text = fs.readFileSync(sumsPath, 'utf8');
  } catch (err) {
    const code = fsErrorCode(err);
    pushIssue(
      issues,
      code === 'ENOENT' ? 'VERIFY_CHECKSUMS_MISSING' : 'VERIFY_CHECKSUMS_UNREADABLE',
      code === 'ENOENT' ? '备份缺少 SHA256SUMS' : `SHA256SUMS 不可读（${code}）`,
    );
    return { ok: false, entries: 0, seen: new Set() };
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const seen = new Set<string>();
  for (const line of lines) {
    if (line === '') {
      pushIssue(issues, 'VERIFY_CHECKSUMS_FORMAT', 'SHA256SUMS 存在空行');
      continue;
    }
    const name = verifyChecksumLine(bundleDir, line, issues);
    if (name === null) continue;
    if (seen.has(name)) {
      pushIssue(issues, 'VERIFY_CHECKSUMS_DUPLICATE', `SHA256SUMS 条目重复：${name}`);
      continue;
    }
    seen.add(name);
  }
  for (const name of required) {
    if (!seen.has(name)) {
      pushIssue(issues, 'VERIFY_CHECKSUMS_UNCOVERED', `SHA256SUMS 未覆盖核心文件：${name}`);
    }
  }
  return { ok: issues.length === start, entries: seen.size, seen };
}
