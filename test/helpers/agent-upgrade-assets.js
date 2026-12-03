/*
 * 自动升级测试产物夹具（R2-T-H-upgrade- 前缀）。
 *
 * 在临时目录生成 `<version>/`：install.sh、两个架构二进制、SHA256SUMS（3 行，
 * 与真实产物口径一致）与两个 `.sig`（临时 Ed25519 key 对，结束随临时目录删除）。
 * 不打印私钥/签名内容，不写入仓库 public/ 或 data/。
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ARCHES = ['linux-amd64', 'linux-arm64'];

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function createUpgradeAssets({ version, withSignature = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-upgrade-'));
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  const installScript = Buffer.from('#!/bin/sh\necho install\n');
  const binaries = {
    'linux-amd64': Buffer.from(`R2-T-H-agent-amd64-${version}`),
    'linux-arm64': Buffer.from(`R2-T-H-agent-arm64-${version}`),
  };
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const facts = {};
  for (const arch of ARCHES) {
    const file = path.join(dir, arch);
    fs.writeFileSync(file, binaries[arch], { mode: 0o755 });
    const signature = sign(null, binaries[arch], privateKey).toString('base64');
    facts[arch] = { sha256: sha256(binaries[arch]), signature };
    if (withSignature && arch === 'linux-amd64') {
      fs.writeFileSync(path.join(dir, `${arch}.sig`), `${signature}\n`, { mode: 0o644 });
    }
  }
  if (withSignature) {
    const armSignature = facts['linux-arm64'].signature;
    fs.writeFileSync(path.join(dir, 'linux-arm64.sig'), `${armSignature}\n`, { mode: 0o644 });
  }
  fs.writeFileSync(path.join(dir, 'install.sh'), installScript, { mode: 0o755 });
  const manifest = [
    `${sha256(installScript)}  install.sh`,
    `${facts['linux-amd64'].sha256}  linux-amd64`,
    `${facts['linux-arm64'].sha256}  linux-arm64`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), manifest, { mode: 0o644 });
  return {
    root,
    dir,
    version,
    facts,
    publicKeyBase64: publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-32)
      .toString('base64'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** 把仓库 public/agent/<version> 临时移开，避免真实构建产物抢占查找顺序；返回恢复函数。 */
export function holdPublicAgentVersion(root, version) {
  const versionDir = path.join(root, 'public', 'agent', version);
  if (!fs.existsSync(versionDir)) return () => {};
  const held = `${versionDir}.test-hold-${process.pid}`;
  fs.renameSync(versionDir, held);
  return () => {
    if (fs.existsSync(held)) {
      fs.rmSync(versionDir, { recursive: true, force: true });
      fs.renameSync(held, versionDir);
    }
  };
}
