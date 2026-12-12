import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadContractRegistry } from '../scripts/contract/load-registry.mjs';

/*
 * 契约 registry 的 .ts 入口支持（批次 0 AC-04）：
 * - index.ts + 相对 .js 说明符可由 Node 类型剥离 + 解析钩子加载；
 * - 缺少 registry 或遇到不可剥离语法时必须明确失败，不静默跳过。
 */
const roots: string[] = [];
test.after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRoot(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-contract-ts-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

const CONTRACTS = 'src/http/fastify/contracts';

test('index.ts 契约 registry 可通过 .js 说明符加载', async () => {
  const root = makeRoot({
    [`${CONTRACTS}/schemas.ts`]: "export const API_SCHEMAS = { Ping: { type: 'object' } };\n",
    [`${CONTRACTS}/index.ts`]:
      ['import { API_SCHEMAS }', 'from', "'./schemas.js';"].join(' ') +
      "\nexport const API_ROUTES = [{ operationId: 'ping', method: 'GET', path: '/api/v1/ping' }];\n" +
      'export { API_SCHEMAS };\n',
  });
  const registry = await loadContractRegistry(root);
  assert.equal(registry.API_ROUTES.length, 1);
  assert.deepEqual(registry.API_SCHEMAS, { Ping: { type: 'object' } });
});

test('缺少 registry 时明确失败', async () => {
  const root = makeRoot({});
  await assert.rejects(() => loadContractRegistry(root), /缺少契约 registry/);
});

test('不可剥离的 TS 语法明确失败，不静默跳过', async () => {
  const root = makeRoot({
    [`${CONTRACTS}/index.ts`]:
      'export enum Probe { A }\n' +
      'export const API_ROUTES = [];\n' +
      'export const API_SCHEMAS = {};\n',
  });
  await assert.rejects(() => loadContractRegistry(root), /无法加载契约 registry/);
});
