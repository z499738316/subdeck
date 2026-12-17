import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

interface Frontmatter {
  updated?: string;
  canonical_for?: unknown[];
  [key: string]: unknown;
}

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

const ALLOWED_DOMAINS = ['example.com', 'example.test'];
const ALLOWED_EMAILS = new Set(['godofwar@gow.cc', 'security@example.com', 'conduct@example.com']);
const ALLOWED_IPV4 = [
  /^127\.0\.0\.1$/,
  /^0\.0\.0\.0$/,
  /^192\.0\.2\.\d{1,3}$/,
  /^198\.51\.100\.\d{1,3}$/,
  /^203\.0\.113\.\d{1,3}$/,
];
const BARE_DOMAIN =
  /\b(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:com|org|net|io|test|cn|dev|app|me|local|internal)\b/g;
// 4.1 起应用只从站点根提供：current 文档不得再把 /deck 当成部署/访问前缀。
// 允许“/deck 已移除/返回 404”这类历史说明；这里只拒绝实际使用的资源/访问路径。
const ACTIVE_DECK_PREFIX =
  /\/deck\/(?:assets|js|css|theme-init\.js|index\.html)|https?:\/\/[^\s/]+\/deck(?:[/?#\s`])|(?:served|available|accessible|deployed|hosted|mounted|exposed|open|visit|access)[^.\n]{0,30}\/deck(?![\w/])/i;

function assertNoActiveDeckPrefix(text: string, source: string) {
  const match = ACTIVE_DECK_PREFIX.exec(text);
  assert.equal(match, null, `${source}: 不得再使用 /deck 部署前缀（${match?.[0] || ''}）`);
}

function parseFrontmatter(text: string) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const data: Frontmatter = {};
  for (const raw of match[1].split('\n')) {
    const kv = raw.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    const value = kv[2].trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      data[kv[1]] = value
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      data[kv[1]] = value.replace(/^["']|["']$/g, '');
    }
  }
  return data;
}

function englishDocFiles() {
  const dir = path.join(ROOT, 'docs/en');
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/en/${name}`)
    .sort();
}

function assertAllowedHost(host: string, source: string) {
  const lower = host.toLowerCase();
  if (ALLOWED_DOMAINS.some((domain) => lower === domain || lower.endsWith(`.${domain}`))) return;
  if (lower === 'github.com' || lower === 'ghcr.io' || lower === 'localhost') return;
  // keyless 签名验证命令中的 GitHub Actions OIDC issuer（固定公开主机，见 docs/en/deployment.md）
  if (lower === 'token.actions.githubusercontent.com') return;
  if (lower === 'unix' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1') return;
  assert.fail(`${source}: unexpected host ${host}`);
}

function scanText(text: string, source: string) {
  const withoutUrls = text.replace(/\bhttps?:\/\/[^\s)`"'<>]+/g, (raw) => {
    const trimmed = raw.replace(/[.,;:]+$/, '');
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      if (
        /^https:\/\/github\[\.\]com\/z499738316\/subdeck\/\[\.\]github\/workflows\/docker-publish\[\.\]yml@/.test(
          trimmed,
        )
      ) {
        return '';
      }
      assert.fail(`${source}: invalid URL shape`);
    }
    assertAllowedHost(url.hostname, source);
    if (url.hostname === 'github.com') {
      assert.ok(
        url.pathname.startsWith('/z499738316/subdeck') ||
          url.pathname.startsWith('/sub-store-org/Sub-Store'),
        `${source}: unexpected repository path`,
      );
    }
    if (url.hostname === 'ghcr.io') {
      assert.ok(
        url.pathname.startsWith('/godofwar/subdeck'),
        `${source}: unexpected registry path`,
      );
    }
    return '';
  });
  for (const match of withoutUrls.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    assert.ok(ALLOWED_EMAILS.has(match[0]), `${source}: unexpected email ${match[0]}`);
  }
  for (const match of withoutUrls.matchAll(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g)) {
    assert.ok(
      ALLOWED_IPV4.some((pattern) => pattern.test(match[0])),
      `${source}: unexpected IP`,
    );
  }
  for (const match of withoutUrls.matchAll(BARE_DOMAIN)) {
    const domain = match[0].toLowerCase();
    assertAllowedHost(domain, source);
    if (domain === 'github.com') {
      const tail = withoutUrls.slice(match.index, match.index + 80);
      assert.ok(tail.includes('github.com/z499738316/subdeck'), `${source}: unexpected repo path`);
    }
    if (domain === 'ghcr.io') {
      const tail = withoutUrls.slice(match.index, match.index + 80);
      assert.ok(tail.includes('ghcr.io/godofwar/subdeck'), `${source}: unexpected registry path`);
    }
  }
}

test('README.en.md covers the required sections', () => {
  const text = read('README.en.md');
  for (const section of [
    'Overview',
    'Features',
    'Quick start',
    'Environment',
    'Public endpoints',
    'Documentation',
    'License',
  ]) {
    assert.match(text, new RegExp(`^## ${section}$`, 'm'), `missing section: ${section}`);
  }
});

