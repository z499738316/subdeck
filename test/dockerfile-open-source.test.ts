import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadManifest } from '../scripts/public-check.ts';

/*
 * B8 开源交付契约：OCI 元数据、许可证落盘、签名私钥边界、entrypoint 路径
 * 防护、Compose 只运行本地/已发布镜像，以及构建上下文的敏感目录排除。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const dockerfile = read('Dockerfile');
// 内部工具目录名来自公开清单的排除规则，公开测试不写死内部目录名。
const manifest = loadManifest();
assert.ok(manifest.exclude, '公开清单必须包含 exclude 规则');
const internalRule = manifest.exclude.find(
  (entry) => entry.reason?.includes('内部 AI 流水线') === true,
);
assert.ok(internalRule, '公开清单必须包含内部 AI 流水线排除规则');
const internalDir = internalRule.pattern.replace(/\/\*\*$/, '');

function stageOf(text: string, name: string) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) =>
    new RegExp(`^FROM\\s+.*\\s+AS\\s+${name}\\s*$`).test(line),
  );
  assert.ok(start >= 0, `Dockerfile 缺少 AS ${name} 阶段`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('FROM '));
  return [lines[start], ...(end >= 0 ? rest.slice(0, end) : rest)].join('\n');
}

function runtimeStage(text: string) {
  const index = text.lastIndexOf('\nFROM ');
  assert.ok(index >= 0, 'Dockerfile 缺少运行阶段');
  return text.slice(index + 1);
}

function effectiveLines(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

test('运行阶段六个 OCI 标签，版本/修订只来自构建参数', () => {
  const runtime = runtimeStage(dockerfile);
  assert.match(runtime, /^ARG VERSION=\s*$/m);
  assert.match(runtime, /^ARG REVISION=\s*$/m);
  const labels = [
    'org.opencontainers.image.title="Sub-Deck"',
    'org.opencontainers.image.description=',
    'org.opencontainers.image.source="https://github.com/z499738316/subdeck"',
    'org.opencontainers.image.licenses="AGPL-3.0-only"',
    'org.opencontainers.image.version="${VERSION}"',
    'org.opencontainers.image.revision="${REVISION}"',
  ];
  for (const label of labels) {
    assert.ok(runtime.includes(label), `缺少 OCI 标签：${label}`);
  }
  assert.doesNotMatch(runtime, /org\.opencontainers\.image\.version="[0-9]/, '版本不得写死');
});

test('基础镜像按 digest 固定，禁止浮动 tag', () => {
  const froms = dockerfile.split('\n').filter((line) => line.startsWith('FROM '));
  assert.equal(froms.length, 7, '构建阶段数量应为 7（新增 backend 构建阶段）');
  for (const line of froms) {
    assert.match(line, /@sha256:[0-9a-f]{64}(?: AS [a-z]+)?$/, `基础镜像必须固定 digest：${line}`);
  }
  const nodeVersion = read('.node-version').trim();
  const nodeTag = `${nodeVersion.replaceAll('.', '\\.')}-alpine`;
  assert.match(
    dockerfile,
    new RegExp(`^FROM node:${nodeTag}@sha256:[0-9a-f]{64} AS substore$`, 'm'),
  );
  assert.match(
    dockerfile,
    new RegExp(`^FROM node:${nodeTag}@sha256:[0-9a-f]{64} AS backend$`, 'm'),
  );
  assert.match(
    dockerfile,
    /^FROM victoriametrics\/victoria-metrics:v1\.158\.0@sha256:[0-9a-f]{64} AS vm$/m,
  );
});

test('许可证/第三方声明整目录进镜像，Sub-Store 许可构建时下载并校验 SHA-256', () => {
  const runtime = runtimeStage(dockerfile);
  assert.match(runtime, /^COPY licenses\/ \.\/licenses\/$/m);
  assert.match(runtime, /^COPY THIRD_PARTY_NOTICES\.md \.\/licenses\/THIRD_PARTY_NOTICES\.md$/m);
  assert.match(runtime, /^COPY LICENSE \.\/licenses\/Sub-Deck-AGPL-3\.0\.txt$/m);
  assert.match(
    runtime,
    /^COPY --from=substore \/Sub-Store-LICENSE \.\/licenses\/Sub-Store-AGPL-3\.0\.txt$/m,
  );

  const substore = stageOf(dockerfile, 'substore');
  assert.match(substore, /^ARG SUBSTORE_LICENSE_SHA256=[0-9a-f]{64}$/m);
  assert.match(
    substore,
    /echo "\$\{SUBSTORE_LICENSE_SHA256\} {2}\/Sub-Store-LICENSE" \| sha256sum -c -/,
    'Sub-Store 许可必须校验 SHA-256',
  );
  assert.match(
    substore,
    /https:\/\/raw\.githubusercontent\.com\/sub-store-org\/Sub-Store\/\$\{SUBSTORE_VERSION\}\/LICENSE/,
  );
});

test('运行镜像不包含签名私钥/密钥材料，私钥只经 BuildKit secret 进入 agent 阶段', () => {
  const runtime = runtimeStage(dockerfile);
  assert.doesNotMatch(runtime, /agent_signing_key/);
  assert.doesNotMatch(runtime, /^COPY[^\n]*(?:\.pem|\.key)\b/m);
  assert.doesNotMatch(runtime, /^COPY[^\n]*agent\/upgrade_trust\.go/m);

  const effective = effectiveLines(dockerfile);
  assert.ok(!effective.some((line) => /^ARG\s+AGENT_SIGNING_KEY\b/.test(line)), '不得有 ARG 私钥');
  assert.ok(
    !effective.some((line) => /^ENV\s+.*AGENT_SIGNING_KEY\b/.test(line)),
    '不得有 ENV 私钥',
  );
  assert.ok(!effective.some((line) => /^COPY\s+.*agent_signing_key/.test(line)), '不得 COPY 私钥');
  assert.ok(
    effective.some((line) =>
      /^RUN --mount=type=secret,id=agent_signing_key,required=true \\$/.test(line),
    ),
    'agent 阶段必须保持 BuildKit secret 挂载',
  );
  assert.match(read('scripts/build-agent.ts'), /签名私钥必须位于仓库外/);

  const header = dockerfile
    .split('\n')
    .filter((line) => line.startsWith('#'))
    .join('\n');
  assert.match(header, /AGENT_TEST_BUILD=1/, '文件头说明测试签名路径');
  assert.match(header, /AGENT_TEST_PUBLIC_KEY_B64/);
  assert.match(header, /\/run\/secrets\/agent_signing_key/, '文件头说明官方签名路径');
  assert.match(header, /BUILDPLATFORM/, '文件头说明 buildx 平台限制');
});

test('entrypoint root 分支先校验允许根，再对白名单路径执行 mkdir/chown/rm', () => {
  const entrypoint = read('docker-entrypoint.sh');
  assert.match(entrypoint, /必须是绝对路径/);
  assert.match(entrypoint, /不能是根目录/);
  assert.match(entrypoint, /不能以 \/ 结尾/);
  assert.match(entrypoint, /不能包含 \. 或 \.\. 路径段/);
  assert.match(entrypoint, /DATA_DIR 不在允许根下/);
  assert.match(entrypoint, /DATA_DIR 真实路径不在允许根下/);
  assert.match(entrypoint, /PROXY_SOCKET 目录不在允许根下/);
  assert.match(entrypoint, /PROXY_SOCKET 不能位于 DATA_DIR 下/);
  assert.match(entrypoint, /PROXY_SOCKET 文件名只允许/);
  assert.match(entrypoint, /SUB_DECK_DATA_ROOTS:-\/data/);
  assert.match(entrypoint, /SUB_DECK_PROXY_SOCKET_DIRS:-\/run\/subdeck-proxy/);
  assert.match(entrypoint, /realpath "\$data_dir"/);
  assert.match(entrypoint, /check_creation_ancestor "\$data_dir"/);
  const ancestorCheck = entrypoint.indexOf('check_creation_ancestor "$data_dir"');
  const mkdirData = entrypoint.indexOf('mkdir -p "$data_dir"');
  const realpathData = entrypoint.indexOf('realpath "$data_dir"');
  assert.ok(ancestorCheck >= 0 && ancestorCheck < mkdirData, '必须先校验父路径再 mkdir');
  assert.ok(mkdirData >= 0 && mkdirData < realpathData, 'mkdir 后必须对真实路径复查');
  assert.match(entrypoint, /chown -R node:node "\$resolved_data"/);
  assert.match(entrypoint, /rm -f "\$resolved_socket_dir\/\$socket_base"/);
  assert.doesNotMatch(entrypoint, /chown -R node:node "\$data_dir"/);
  assert.doesNotMatch(entrypoint, /rm -f "\$proxy_socket"/);
  assert.match(entrypoint, /exec su-exec node \/usr\/local\/bin\/subdeck-vm-start "\$@"/);
  assert.match(entrypoint, /^exec \/usr\/local\/bin\/subdeck-vm-start "\$@"$/m);
  assert.doesNotMatch(entrypoint, /set -x|\beval\b|sh -c/);

  const syntax = spawnSync('sh', ['-n', path.join(root, 'docker-entrypoint.sh')], {
    encoding: 'utf8',
  });
  assert.equal(syntax.status, 0, syntax.stderr);
});

function runEntrypoint(env: Record<string, string>) {
  return spawnSync('sh', [path.join(root, 'docker-entrypoint.sh')], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function makeEntrypointRoots() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-entrypoint-'));
  const dataRoot = path.join(tmp, 'data-root');
  const socketRoot = path.join(tmp, 'socket-root');
  fs.mkdirSync(dataRoot);
  fs.mkdirSync(socketRoot);
  return { tmp, dataRoot, socketRoot };
}

test(
  'entrypoint 拒绝根等价路径、非白名单根与非法 socket 路径',
  { skip: typeof process.getuid !== 'function' || process.getuid() !== 0 },
  () => {
    const { tmp, dataRoot, socketRoot } = makeEntrypointRoots();
    const roots = {
      SUB_DECK_DATA_ROOTS: dataRoot,
      SUB_DECK_PROXY_SOCKET_DIRS: socketRoot,
    };
    const cases = [
      [{ DATA_DIR: 'relative-data', PROXY_SOCKET: '' }, /DATA_DIR 必须是绝对路径/],
      [{ DATA_DIR: '/', PROXY_SOCKET: '' }, /DATA_DIR 不能是根目录/],
      [{ DATA_DIR: `${dataRoot}/./data`, PROXY_SOCKET: '' }, /DATA_DIR 不能包含 \. 或 \.\./],
      [{ DATA_DIR: '/etc', PROXY_SOCKET: '' }, /DATA_DIR 不在允许根下/],
      [{ DATA_DIR: path.join(tmp, 'outside'), PROXY_SOCKET: '' }, /DATA_DIR 不在允许根下/],
      [
        { DATA_DIR: path.join(dataRoot, 'data'), PROXY_SOCKET: 'relative.sock' },
        /PROXY_SOCKET 必须是绝对路径/,
      ],
      [
        { DATA_DIR: path.join(dataRoot, 'data'), PROXY_SOCKET: `${socketRoot}/subdeck.sock/` },
        /PROXY_SOCKET 不能以 \/ 结尾/,
      ],
      [
        { DATA_DIR: path.join(dataRoot, 'data'), PROXY_SOCKET: `${socketRoot}/../etc/passwd` },
        /PROXY_SOCKET 不能包含 \. 或 \.\./,
      ],
      [
        { DATA_DIR: path.join(dataRoot, 'data'), PROXY_SOCKET: '/etc/passwd' },
        /PROXY_SOCKET 目录不在允许根下/,
      ],
    ] as Array<[Record<string, string>, RegExp]>;
    try {
      for (const [env, expected] of cases) {
        const result = runEntrypoint({ ...roots, ...env });
        assert.equal(result.status, 1, JSON.stringify(env));
        assert.match(result.stderr, expected);
      }
      const badRoots = runEntrypoint({ DATA_DIR: dataRoot, SUB_DECK_DATA_ROOTS: 'relative' });
      assert.equal(badRoots.status, 1);
      assert.match(badRoots.stderr, /SUB_DECK_DATA_ROOTS 必须是绝对路径/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test(
  'entrypoint 拒绝 DATA_DIR 内 socket 与解析后逃出允许根的符号链接',
  { skip: typeof process.getuid !== 'function' || process.getuid() !== 0 },
  () => {
    const { tmp, dataRoot, socketRoot } = makeEntrypointRoots();
    const roots = {
      SUB_DECK_DATA_ROOTS: dataRoot,
      SUB_DECK_PROXY_SOCKET_DIRS: socketRoot,
    };
    try {
      const inside = runEntrypoint({
        ...roots,
        DATA_DIR: dataRoot,
        PROXY_SOCKET: `${dataRoot}/subdeck.db`,
        SUB_DECK_PROXY_SOCKET_DIRS: dataRoot,
      });
      assert.equal(inside.status, 1);
      assert.match(inside.stderr, /PROXY_SOCKET 不能位于 DATA_DIR 下/);
      assert.equal(fs.existsSync(path.join(dataRoot, 'data')), false, '校验先于 mkdir/chown');

      fs.symlinkSync('/etc', path.join(dataRoot, 'escape'));
      const escaped = runEntrypoint({ ...roots, DATA_DIR: path.join(dataRoot, 'escape') });
      assert.equal(escaped.status, 1);
      assert.match(escaped.stderr, /DATA_DIR (?:父路径|真实路径)不在允许根下/);

      // 父路径是指向允许根之外的符号链接时，必须在 mkdir 之前失败，不能先在根外建目录。
      const outside = path.join(tmp, 'outside');
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(dataRoot, 'escape-dir'));
      const nested = runEntrypoint({
        ...roots,
        DATA_DIR: path.join(dataRoot, 'escape-dir', 'nested'),
      });
      assert.equal(nested.status, 1);
      assert.match(nested.stderr, /DATA_DIR 父路径不在允许根下/);
      assert.equal(fs.existsSync(path.join(outside, 'nested')), false, '不得在允许根外创建目录');

      fs.symlinkSync(outside, path.join(socketRoot, 'escape-socket'));
      const socketEscape = runEntrypoint({
        ...roots,
        DATA_DIR: path.join(dataRoot, 'data'),
        PROXY_SOCKET: path.join(socketRoot, 'escape-socket', 'subdeck.sock'),
      });
      assert.equal(socketEscape.status, 1);
      assert.match(socketEscape.stderr, /PROXY_SOCKET 父路径不在允许根下/);
      assert.equal(fs.existsSync(path.join(outside, 'subdeck.sock')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test(
  'entrypoint 拒绝解析后为根的允许根与 DATA_DIR（/data -> / 负例）',
  { skip: typeof process.getuid !== 'function' || process.getuid() !== 0 },
  () => {
    const { tmp, dataRoot, socketRoot } = makeEntrypointRoots();
    try {
      // 允许根 /data 是指向 / 的符号链接：解析后为根，必须拒绝且不打印路径值。
      fs.symlinkSync('/', path.join(dataRoot, 'root-link'));
      const rootLink = runEntrypoint({
        SUB_DECK_DATA_ROOTS: path.join(dataRoot, 'root-link'),
        SUB_DECK_PROXY_SOCKET_DIRS: socketRoot,
        DATA_DIR: path.join(dataRoot, 'root-link', 'data'),
      });
      assert.equal(rootLink.status, 1);
      assert.match(rootLink.stderr, /SUB_DECK_DATA_ROOTS 允许根不能解析为根目录/);
      assert.doesNotMatch(rootLink.stderr, new RegExp(dataRoot));

      // DATA_DIR 本身是指向 / 的符号链接：解析后为根，必须拒绝。
      fs.symlinkSync('/', path.join(dataRoot, 'to-root'));
      const targetLink = runEntrypoint({
        SUB_DECK_DATA_ROOTS: dataRoot,
        SUB_DECK_PROXY_SOCKET_DIRS: socketRoot,
        DATA_DIR: path.join(dataRoot, 'to-root'),
      });
      assert.equal(targetLink.status, 1);
      assert.match(targetLink.stderr, /DATA_DIR 真实路径不能是根目录/);
      assert.doesNotMatch(targetLink.stderr, new RegExp(dataRoot));

      // socket 允许根指向 / 同样拒绝，且不触碰任何目录。
      fs.symlinkSync('/', path.join(socketRoot, 'root-link'));
      const socketRootLink = runEntrypoint({
        SUB_DECK_DATA_ROOTS: dataRoot,
        SUB_DECK_PROXY_SOCKET_DIRS: path.join(socketRoot, 'root-link'),
        DATA_DIR: path.join(dataRoot, 'data'),
      });
      assert.equal(socketRootLink.status, 1);
      assert.match(socketRootLink.stderr, /SUB_DECK_PROXY_SOCKET_DIRS 允许根不能解析为根目录/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test(
  'entrypoint 仅在允许根内创建数据目录并清理 socket',
  { skip: typeof process.getuid !== 'function' || process.getuid() !== 0 },
  () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-entrypoint-ok-'));
    const dataRoot = path.join(tmp, 'data-root');
    const socketRoot = path.join(tmp, 'socket-root');
    const dataDir = path.join(dataRoot, 'data');
    const socket = path.join(socketRoot, 'subdeck.sock');
    fs.mkdirSync(socketRoot);
    fs.writeFileSync(socket, '');
    try {
      const result = runEntrypoint({
        DATA_DIR: dataDir,
        PROXY_SOCKET: socket,
        SUB_DECK_DATA_ROOTS: dataRoot,
        SUB_DECK_PROXY_SOCKET_DIRS: socketRoot,
      });
      assert.notEqual(result.status, 0, '宿主机缺少 su-exec/应用二进制，exec 失败属预期');
      assert.equal(fs.existsSync(dataDir), true, '允许根内应创建数据目录');
      assert.equal(fs.existsSync(socket), false, '白名单 socket 应被清理');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test('.dockerignore 排除密钥/内部目录，但保留构建所需许可证与源码', () => {
  const entries = read('.dockerignore')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  for (const pattern of [
    '.git',
    internalDir,
    '.quality/logs',
    '.quality/visual',
    'data',
    'dist',
    '*.tsbuildinfo',
    'substore-data',
    '.testdata',
    'test',
    'e2e',
    'docs',
    'tools',
    'test-results',
    'secret.key',
    '*.pem',
    '*.key',
    '*.crt',
  ]) {
    assert.ok(entries.includes(pattern), `.dockerignore 缺少排除：${pattern}`);
  }
  assert.ok(
    entries.some((entry) => entry === '.env' || entry === '.env*' || entry === '.env.*'),
    '.dockerignore 必须排除 .env* 文件',
  );
  for (const required of [
    'licenses',
    'THIRD_PARTY_NOTICES.md',
    'LICENSE',
    'package.json',
    'package-lock.json',
    '.npmrc',
    'web',
    'agent',
    'scripts',
    'src',
    'docker-entrypoint.sh',
    'docker-vm-start.sh',
  ]) {
    assert.ok(!entries.includes(required), `.dockerignore 不得排除：${required}`);
  }
});

test('Compose 只使用本地/已发布镜像，不含 build、secrets 或生产签名 key', () => {
  const compose = read('docker-compose.yml');
  assert.doesNotMatch(compose, /^\s*build:/m);
  assert.doesNotMatch(compose, /^\s*secrets:/m);
  const effective = effectiveLines(compose).join('\n');
  assert.match(effective, /^image: \$\{SUB_DECK_IMAGE:-sub-deck:latest\}$/m);
  assert.doesNotMatch(effective, /agent_signing_key|AGENT_SIGNING_KEY/);
  assert.doesNotMatch(effective, /SUBSTORE_VERSION|SUBSTORE_BUNDLE_SHA256/);
  for (const pattern of [
    /^ADMIN_PASSWORD: \$\{ADMIN_PASSWORD:-\}$/m,
    /^SUBSTORE_EMBEDDED: ['"]true['"]$/m,
    /^SUBSTORE_EMBED_PORT: ['"]3100['"]$/m,
    /^VM_ENABLED: \$\{VM_ENABLED:-1\}$/m,
    /^PROXY_SOCKET: \$\{PROXY_SOCKET:-\}$/m,
  ]) {
    assert.match(effective, pattern, `Compose 缺少运行配置：${pattern}`);
  }
  assert.match(compose, /^ {4}volumes:\n/m);
  assert.match(compose, /^ {6}- \.\/data:\/data$/m);
  assert.match(compose, /^ {6}- \.\/substore-data:\/data\/substore$/m);
  assert.match(compose, /^ {6}- \.\/proxy:\/run\/subdeck-proxy$/m);
  assert.doesNotMatch(
    effective,
    /^\s*-\s*["']?[^"'\n]*8428[^"'\n]*["']?\s*$/m,
    '不得映射 8428 端口',
  );
  assert.doesNotMatch(effective, /^expose:/m);
  assert.doesNotMatch(effective, /network_mode:\s*host/);
});
