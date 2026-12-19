/* 平台备份 manifest/SHA256SUMS 构造（含插件条目校验和）。 */
import path from 'node:path';
import { asString } from './backup-text.js';
import { sha256File } from './crypto.js';
import type { BackupManifest, ManifestFile, ManifestSecretKey } from './backup.js';
import type { MigrationRow, IntegrityReport } from './backup.js';
import type { PluginBackupCopy } from '../modules/backup/plugin-entries.js';

export type BuildManifestInput = {
  appVersion: string;
  database: ManifestFile;
  secretKey: ManifestSecretKey;
  integrity: IntegrityReport;
  rowCounts: Record<string, number>;
  migrations: MigrationRow[];
  plugins?: PluginBackupCopy;
  schema: string;
  version: number;
  now?: string;
};

export function buildBackupManifest(input: BuildManifestInput): BackupManifest {
  const manifest: BackupManifest = {
    schema: input.schema,
    version: input.version,
    created_at: input.now || new Date().toISOString(),
    app: { version: asString(input.appVersion) },
    database: input.database,
    secret_key: input.secretKey,
    integrity: input.integrity,
    table_count: Object.keys(input.rowCounts).length,
    row_counts: input.rowCounts,
    schema_migrations: input.migrations,
  };
  if (input.plugins?.present) {
    manifest.plugins = {
      present: true,
      files: input.plugins.files,
      bytes: input.plugins.bytes,
    };
  }
  return manifest;
}

export function writeBackupBundle(
  bundleDir: string,
  manifest: BackupManifest,
  pluginEntries: PluginBackupCopy['entries'],
  writePrivate: (filePath: string, content: string | Buffer) => void,
): void {
  const manifestPath = path.join(bundleDir, 'manifest.json');
  writePrivate(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const checksums = [
    `${manifest.database.sha256}  ${manifest.database.file}`,
    ...(manifest.secret_key.present
      ? [`${manifest.secret_key.sha256}  ${manifest.secret_key.file}`]
      : []),
    `${sha256File(manifestPath)}  manifest.json`,
    ...pluginEntries.map((item) => `${item.sha256}  ${item.name}`),
  ];
  writePrivate(path.join(bundleDir, 'SHA256SUMS'), `${checksums.join('\n')}\n`);
}