test('English documents have valid, unique frontmatter', () => {
  const topics = new Map();
  for (const file of englishDocFiles()) {
    const data = parseFrontmatter(read(file));
    assert.ok(data, `${file}: missing frontmatter`);
    for (const key of ['status', 'owner', 'updated', 'canonical_for', 'supersedes']) {
      assert.ok(data[key] !== undefined, `${file}: missing ${key}`);
    }
    assert.equal(data.status, 'current', `${file}: status must be current`);
    assert.equal(data.owner, 'dev', `${file}: owner must be dev`);
    assert.ok(typeof data.updated === 'string', `${file}: missing updated`);
    assert.match(data.updated, /^\d{4}-\d{2}-\d{2}$/, `${file}: invalid updated date`);
    assert.ok(Array.isArray(data.canonical_for) && data.canonical_for.length > 0);
    assert.ok(Array.isArray(data.supersedes));
    for (const topic of data.canonical_for) {
      assert.ok(!topics.has(topic), `${file}: duplicate canonical_for ${topic}`);
      topics.set(topic, file);
    }
  }
  assert.ok(topics.has('en-deployment'));
  assert.ok(topics.has('en-security'));
});

test('README version matches package.json', () => {
  const pkg = JSON.parse(read('package.json'));
  const text = read('README.en.md');
  assert.match(text, new RegExp(`Current version: \\*\\*${pkg.version}\\*\\*`));
});

test('English docs state the frozen runtime facts', () => {
  const readme = read('README.en.md');
  const deployment = read('docs/en/deployment.md');
  const security = read('docs/en/security.md');
  assert.match(readme, /26\.13/);
  assert.match(deployment, /26\.13/);
  assert.match(readme, /DATA_DIR/);
  assert.match(deployment, /DATA_DIR/);
  assert.match(readme, /\/api\/v1/);
  assert.match(deployment, /\/api\/v1/);
  assert.match(deployment, /site root/i);
  for (const file of ['README.en.md', ...englishDocFiles()]) {
    assertNoActiveDeckPrefix(read(file), file);
  }
  assert.match(readme, /AGPL-3\.0-only/);
  assert.match(security, /AGPL-3\.0-only/);
  assert.match(readme, /secret\.key/);
  assert.match(deployment, /secret\.key/);
  assert.match(security, /secret\.key/);
  assert.match(readme, /Simplified Chinese/);
});

test('English security and deployment docs match current auth and image facts', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  const [major, minor] = pkg.version.split('.');
  const security = read('docs/en/security.md');
  const deployment = read('docs/en/deployment.md');

  assert.match(security, /TOTP/);
  assert.match(security, /2FA/);
  assert.match(security, /persisted in SQLite \(`auth_sessions`\)/);
  assert.match(security, /Restarting the process does not invalidate sessions/);
  assert.match(security, /auth_sessions/);
  assert.match(security, /SQLite/);
  assert.match(security, /fail closed/i);
  assert.match(security, /recovery codes/i);
  assert.match(security, /two_factor_unavailable/);
  assert.doesNotMatch(security, /No MFA/i, 'security.md 不得再声明 No MFA');
  assert.doesNotMatch(
    security,
    /Session state is in process memory/i,
    'security.md 不得再声明会话在进程内存',
  );
  assert.match(
    security,
    new RegExp(`current ${major}\\.${minor}\\.x line`),
    'security.md 支持版本应跟随 package.json 的 major.minor',
  );
  assert.doesNotMatch(security, /4\.20\.x/, 'security.md 仍残留 4.20.x');

  const versionPattern = pkg.version.replaceAll('.', '\\.');
  assert.match(
    deployment,
    new RegExp(`Docker Hub \`z499738316/subdeck\` \\(\`${versionPattern}\` / \`latest\`\\)`),
    'deployment.md 镜像版本应与 package.json 一致',
  );
  assert.doesNotMatch(deployment, /4\.20\.0/, 'deployment.md 仍残留 4.20.0');
  assert.match(read('README.md'), new RegExp(`（\`${versionPattern}\` / \`latest\`）`));
  assert.doesNotMatch(read('README.md'), /（`4\.20\.0`/);
});

test('screenshots exist and are valid PNG files', () => {
  const names = ['resources', 'aggregates', 'editor', 'settings', 'ai', 'mobile'];
  for (const name of names) {
    const file = `docs/screenshots/${name}.png`;
    assert.ok(exists(file), `${file}: missing`);
    const buffer = fs.readFileSync(path.join(ROOT, file));
    assert.ok(buffer.length > 0, `${file}: empty`);
    assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file}: not PNG`);
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    assert.ok(width > 0 && height > 0, `${file}: invalid dimensions`);
    if (name === 'mobile') assert.equal(width, 390, `${file}: mobile width must be 390`);
  }
});

test('English docs cover secret.key scope, manual snapshot export and AI model/endpoint counts', () => {
  const readme = read('README.en.md');
  const deployment = read('docs/en/deployment.md');
  const security = read('docs/en/security.md');
  assert.match(readme, /does not generate `secret\.key` automatically/);
  assert.match(readme, /subscription access tokens/);
  assert.match(
    readme,
    /8 model types \(chat, embedding, rerank, TTS, ASR, image, video and moderation\)/,
  );
  assert.match(readme, /11 built-in endpoint\/protocol presets/);
  assert.match(
    deployment,
    /`data\/secret\.key` is not created automatically on first initialization/,
  );
  assert.doesNotMatch(deployment, /is created on first initialization/);
  assert.match(deployment, /AI model upstream keys/);
  assert.match(deployment, /off-site backup WebDAV credentials/);
  assert.match(deployment, /manual online snapshot download/);
  assert.match(
    deployment,
    /does not offer browsing, downloading, deleting, renaming, restoring or decrypting automated backup packages/,
  );
  assert.match(security, /32-byte AES-256-GCM key/);
  assert.match(security, /Aggregate and MCP aggregate version snapshots are redacted plaintext/);
  assert.match(security, /does not create `secret\.key` automatically/);
});

test('English docs do not contain real domains, emails or IPs', () => {
  for (const file of ['README.en.md', ...englishDocFiles()]) {
    scanText(read(file), file);
  }
});
