/* L2 插件包预览/安装准备：Git/上传来源校验、归档提取、manifest 校验、依赖策略与预览结果。 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginError, fieldError } from './errors.js';
import {
  assertPackageEntryFiles,
  detectArchiveKind,
  extractArchiveBytes,
  locatePackageRoot,
  locateRepoPackageRoot,
  readPluginJsonRaw,
} from './archive.js';
import {
  downloadGitArchive,
  gitManifestPath,
  parseGitSource,
  resolveGitRef,
} from './git-source.js';
import {
  inspectDependencies,
  normalizeRegistry,
  runNpmCi,
  assertVersionTreeLimits,
  sha256Buffer,
} from './npm-install.js';
import { validateManifest } from './manifest.js';
import { copyTreeNoSymlink, treeStats } from './archive.js';
import { ensurePrivateDir, markCodeTreeReadOnly, versionRoot, versionsRoot } from './paths.js';
import type { PluginManifest } from './types.js';
import {
  PACKAGE_EXTRACT_MAX_BYTES,
  PACKAGE_EXTRACT_MAX_FILES,
  VERSION_MAX_BYTES,
  VERSION_MAX_FILES,
} from './types.js';
import { buildPreview } from './package-preview.js';
import type { PreviewResult } from './package-preview.js';
import type {
  GitPackageInput,
  PackageInput,
  PreparedPackage,
  StagedVersion,
  UploadPackageInput,
} from './package-types.js';

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-host-'));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响响应 */
  }
}

function previewExpired(field: string): never {
  throw pluginError('invalid_package', {
    message: '预览结果已过期，请重新预览',
    fieldErrors: [fieldError(field, '校验值已变化，请重新预览')],
  });
}

async function extractAndInspect(
  bytes: Buffer,
  kind: 'zip' | 'tar' | 'tar.gz',
  options: {
    extractDir: string;
    manifestPath: (root: string) => { root: string; manifest: PluginManifest };
  },
): Promise<{ packageRoot: string; manifest: PluginManifest }> {
  const extractDir = path.join(options.extractDir, 'extract');
  ensurePrivateDir(extractDir);
  const result = await extractArchiveBytes(bytes, kind, extractDir);
  if (result.bytes > PACKAGE_EXTRACT_MAX_BYTES || result.files > PACKAGE_EXTRACT_MAX_FILES) {
    throw pluginError('invalid_package', { message: '插件包解压后超过体积或文件数上限' });
  }
  const located = options.manifestPath(extractDir);
  return { packageRoot: located.root, manifest: located.manifest };
}

function inspectManifest(packageRoot: string, currentVersion: string): PluginManifest {
  const { json } = readPluginJsonRaw(packageRoot);
  const validation = validateManifest(json, { currentVersion });
  if (!validation.ok) throw validation.error;
  assertPackageEntryFiles(packageRoot, validation.manifest);
  return validation.manifest;
}

async function prepareGit(
  input: GitPackageInput,
  options: {
    appVersion: string;
    gitFetch: FetchImpl;
    requireExpected: boolean;
    npmRegistry?: string;
  },
  extractDir: string,
): Promise<PreparedPackage> {
  const source = parseGitSource(input);
  const resolved = await resolveGitRef(source, options.gitFetch);
  if (input.expectedCommit === undefined) {
    if (options.requireExpected) {
      throw pluginError('invalid_package', {
        message: '缺少预览确认值',
        fieldErrors: [fieldError('expectedCommit', '缺少 expectedCommit')],
      });
    }
  } else if (input.expectedCommit !== resolved.commit) {
    previewExpired('expectedCommit');
  }
  const bytes = await downloadGitArchive(source, resolved.commit, options.gitFetch);
  const { packageRoot, manifest } = await extractAndInspect(bytes, 'tar.gz', {
    extractDir,
    manifestPath(root) {
      const located = locateRepoPackageRoot(root, source.path);
      return { root: located, manifest: inspectManifest(located, options.appVersion) };
    },
  });
  const decision = inspectDependencies(packageRoot, options.npmRegistry);
  return {
    manifest,
    packageRoot,
    extractDir,
    cleanup: () => cleanupDir(extractDir),
    source: {
      sourceKind: 'git',
      repoUrl: source.repoUrl,
      path: source.path,
      ref: source.ref,
      refKind: resolved.refKind,
      commit: resolved.commit,
      archiveSha256: null,
      lockfileSha256: decision.lockfileSha256,
    },
    needsInstall: decision.needsInstall,
    gitSource: source,
    gitRef: resolved,
  };
}

