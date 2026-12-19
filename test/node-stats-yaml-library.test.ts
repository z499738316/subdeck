/*
 * DEP-P1 受限 YAML 解析库替换（yaml）兼容与安全边界测试：
 * 旧口径标量/引号/注释/BOM/CRLF、仅投影 proxies、嵌套重复/危险键、
 * 锚点/别名炸弹/标签/合并键/块标量/多文档/制表符、深度 32/33、
 * >5 MiB 上限、解析中 checkpoint 让出/中止/超时、错误不回显正文、无原型污染。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  MAX_PROXIES_ENTRIES,
  MAX_YAML_INPUT_BYTES,
  NodeStatsParseError,
  parseYamlProxies,
} from '../src/modules/b3b/aggregates/node-stats/parse-yaml.js';

type ParsedNode = Record<string, unknown>;
type ProbeResult = {
  code?: string;
  message?: string;
  elapsedMs?: number;
  maxGapMs?: number;
  checkpoints?: number;
  rssMB?: number;
};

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

function manyNodes(count: number): string {
  const lines = ['proxies:'];
  for (let index = 0; index < count; index += 1) {
    lines.push(
      `  - {name: "N${index}", type: ss, server: 192.0.2.1, port: ${index + 1}, password: p}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function flowNested(levels: number): string {
  const body = `${'['.repeat(levels)}0${']'.repeat(levels)}`;
  return `proxies: []\ndeep: ${body}\n`;
}

function blockNested(levels: number): string {
  const lines = ['proxies: []', 'deep:'];
  let indent = 2;
  for (let index = 0; index < levels; index += 1) {
    const last = index === levels - 1;
    lines.push(`${' '.repeat(indent)}k${index}:${last ? ' 1' : ''}`);
    indent += 2;
  }
  return `${lines.join('\n')}\n`;
}

test('兼容旧口径：块式/流式、引号、注释、BOM/CRLF、中文 emoji 与标量语义', async () => {
  const text =
    '\ufeff# 头部注释\r\nproxies:\r\n' +
    '  - name: "🇭🇰 香港 \\"01\\""\r\n' +
    '    type: ss\r\n' +
    '    port: 443\r\n' +
    '    nil: ~\r\n' +
    '    nul: null\r\n' +
    '    yesno: yes\r\n' +
    '    flag: true\r\n' +
    '    off: FALSE\r\n' +
    '    quoted-null: "null"\r\n' +
    '    empty:\r\n' +
    "    single: 'it''s # ok'\r\n" +
    '    inline: "a # b" # 行内注释\r\n' +
    "  - {name: '日本 02 # 不是注释', type: trojan, server: 2001:db8::1, port: '443', u: \"a\\nb\"}\r\n";
  const parsed = await parseYamlProxies(text);
  assert.equal(parsed.length, 2);
  const first = parsed[0] as ParsedNode;
  assert.equal(first.name, '🇭🇰 香港 "01"');
  assert.equal(first.type, 'ss');
  assert.equal(first.port, '443');
  assert.equal(first.nil, null);
  assert.equal(first.nul, null);
  assert.equal(first.yesno, 'yes');
  assert.equal(first.flag, true);
  assert.equal(first.off, false);
  assert.equal(first['quoted-null'], 'null');
  assert.equal(first.empty, null);
  assert.equal(first.single, "it's # ok");
  assert.equal(first.inline, 'a # b');
  const second = parsed[1] as ParsedNode;
  assert.equal(second.name, '日本 02 # 不是注释');
  assert.equal(second.type, 'trojan');
  assert.equal(second.server, '2001:db8::1');
  assert.equal(second.port, '443');
  assert.equal(second.u, 'a\nb');
});

test('仅投影顶层 proxies：其他顶层键与嵌套 proxies 被忽略', async () => {
  const text = [
    'mixed-port: 7890',
    'proxy-groups:',
    '  - {name: "自动", type: select, proxies: ["香港 A"]}',
    'rules: [MATCH,DIRECT]',
    'proxies: [{name: "香港 A", type: ss, server: 192.0.2.1, port: 443, password: p}]',
    'other: {proxies: [{type: ss, name: ignored}]}',
  ].join('\n');
  const parsed = await parseYamlProxies(text);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], {
    name: '香港 A',
    type: 'ss',
    server: '192.0.2.1',
    port: '443',
    password: 'p',
  });
  await rejectsYaml('outer:\n  proxies: []\n', /缺少 proxies/);
  const scalarOk = await parseYamlProxies('proxies: [{type: ss, name: "|", x: a|b, y: ---}]\n');
  assert.deepEqual(scalarOk[0], { type: 'ss', name: '|', x: 'a|b', y: '---' });
});

test('结构边界：顶层/重复 proxies/缺失/非数组/节点非映射/缺 type', async () => {
  await rejectsYaml('', /缺少 proxies/);
  await rejectsYaml('[]\n', /顶层不是映射/);
  await rejectsYaml('- {type: ss}\n', /顶层不是映射/);
  await rejectsYaml('{"proxies": []}\n', /顶层不是映射/);
  await rejectsYaml('proxies: []\nproxies: []\n', /proxies 重复/);
  await rejectsYaml('rules:\n  - DOMAIN,a.example\n', /缺少 proxies/);
  await rejectsYaml('proxies: null\n', /proxies 不是数组/);
  await rejectsYaml('proxies: {}\n', /proxies 不是数组/);
  await rejectsYaml('proxies:\n  name: not-a-list\n', /proxies 不是数组/);
  await rejectsYaml('proxies:\n  - just-a-string\n', /节点不是映射/);
  await rejectsYaml('proxies:\n  - [a, b]\n', /节点不是映射/);
  await rejectsYaml('proxies:\n  -\n', /节点不是映射/);
  await rejectsYaml('proxies:\n  - {name: no-type}\n', /节点缺少 type/);
  await rejectsYaml('proxies:\n  - {type: "   ", name: empty}\n', /节点缺少 type/);
  await rejectsYaml('proxies:\n  - {type: true, name: bool}\n', /节点缺少 type/);
  await rejectsYaml('proxies:\n  - {type: ~, name: nul}\n', /节点缺少 type/);
  assert.deepEqual(await parseYamlProxies('proxies: []\n'), []);
});

test('任意层级危险键/重复键/非标量键拒绝且不污染原型', async () => {
  const cases: Array<[string, RegExp]> = [
    ['__proto__:\n  polluted: true\nproxies: []\n', /非法键名/],
    ['proxies:\n  - type: ss\n    __proto__:\n      polluted: true\n', /非法键名/],
    ['proxies: [{type: ss, constructor: {polluted: true}}]\n', /非法键名/],
    ['proxies: [{type: ss, prototype: {polluted: true}}]\n', /非法键名/],
    ['proxies: [{type: ss, ws-opts: {__proto__: {polluted: true}}}]\n', /非法键名/],
    ['proxies: [{type: ss, ws-opts: {constructor: {polluted: true}}}]\n', /非法键名/],
    ['other:\n  constructor: {polluted: true}\nproxies: []\n', /非法键名/],
    ['proxies: [{[a]: b}]\n', /非法键名/],
    ['proxies: [{"": x}]\n', /非法键名/],
    ['proxies:\n  - type: ss\n    type: vmess\n', /映射键重复/],
    ['proxies: [{type: ss, type: vmess}]\n', /映射键重复/],
    ['proxies:\n  - type: ss\n    ws-opts:\n      path: /a\n      path: /b\n', /映射键重复/],
    ['proxies: [{type: ss, opts: {a: 1, a: 2}}]\n', /映射键重复/],
    ['other: {a: 1, a: 2}\nproxies: []\n', /映射键重复/],
    ['other: 1\nother: 2\nproxies: []\n', /映射键重复/],
  ];
  for (const [text, pattern] of cases) await rejectsYaml(text, pattern);
  assert.equal((Object.prototype as ParsedNode).polluted, undefined);
  const ok = await parseYamlProxies('proxies:\n  - type: ss\n    ws-opts: {path: /ok}\n');
  assert.equal(((ok[0] as ParsedNode)['ws-opts'] as ParsedNode).path, '/ok');
});

test('不支持语法：锚点/别名炸弹/标签/合并键', async () => {
  const cases: Array<[string, RegExp]> = [
    ['proxies: &p [{type: ss}]\n', /锚点\/别名/],
    ['other: &unused 1\nproxies: []\n', /锚点\/别名/],
    ['proxies: *p\n', /锚点\/别名/],
    ['proxies: [{type: ss, x: *p}]\n', /不支持的流式标量/],
    ['a: &a [x, x]\nb: &b [*a, *a]\nc: &c [*b, *b]\nproxies: []\n', /锚点\/别名/],
    ['proxies: !!seq []\n', /标签/],
    ['proxies: !!js/function "() => 1"\n', /标签/],
    ['proxies:\n  - type: !!str ss\n', /标签/],
    ['%TAG !e! tag:example.com,2000:\n---\nproxies: []\n', /标签/],
    ['proxies:\n  - type: ss\n    <<: {type: vmess}\n', /合并键/],
    ["proxies: [{type: ss, '<<': {type: vmess}}]\n", /合并键/],
    ['other: {<<: {a: 1}}\nproxies: []\n', /合并键/],
  ];
  for (const [text, pattern] of cases) await rejectsYaml(text, pattern);
});

test('不支持语法：块标量/多文档/制表符缩进', async () => {
  const cases: Array<[string, RegExp]> = [
    ['proxies:\n  - type: ss\n    name: |\n      multi\n', /块标量/],
    ['proxies:\n  - type: ss\n    name: >\n      folded\n', /块标量/],
    ['other: |\n  text\nproxies: []\n', /块标量/],
    ['---\nproxies: []\n', /多文档/],
    ['proxies: []\n---\nproxies: []\n', /多文档/],
    ['proxies: []\n...\n', /多文档/],
    ['proxies:\n\t- type: ss\n', /制表符缩进/],
    ['proxies:\n  \t- type: ss\n', /制表符缩进/],
    ['\t# comment\nproxies: []\n', /制表符缩进/],
  ];
  for (const [text, pattern] of cases) await rejectsYaml(text, pattern);
});

test('嵌套深度边界：32 层通过、33 层拒绝（块式与流式）', async () => {
  assert.deepEqual(await parseYamlProxies(flowNested(32)), []);
  await rejectsYaml(flowNested(33), /嵌套过深/);
  assert.deepEqual(await parseYamlProxies(blockNested(32)), []);
  await rejectsYaml(blockNested(33), /嵌套过深/);
  const proxyFlow = (levels: number): string =>
    `proxies: [{type: ss, d: ${'['.repeat(levels)}0${']'.repeat(levels)}}]\n`;
  assert.equal((await parseYamlProxies(proxyFlow(30))).length, 1);
  await rejectsYaml(proxyFlow(31), /嵌套过深/);
  await rejectsYaml(`proxies: [${'{a: '.repeat(40)}1${'}'.repeat(40)}]\n`, /嵌套过深/);
});

test('输入规模上限：>5 MiB 解析前拒绝且不回显内容', async () => {
  const sentinel = 'OVERSIZE-SENTINEL';
  const oversized = `proxies:\n  - ${sentinel}${' '.repeat(MAX_YAML_INPUT_BYTES)}`;
  assert.ok(Buffer.byteLength(oversized, 'utf8') > MAX_YAML_INPUT_BYTES);
  await assert.rejects(
    () => parseYamlProxies(oversized),
    (err: unknown) =>
      err instanceof NodeStatsParseError &&
      err.code === 'parse_failed' &&
      /输入过大/.test(String((err as Error).message)) &&
      !String((err as Error).message).includes(sentinel),
  );
  const prefix = 'proxies: []\n';
  const atLimit = `${prefix}${' '.repeat(MAX_YAML_INPUT_BYTES - Buffer.byteLength(prefix))}`;
  assert.equal(Buffer.byteLength(atLimit, 'utf8'), MAX_YAML_INPUT_BYTES);
  assert.deepEqual(await parseYamlProxies(atLimit), []);
});

test('解析期间 checkpoint：周期性让出事件循环，可中止/超时且无部分结果', async () => {
  const text = manyNodes(600);
  let smallCalls = 0;
  await parseYamlProxies(
    'proxies: [{name: "香港 01", type: ss, server: 192.0.2.1, port: 1, password: p}]\n',
    {
      checkpoint: async () => {
        smallCalls += 1;
      },
    },
  );
  assert.equal(smallCalls, 0);
  let yields = 0;
  let immediate = false;
  let timerFired = false;
  setImmediate(() => {
    immediate = true;
  });
  setTimeout(() => {
    timerFired = true;
  }, 0);
  const parsed = await parseYamlProxies(text, {
    checkpoint: async () => {
      yields += 1;
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  assert.equal(parsed.length, 600);
  assert.ok(yields >= 2, `解析过程未定期 checkpoint（${yields}）`);
  assert.equal(immediate, true);
  assert.equal(timerFired, true);
  for (const code of ['aborted', 'timeout'] as const) {
    const failure = new NodeStatsParseError(code === 'aborted' ? '统计已关闭' : '解析超时', code);
    let calls = 0;
    await assert.rejects(
      () =>
        parseYamlProxies(text, {
          checkpoint: async () => {
            calls += 1;
            throw failure;
          },
        }),
      (err: unknown) => err === failure && (err as NodeStatsParseError).code === code,
    );
    assert.equal(calls, 1);
  }
});

test('错误信息不回显正文：固定消息不含输入内容', async () => {
  const sentinel = 'SECRET-SENTINEL-7f3a';
  const inputs: string[] = [
    `proxies:\n  - type: ss\n    password: ${sentinel}\n    type: vmess\n`,
    `proxies: &a [{type: ss, password: ${sentinel}}]\n`,
    `proxies: [{type: ss, password: "${sentinel}\n`,
    `proxies:\n  - type: ss\n    name: |\n      ${sentinel}\n`,
    `---\nproxies: [{type: ss, password: ${sentinel}}]\n`,
    `proxies: [{type: ss, a: 1, ${sentinel}: 2, ${sentinel}: 3}]\n`,
    `proxies: ${sentinel}\n`,
    `proxies: [{type: ss, password: "${sentinel}"}, {type: ss, x: "\\q${sentinel}"}]\n`,
  ];
  for (const text of inputs) {
    await assert.rejects(
      () => parseYamlProxies(text),
      (err: unknown) => {
        assert.ok(err instanceof NodeStatsParseError);
        assert.equal(err.code, 'parse_failed');
        assert.equal(String(err.message).includes(sentinel), false, String(err.message));
        assert.equal(String(err.message).includes('password'), false, String(err.message));
        return true;
      },
    );
  }
});

const YAML_ROOT = path.resolve(import.meta.dirname, '..');
const YAML_DIST = pathToFileURL(
  path.join(YAML_ROOT, 'dist/src/modules/b3b/aggregates/node-stats/parse-yaml.js'),
).href;
const PARSER_DIST = pathToFileURL(
  path.join(YAML_ROOT, 'dist/src/modules/b3b/aggregates/node-stats/parser.js'),
).href;

function runProbe(script: string, oldSpaceMb: number): ProbeResult[] {
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', `--max-old-space-size=${oldSpaceMb}`, '--input-type=module', '-e', script],
    { cwd: YAML_ROOT, encoding: 'utf8', timeout: 20_000 },
  );
  assert.equal(
    result.status,
    0,
    `子进程失败 status=${result.status} signal=${result.signal} stderr=${String(result.stderr).slice(0, 400)}`,
  );
  const lines = String(result.stdout).trim().split('\n').filter(Boolean);
  return lines.map((line) => JSON.parse(line) as ProbeResult);
}

function flowPathologyScript(): string {
  return [
    `import { parseYamlProxies } from ${JSON.stringify(YAML_DIST)};`,
    `import { parseSubscriptionContent } from ${JSON.stringify(PARSER_DIST)};`,
    "const budget=5*1024*1024-32, head='proxies: [', item='a, ';",
    'const count=Math.floor((budget-head.length-2)/item.length);',
    "const body=head+item.repeat(count)+'a]';",
    "const emit=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');",
    'const t1=Date.now();',
    "try { await parseSubscriptionContent(body,{format:'mihomo',timeoutMs:5000,clock:()=>Date.now()}); emit({case:'timeout',ok:true}); }",
    "catch(e){ emit({case:'timeout',code:e.code,message:e.message,elapsedMs:Date.now()-t1,rssMB:Math.round(process.memoryUsage().rss/1048576)}); }",
    'let maxGap=0,last=Date.now(),checkpoints=0; const t2=Date.now();',
    'try { await parseYamlProxies(body,{checkpoint: async()=>{const now=Date.now(); maxGap=Math.max(maxGap,now-last); last=now; checkpoints++; await new Promise(r=>setImmediate(r));}}); emit({case:"nodeadline",ok:true}); }',
    'catch(e){ emit({case:"nodeadline",code:e.code,message:e.message,elapsedMs:Date.now()-t2,maxGapMs:maxGap,checkpoints,rssMB:Math.round(process.memoryUsage().rss/1048576)}); }',
  ].join('\n');
}

function yamlPathologyScript(kind: string): string {
  const setup: Record<string, string> = {
    blockKeys:
      "let lines=['proxies: []']; let size=12; for (let i=0; size<5*1024*1024-40; i++) { const l='k'+i+': 1'; lines.push(l); size+=l.length+1; } const source=lines.join('\\n')+'\\n';",
    flowMap:
      "const items=[]; let size=12; for (let i=0; size<5*1024*1024-40; i++) { const l='k'+i+': 1, '; items.push(l); size+=l.length; } const source='proxies: []\\nother: {'+items.join('')+'z: 1}\\n';",
    deepFlow: "const source='proxies: []\\ndeep: '+'['.repeat(5*1024*1024-30);",
    unclosedQuote: "const source='proxies: \"'+'a'.repeat(5*1024*1024-20);",
  };
  return [
    `import { parseYamlProxies } from ${JSON.stringify(YAML_DIST)};`,
    "const emit=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');",
    'const t=Date.now();',
    setup[kind],
    'try { await parseYamlProxies(source); emit({ok:true}); }',
    'catch(e){ emit({code:e.code,message:e.message,elapsedMs:Date.now()-t,rssMB:Math.round(process.memoryUsage().rss/1048576)}); }',
  ].join('\n');
}

test('B1 病理：5 MiB 流式序列快速 fail-closed、内存有界与 checkpoint 间隔有界', () => {
  const [timeoutCase, noDeadline] = runProbe(flowPathologyScript(), 256);
  assert.equal(timeoutCase.code, 'parse_failed');
  assert.match(String(timeoutCase.message), /流式集合过大/);
  assert.ok(Number(timeoutCase.elapsedMs) < 3000, `elapsed ${timeoutCase.elapsedMs}`);
  assert.ok(Number(timeoutCase.rssMB) < 512, `rss ${timeoutCase.rssMB}`);
  assert.equal(noDeadline.code, 'parse_failed');
  assert.match(String(noDeadline.message), /流式集合过大/);
  assert.ok(Number(noDeadline.elapsedMs) < 3000, `elapsed ${noDeadline.elapsedMs}`);
  assert.ok(Number(noDeadline.maxGapMs) < 500, `maxGap ${noDeadline.maxGapMs}`);
  assert.ok(Number(noDeadline.checkpoints) > 10, `checkpoints ${noDeadline.checkpoints}`);
});

test('B1 病理：大量键/深嵌套/未闭合快速 parse_failed 且内存有界', () => {
  const cases: Array<[string, RegExp, number, number]> = [
    ['blockKeys', /结构过于复杂/, 512, 4000],
    ['flowMap', /流式集合过大/, 256, 3000],
    ['deepFlow', /嵌套过深/, 256, 2000],
    ['unclosedQuote', /YAML 语法错误/, 256, 3000],
  ];
  for (const [kind, pattern, oldSpace, maxMs] of cases) {
    const [result] = runProbe(yamlPathologyScript(kind), oldSpace);
    assert.equal(result.code, 'parse_failed', `${kind}: ${JSON.stringify(result)}`);
    assert.match(String(result.message), pattern, kind);
    assert.ok(Number(result.elapsedMs) < maxMs, `${kind} elapsed ${result.elapsedMs}`);
  }
});

test('B1 合法大数据：5 MiB 内 5000 节点与填充仍通过', async () => {
  const prefix = manyNodes(5000);
  const pad = MAX_YAML_INPUT_BYTES - Buffer.byteLength(prefix, 'utf8');
  const body = `${prefix}#${'x'.repeat(pad - 1)}`;
  assert.equal(Buffer.byteLength(body, 'utf8'), MAX_YAML_INPUT_BYTES);
  const started = Date.now();
  const parsed = await parseYamlProxies(body);
  assert.equal(parsed.length, 5000);
  assert.ok(Date.now() - started < 5000);
});

test('B1 资源上限：proxies 条目超过上限快速 parse_failed', async () => {
  const body = `proxies:\n${'  - {type: ss}\n'.repeat(MAX_PROXIES_ENTRIES + 1)}`;
  assert.ok(Buffer.byteLength(body, 'utf8') < MAX_YAML_INPUT_BYTES);
  const started = Date.now();
  await rejectsYaml(body, /proxies 条目过多/);
  assert.ok(Date.now() - started < 5000);
});
