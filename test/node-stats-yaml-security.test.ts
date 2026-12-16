/*
 * W2-3 受限 YAML 保留分支的资源上限与原型/重复键安全测试：
 * 危险键（__proto__/constructor/prototype）与映射重复键 parse_failed、
 * 5 MiB 输入上限、深嵌套、别名/标签/合并键/多文档/块标量拒绝，且无原型污染。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_YAML_INPUT_BYTES,
  NodeStatsParseError,
  parseYamlProxies,
} from '../src/modules/b3b/aggregates/node-stats/parse-yaml.js';

async function rejectsYaml(text: string, message: RegExp = /./): Promise<void> {
  await assert.rejects(
    () => parseYamlProxies(text),
    (err: unknown) =>
      err instanceof NodeStatsParseError &&
      err.code === 'parse_failed' &&
      message.test(String((err as Error).message)),
    text.slice(0, 80),
  );
}

test('危险键与重复键：块式/流式均拒绝，且不污染 Object.prototype', async () => {
  const cases = [
    'proxies:\n  - type: ss\n    __proto__:\n      polluted: true\n',
    'proxies: [{type: ss, __proto__: {polluted: true}}]\n',
    'proxies: [{type: ss, "constructor": {polluted: true}}]\n',
    'proxies: [{type: ss, prototype: {polluted: true}}]\n',
    'proxies:\n  - type: ss\n    type: vmess\n',
    'proxies: [{type: ss, type: vmess}]\n',
    'proxies:\n  - type: ss\n    ws-opts:\n      path: /a\n      path: /b\n',
  ];
  for (const text of cases) await rejectsYaml(text, /非法键名|映射键重复/);
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
  const ok = await parseYamlProxies(
    'proxies:\n  - type: ss\n    name: ok\n    ws-opts: {path: /a}\n',
  );
  assert.equal(ok.length, 1);
  assert.equal((ok[0] as Record<string, unknown>).type, 'ss');
});

test('输入规模上限：超过 5 MiB 立即 parse_failed；上限内正常解析', async () => {
  const oversized = `proxies:\n${' '.repeat(MAX_YAML_INPUT_BYTES)}`;
  assert.ok(Buffer.byteLength(oversized, 'utf8') > MAX_YAML_INPUT_BYTES);
  await rejectsYaml(oversized, /输入过大/);
  const atLimit = `proxies: [{type: ss, name: "ok"}]${'\n'}`;
  const parsed = await parseYamlProxies(atLimit);
  assert.equal(parsed.length, 1);
});

test('深嵌套：流式与块式超过 32 层一律 parse_failed', async () => {
  let nested = '{type: ss}';
  for (let index = 0; index < 40; index += 1) nested = `{a: ${nested}}`;
  await rejectsYaml(`proxies: [${nested}]\n`, /嵌套过深|流式映射分隔符异常/);

  const lines = ['proxies:', '  - type: ss', '    a:'];
  let indent = 6;
  for (let index = 0; index < 40; index += 1) {
    lines.push(`${' '.repeat(indent)}a:`);
    indent += 2;
  }
  lines.push(`${' '.repeat(indent)}end: 1`);
  await rejectsYaml(lines.join('\n'), /嵌套过深|缩进异常/);
});

test('别名炸弹/标签/合并键/多文档/块标量/制表符：不支持语法失败关闭', async () => {
  const cases: Array<[string, RegExp]> = [
    ['proxies: &p [{type: ss}]\n', /锚点\/别名/],
    ['proxies: [{type: ss, x: *p}]\n', /不支持的流式标量/],
    ['proxies: [{type: ss, x: !!js/function "() => 1"}]\n', /不支持的流式标量|标签/],
    ['proxies:\n  - type: ss\n    <<: {type: vmess}\n', /合并键/],
    ['---\nproxies: []\n...\n', /多文档/],
    ['proxies:\n  - type: ss\n    name: |\n      multi\n', /块标量/],
    ['proxies:\n\t- type: ss\n', /制表符缩进/],
  ];
  for (const [text, message] of cases) await rejectsYaml(text, message);
});
