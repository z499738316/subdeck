/*
 * 工具链版本单一来源契约（W2-4）：
 * - `.node-version` 是本地/CI 的 Node 版本唯一来源，workflow 全部通过 node-version-file 引用；
 * - Dockerfile 所有 node 阶段使用同一 `<source>-alpine@sha256:<digest>`；
 * - package.json engines.node 是同主版本、不高于来源的最低支持版本；
 * - THIRD_PARTY_NOTICES.md 的 Node 镜像行与唯一来源/Dockerfile digest 一致。
 * 纯函数校验可对任意不一致输入失败（负向自证）；真实仓库必须零错误。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WORKFLOW_FILES = [
  'ci.yml',
  'e2e.yml',
  'codeql.yml',
  'dependency-review.yml',
  'docker-build.yml',
  'docker-publish.yml',
  'dependabot-notices.yml',
];

interface NodeConsistencyInput {
  source: string;
  workflows: Record<string, string>;
  dockerfile: string;
  enginesNode: string;
  notices: string;
}

interface NodePin {
  tag: string;
  digest: string;
}

function parseVersion(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(left: [number, number, number], right: [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function checkWorkflows(workflows: Record<string, string>, errors: string[]): void {
  for (const [name, text] of Object.entries(workflows)) {
    const setupCount = [...text.matchAll(/uses:\s*actions\/setup-node@/g)].length;
    const fileRefs = [...text.matchAll(/node-version-file:\s*['"]?\.node-version['"]?/g)];
    if (fileRefs.length !== setupCount) {
      errors.push(`workflow ${name}: setup-node 必须全部引用 .node-version`);
    }
    if (/^\s*node-version\s*:/m.test(text)) {
      errors.push(`workflow ${name}: 不得硬编码 node-version`);
    }
    for (const match of text.matchAll(/node-version-file:\s*['"]?([^'"\s]+)['"]?/g)) {
      if (match[1] !== '.node-version') {
        errors.push(`workflow ${name}: node-version-file 必须指向 .node-version`);
      }
    }
  }
}

function extractNodePins(dockerfile: string, errors: string[]): NodePin[] {
  const pins: NodePin[] = [];
  for (const line of dockerfile.split('\n')) {
    if (!line.startsWith('FROM ')) continue;
    if (!line.includes('node:')) continue;
    const match =
      /^FROM (?:--platform=\$BUILDPLATFORM )?node:([^@\s]+)@sha256:([0-9a-f]{64})(?: AS [a-z]+)?$/.exec(
        line,
      );
    if (!match) {
      errors.push(`Dockerfile: node 阶段必须固定 tag@sha256:<64 hex>：${line}`);
      continue;
    }
    pins.push({ tag: match[1], digest: match[2] });
  }
  if (pins.length === 0) errors.push('Dockerfile: 缺少 node 基础镜像阶段');
  return pins;
}

function checkDockerfile(dockerfile: string, source: string, errors: string[]): NodePin[] {
  const pins = extractNodePins(dockerfile, errors);
  const expectedTag = `${source}-alpine`;
  for (const pin of pins) {
    if (pin.tag !== expectedTag) {
      errors.push(`Dockerfile: node tag ${pin.tag} 与 .node-version ${source} 不一致`);
    }
  }
  if (pins.length > 0 && pins.some((pin) => pin.digest !== pins[0].digest)) {
    errors.push('Dockerfile: 多个 node 阶段 digest 不一致');
  }
  return pins;
}

function checkEngines(enginesNode: string, source: string, errors: string[]): void {
  const match = /^>=(\d+\.\d+\.\d+)$/.exec(enginesNode.trim());
  if (!match) {
    errors.push(`package.json engines.node 必须为 >=x.y.z 下限：${enginesNode}`);
    return;
  }
  const minimum = parseVersion(match[1]);
  const actual = parseVersion(source);
  if (!minimum || !actual) return;
  if (minimum[0] !== actual[0])
    errors.push('package.json engines.node 主版本与 .node-version 不一致');
  if (compareVersion(minimum, actual) > 0) {
    errors.push('package.json engines.node 下限高于 .node-version 来源版本');
  }
}

function checkNotices(notices: string, source: string, pins: NodePin[], errors: string[]): void {
  const match =
    /^- 使用方式：Docker 镜像基于官方 `node:([^`]+)` 构建（索引 digest `sha256:([0-9a-f]{64})`），未修改 Node\.js 运行时。$/m.exec(
      notices,
    );
  if (!match) {
    errors.push('THIRD_PARTY_NOTICES.md: 缺少 Node 镜像使用方式声明');
    return;
  }
  const [, tag, digest] = match;
  const expectedTag = `${source}-alpine`;
  if (tag !== expectedTag) errors.push('THIRD_PARTY_NOTICES.md: Node tag 与 .node-version 不一致');
  if (pins.length > 0 && digest !== pins[0].digest) {
    errors.push('THIRD_PARTY_NOTICES.md: Node digest 与 Dockerfile 不一致');
  }
}

function validateNodeConsistency(input: NodeConsistencyInput): string[] {
  const errors: string[] = [];
  if (!parseVersion(input.source.trim())) {
    errors.push('.node-version 必须为 x.y.z 格式');
    return errors;
  }
  const source = input.source.trim();
  checkWorkflows(input.workflows, errors);
  const pins = checkDockerfile(input.dockerfile, source, errors);
  checkEngines(input.enginesNode, source, errors);
  checkNotices(input.notices, source, pins, errors);
  return errors;
}

function currentInput(): NodeConsistencyInput {
  const pkg = JSON.parse(read('package.json')) as { engines?: { node?: string } };
  return {
    source: read('.node-version'),
    workflows: Object.fromEntries(
      WORKFLOW_FILES.map((name) => [name, read(`.github/workflows/${name}`)]),
    ),
    dockerfile: read('Dockerfile'),
    enginesNode: String(pkg.engines?.node ?? ''),
    notices: read('THIRD_PARTY_NOTICES.md'),
  };
}

test('真实仓库：.node-version 单一来源与 workflow/Dockerfile/engines/通知一致', () => {
  const input = currentInput();
  assert.match(input.source, /^\d+\.\d+\.\d+\n$/);
  assert.deepEqual(validateNodeConsistency(input), []);
});

test('负向：workflow 硬编码或引用错误版本文件必须失败', () => {
  const base = currentInput();
  const hardcoded = validateNodeConsistency({
    ...base,
    workflows: {
      ...base.workflows,
      'ci.yml': base.workflows['ci.yml'].replace(
        "node-version-file: '.node-version'",
        "node-version: '26.13.0'",
      ),
    },
  });
  assert.ok(hardcoded.some((item) => item.includes('ci.yml')));
  const wrongFile = validateNodeConsistency({
    ...base,
    workflows: {
      ...base.workflows,
      'e2e.yml': base.workflows['e2e.yml'].replace('.node-version', '.nvmrc'),
    },
  });
  assert.ok(wrongFile.some((item) => item.includes('e2e.yml')));
});

test('负向：Dockerfile tag/digest/浮动 tag 与通知不一致必须失败', () => {
  const base = currentInput();
  const tag = validateNodeConsistency({
    ...base,
    dockerfile: base.dockerfile.replace(/node:26\.15\.0-alpine/g, 'node:26.13.0-alpine'),
  });
  assert.ok(tag.some((item) => item.includes('Dockerfile') && item.includes('tag')));
  const digest = validateNodeConsistency({
    ...base,
    dockerfile: base.dockerfile.replace(/@sha256:([0-9a-f]{64})/, `@sha256:${'0'.repeat(64)}`),
  });
  assert.ok(digest.some((item) => item.includes('digest')));
  const floating = validateNodeConsistency({
    ...base,
    dockerfile: base.dockerfile.replace(
      /^FROM node:26\.15\.0-alpine@sha256:[0-9a-f]{64} AS substore$/m,
      'FROM node:26-alpine AS substore',
    ),
  });
  assert.ok(floating.some((item) => item.includes('固定 tag@sha256')));
  const notices = validateNodeConsistency({
    ...base,
    notices: base.notices.replace(/node:26\.15\.0-alpine/, 'node:26.13.0-alpine'),
  });
  assert.ok(notices.some((item) => item.includes('THIRD_PARTY_NOTICES') && item.includes('tag')));
});

test('负向：engines 下限缺格式、跨主版本、高于来源必须失败', () => {
  const base = currentInput();
  for (const enginesNode of ['26.13.0', '>=25.0.0', '>=27.0.0', '>=26.99.0']) {
    const errors = validateNodeConsistency({ ...base, enginesNode });
    assert.ok(errors.length > 0, enginesNode);
    assert.ok(
      errors.some((item) => item.includes('engines.node')),
      enginesNode,
    );
  }
  const badSource = validateNodeConsistency({ ...base, source: '26.15' });
  assert.ok(badSource.some((item) => item.includes('.node-version')));
});
