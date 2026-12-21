/* 备份 manifest 认可（供 backup-verify.ts 使用）。
 *
 * 口径与 restore.readManifest 相同：缺失 / 符号链接 / 非普通文件 / 坏 JSON / schema·version 不受支持；
 * 并额外要求 db-backup 写出的必备字段齐全（database / secret_key / integrity / app / created_at），
 * 缺字段判 manifest 无效而不是当作「无密钥包」。读取失败区分「缺失」与「不可读（错误码）」，不回显路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_MANIFEST_SCHEMA, BACKUP_MANIFEST_VERSION } from './backup.js';
import type { BackupManifest } from './backup.js';
import { fsErrorCode, probeFile } from './backup-verify-files.js';
import type { VerifyIssue } from './backup-verify-files.js';

export type ManifestStep = { manifest: BackupManifest } | { fatal: VerifyIssue };

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** db-backup 必备字段；缺任一项即 manifest 无效（不得把缺 secret_key 当作无密钥包）。 */
function manifestShapeIssue(manifest: Partial<BackupManifest>): VerifyIssue | null {
  const required: Array<[string, unknown]> = [
    ['database', manifest.database],
    ['integrity', manifest.integrity],
    ['app', manifest.app],
    ['secret_key', manifest.secret_key],
  ];
  for (const [field, value] of required) {
    if (!isPlainObject(value)) {
      return { code: 'VERIFY_MANIFEST_INVALID', message: `备份 manifest 缺少必备字段 ${field}` };
    }
  }
  if (typeof (manifest.secret_key as Record<string, unknown>).present !== 'boolean') {
    return {
      code: 'VERIFY_MANIFEST_INVALID',
      message: '备份 manifest 必备字段 secret_key.present 非法',
    };
  }
  if (typeof manifest.created_at !== 'string' || !manifest.created_at) {
    return { code: 'VERIFY_MANIFEST_INVALID', message: '备份 manifest 缺少必备字段 created_at' };
  }
  return null;
}

/** 读 manifest.json 文本：缺失/符号链接或非普通文件/不可读（错误码）分别给固定文案，不回显路径。 */
function readManifestText(bundleDir: string): { text: string } | { fatal: VerifyIssue } {
  const manifestPath = path.join(bundleDir, 'manifest.json');
  const probe = probeFile(manifestPath);
  if ('problem' in probe) {
    if (probe.problem === 'missing') {
      return { fatal: { code: 'VERIFY_MANIFEST_MISSING', message: '备份缺少 manifest.json' } };
    }
    if (probe.problem === 'invalid') {
      const stat = fs.lstatSync(manifestPath);
      return {
        fatal: {
          code: 'VERIFY_MANIFEST_INVALID',
          message: stat.isSymbolicLink()
            ? '备份 manifest.json 不允许符号链接'
            : '备份 manifest.json 不是普通文件',
        },
      };
    }
    return {
      fatal: {
        code: 'VERIFY_MANIFEST_INVALID',
        message: `备份 manifest.json 不可读（${probe.code}）`,
      },
    };
  }
  try {
    return { text: fs.readFileSync(manifestPath, 'utf8') };
  } catch (err) {
    return {
      fatal: {
        code: 'VERIFY_MANIFEST_INVALID',
        message: `备份 manifest.json 不可读（${fsErrorCode(err)}）`,
      },
    };
  }
}

/** manifest 认可口径与 restore.readManifest 相同：缺失/符号链接/非普通文件/坏 JSON/版本不支持。 */
export function readManifestStrict(bundleDir: string): ManifestStep {
  const step = readManifestText(bundleDir);
  if ('fatal' in step) return step;
  let manifest: Partial<BackupManifest>;
  try {
    manifest = JSON.parse(step.text);
  } catch {
    return {
      fatal: { code: 'VERIFY_MANIFEST_INVALID', message: '备份 manifest.json 不是合法 JSON' },
    };
  }
  if (!isPlainObject(manifest)) {
    return {
      fatal: { code: 'VERIFY_MANIFEST_INVALID', message: '备份 manifest.json 不是合法 JSON' },
    };
  }
  if (manifest.schema !== BACKUP_MANIFEST_SCHEMA || manifest.version !== BACKUP_MANIFEST_VERSION) {
    return { fatal: { code: 'VERIFY_MANIFEST_INVALID', message: '备份 manifest 版本不受支持' } };
  }
  const shape = manifestShapeIssue(manifest);
  if (shape) return { fatal: shape };
  return { manifest: manifest as BackupManifest };
}