async function prepareUpload(
  input: UploadPackageInput,
  options: { appVersion: string; requireExpected: boolean; npmRegistry?: string },
  extractDir: string,
): Promise<PreparedPackage> {
  const kind = detectArchiveKind(input.fileName);
  if (input.bytes.length > 20 * 1024 * 1024) {
    throw pluginError('invalid_package', { message: '插件包超过 20 MiB 上限' });
  }
  const sha = sha256Buffer(input.bytes);
  if (options.requireExpected && !input.expectedSha256) {
    throw pluginError('invalid_package', {
      message: '缺少预览确认值',
      fieldErrors: [fieldError('expectedSha256', '缺少 expectedSha256')],
    });
  }
  if (input.expectedSha256 !== undefined && input.expectedSha256 !== sha) {
    previewExpired('expectedSha256');
  }
  const { packageRoot, manifest } = await extractAndInspect(input.bytes, kind, {
    extractDir,
    manifestPath(root) {
      const located = locatePackageRoot(root);
      return { root: located, manifest: inspectManifest(located, options.appVersion) };
    },
  });
  const decision = inspectDependencies(packageRoot, options.npmRegistry);
  return {
    manifest,
    packageRoot,
    extractDir,
    cleanup: () => cleanupDir(extractDir),
    source: {
      sourceKind: 'upload',
      repoUrl: '',
      path: '',
      ref: '',
      refKind: null,
      commit: null,
      archiveSha256: sha,
      lockfileSha256: decision.lockfileSha256,
    },
    needsInstall: decision.needsInstall,
  };
}

export async function preparePackage(
  input: PackageInput,
  options: {
    appVersion: string;
    gitFetch: FetchImpl;
    npmRegistry?: string;
    requireExpected: boolean;
  },
): Promise<PreparedPackage> {
  const extractDir = makeTempDir();
  try {
    const prepared =
      input.kind === 'git'
        ? await prepareGit(input, options, extractDir)
        : await prepareUpload(input, options, extractDir);
    return prepared;
  } catch (err) {
    cleanupDir(extractDir);
    throw err;
  }
}

export async function stageVersion(
  prepared: PreparedPackage,
  options: {
    dataDir: string;
    pluginId: string;
    version: string;
    npmRegistry?: string;
    npmTimeoutMs: number;
    spawnImpl?: unknown;
    onStage?: (stage: 'verify' | 'dependencies' | 'switch') => void;
  },
): Promise<StagedVersion> {
  const targetDir = versionRoot(options.dataDir, options.pluginId, options.version);
  if (fs.existsSync(targetDir)) {
    throw pluginError('invalid_package', { message: '目标版本目录已存在，拒绝覆盖' });
  }
  options.onStage?.('verify');
  const versions = ensurePrivateDir(versionsRoot(options.dataDir, options.pluginId));
  const stageDir = path.join(versions, `.tmp-${crypto.randomBytes(8).toString('hex')}`);
  fs.mkdirSync(stageDir, { mode: 0o700 });
  fs.chmodSync(stageDir, 0o700);
  try {
    const copied = copyTreeNoSymlink(prepared.packageRoot, stageDir);
    const total = treeStats(stageDir);
    if (
      copied.bytes + total.bytes > PACKAGE_EXTRACT_MAX_BYTES ||
      copied.files > PACKAGE_EXTRACT_MAX_FILES
    ) {
      throw pluginError('invalid_package', { message: '插件包解压后超过体积或文件数上限' });
    }
    let lockfileSha = prepared.source.lockfileSha256;
    if (prepared.needsInstall) {
      options.onStage?.('dependencies');
      normalizeRegistry(options.npmRegistry);
      const installed = await runNpmCi(stageDir, {
        registry: options.npmRegistry,
        timeoutMs: options.npmTimeoutMs,
        spawnImpl: options.spawnImpl as never,
      });
      lockfileSha = installed.lockfileSha256;
    }
    assertVersionTreeLimits(stageDir);
    const manifest = prepared.manifest;
    assertPackageEntryFiles(stageDir, manifest);
    options.onStage?.('switch');
    fs.renameSync(stageDir, targetDir);
    markCodeTreeReadOnly(targetDir);
    return { versionDir: targetDir, lockfileSha256: lockfileSha };
  } catch (err) {
    cleanupDir(stageDir);
    tryCleanupEmptyVersions(versions);
    throw err;
  }
}

function tryCleanupEmptyVersions(versions: string): void {
  try {
    if (fs.readdirSync(versions).length === 0) fs.rmdirSync(versions);
    const pluginDir = path.dirname(versions);
    if (fs.readdirSync(pluginDir).length === 0) fs.rmdirSync(pluginDir);
  } catch {
    /* ignore */
  }
}

export { buildPreview };
export type { PreviewResult };
export type { GitPackageInput, PackageInput, PreparedPackage, StagedVersion, UploadPackageInput };
export {
  gitManifestPath,
  PACKAGE_EXTRACT_MAX_BYTES,
  PACKAGE_EXTRACT_MAX_FILES,
  VERSION_MAX_BYTES,
  VERSION_MAX_FILES,
};
