import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S3-4a 控制字符匹配语义冻结（no-control-regex 加行尾 disable 后行为不变）：
 * - 拒绝型：notifications（通用密钥/ntfy tag/PushPlus Token）、resources（端点路径/
 *   上游模型名/对外名）、profile（名称禁用字符）；旧资源级 typeConfig 不再校验；
 * - 剥离型：audit-detail normalizeText、profile commentText、opml stripXmlControlCharacters；
 * - 只走已导出入口，遍历 BMP 全部 65536 个码元，字符放在字符串中间（多处先 trim）；
 * - 仅使用临时 DATA_DIR，不触碰仓库 data/。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-control-chars-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';

const { db, setSubscriptionAccessToken } = await import('../src/db.js');
const { normalizeChannelInput } = await import('../src/notifications.js');
const { normalizeAiModelConfig } = await import('../src/resources.js');
const { normalizeProfileConfig, buildProfileContent } = await import('../src/profile.js');
const { setupAudit } = await import('../src/audit-detail.js');
const { stripXmlControlCharacters } = await import('../src/shared/opml.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BMP = Array.from({ length: 0x10000 }, (_, code) => code);
const BOUNDARY = [0x00, 0x1f, 0x20, 0x7e, 0x7f, 0x80];
const ch = (code) => String.fromCharCode(code);
const hex = (code) => `0x${code.toString(16).padStart(4, '0')}`;
const isC0OrDel = (code) => code < 0x20 || code === 0x7f;
const isWhitespace = (code) => /\s/.test(ch(code));

function assertSameSet(actualCodes, expectedPredicate, label) {
  const expected = BMP.filter(expectedPredicate);
  assert.deepEqual(actualCodes.map(hex), expected.map(hex), label);
}

/* ----------------------------- notifications ----------------------------- */

const NTFY_TOKEN_MESSAGE = 'ntfy Token不能包含空白或控制字符';
const NTFY_TAG_MESSAGE = 'ntfy tags 不能包含控制字符';
const PUSHPLUS_MESSAGE = 'PushPlus Token 不能包含空白或控制字符';

function ntfyErrors(code) {
  return normalizeChannelInput({
    type: 'ntfy',
    name: 'cc-ntfy',
    topic: 'topic1',
    token: `tok${ch(code)}en`,
    tags: [`a${ch(code)}b`],
  }).errors;
}

function pushplusErrors(code) {
  return normalizeChannelInput({ type: 'pushplus', name: 'cc-pp', token: `abcd${ch(code)}efgh` })
    .errors;
}

test('notifications 边界：0x00/0x1f/0x7f 拒绝，0x20 仅被空白规则拒绝，0x7e/0x80 通过', () => {
  for (const code of BOUNDARY) {
    const ntfy = ntfyErrors(code);
    const pushplus = pushplusErrors(code);
    const control = isC0OrDel(code);
    const space = code === 0x20;
    assert.equal(ntfy.includes(NTFY_TOKEN_MESSAGE), control || space, `ntfy token ${hex(code)}`);
    assert.equal(ntfy.includes(NTFY_TAG_MESSAGE), control, `ntfy tag ${hex(code)}`);
    assert.equal(pushplus.includes(PUSHPLUS_MESSAGE), control || space, `pushplus ${hex(code)}`);
    if (code === 0x7e || code === 0x80) {
      assert.deepEqual(ntfy, [], `ntfy ${hex(code)} 无错误`);
      assert.deepEqual(pushplus, [], `pushplus ${hex(code)} 无错误`);
    }
  }
});

test('notifications BMP 遍历：拒绝集合 = C0+DEL（tag）/ C0+DEL+\\s（token）', () => {
  const tokenRejected = [];
  const tagRejected = [];
  const pushplusRejected = [];
  for (const code of BMP) {
    const ntfy = ntfyErrors(code);
    if (ntfy.includes(NTFY_TOKEN_MESSAGE)) tokenRejected.push(code);
    if (ntfy.includes(NTFY_TAG_MESSAGE)) tagRejected.push(code);
    if (pushplusErrors(code).includes(PUSHPLUS_MESSAGE)) pushplusRejected.push(code);
  }
  assertSameSet(tagRejected, isC0OrDel, 'ntfy tag');
  assertSameSet(tokenRejected, (c) => isC0OrDel(c) || isWhitespace(c), 'ntfy token');
  assertSameSet(pushplusRejected, (c) => isC0OrDel(c) || isWhitespace(c), 'pushplus token');
});

/* ------------------------------- resources ------------------------------- */

const PATH_MESSAGE_SUFFIX = '端点路径不能包含空白或控制字符';
const MODEL_MESSAGE = '模型名称不能包含换行或控制字符';
const MAPPING_MESSAGE = '对外名不能包含换行或控制字符';

function resourceResult(code) {
  return normalizeAiModelConfig({
    baseUrl: 'https://api.example.com',
    apiKey: 'cc-key',
    modelType: 'tts',
    models: [
      {
        model: `m${ch(code)}x`,
        mappings: [`a${ch(code)}b`],
        type: 'tts',
        endpoints: [{ name: 'Speech', type: 'audio-speech', path: `/v1/a${ch(code)}b` }],
        // 行/资源级 typeConfig 已冻结移除：控制字符不再校验、不报错。
        typeConfig: { provider: 'openai', defaultVoice: `v${ch(code)}w` },
      },
    ],
  });
}

function resourceFlags(code) {
  const { errors } = resourceResult(code);
  return {
    path: errors.some((item) => item.endsWith(PATH_MESSAGE_SUFFIX)),
    model: errors.includes(MODEL_MESSAGE),
    mapping: errors.includes(MAPPING_MESSAGE),
  };
}

test('resources 边界：端点路径含空格也拒绝，模型名/对外名只拒 C0+DEL', () => {
  for (const code of BOUNDARY) {
    const flags = resourceFlags(code);
    const control = isC0OrDel(code);
    assert.equal(flags.path, control || code === 0x20, `endpoint path ${hex(code)}`);
    assert.equal(flags.model, control, `model ${hex(code)}`);
    assert.equal(flags.mapping, control, `mapping ${hex(code)}`);
  }
  const mappingDetail = resourceResult(0x00).errorDetails.find(
    (item) => item.message === MAPPING_MESSAGE,
  );
  assert.equal(mappingDetail?.field, 'ai.models.0.mappings.0');
});

test('resources BMP 遍历：端点路径 = C0+空格+DEL，模型名/对外名 = C0+DEL', () => {
  const pathRejected = [];
  const modelRejected = [];
  const mappingRejected = [];
  for (const code of BMP) {
    const flags = resourceFlags(code);
    if (flags.path) pathRejected.push(code);
    if (flags.model) modelRejected.push(code);
    if (flags.mapping) mappingRejected.push(code);
  }
  assertSameSet(pathRejected, (c) => c <= 0x20 || c === 0x7f, 'endpoint path');
  assertSameSet(modelRejected, isC0OrDel, 'model');
  assertSameSet(mappingRejected, isC0OrDel, 'mapping');
});

/* -------------------------------- profile -------------------------------- */

const GROUP_NAME_MESSAGE = '策略组名称不能包含逗号、换行或控制字符';
const SUB_NAME_MESSAGE = '代理订阅名称不能包含逗号、换行或控制字符';
const isForbiddenName = (code) => isC0OrDel(code) || code === 0x2c;

function profileFieldErrors(code) {
  const sink = { errors: [], warnings: [], fieldErrors: [] };
  normalizeProfileConfig(
    {
      subscriptions: [{ name: `s${ch(code)}t`, interval: 3600 }],
      rules: [],
      groups: [{ name: `g${ch(code)}h`, type: 'select', members: [] }],
      final: 'DIRECT',
    },
    sink,
  );
  return sink.fieldErrors;
}

function profileFlags(code) {
  const fieldErrors = profileFieldErrors(code);
  return {
    group: fieldErrors.some(
      (item) => item.field === 'groups.0.name' && item.message === GROUP_NAME_MESSAGE,
    ),
    subscription: fieldErrors.some(
      (item) => item.field === 'subscriptions.0.name' && item.message === SUB_NAME_MESSAGE,
    ),
  };
}

test('profile 名称边界：C0/DEL/逗号拒绝，0x20/0x7e/0x80 通过', () => {
  for (const code of [...BOUNDARY, 0x2c]) {
    const flags = profileFlags(code);
    assert.equal(flags.group, isForbiddenName(code), `group ${hex(code)}`);
    assert.equal(flags.subscription, isForbiddenName(code), `subscription ${hex(code)}`);
  }
});

test('profile 名称 BMP 遍历：拒绝集合 = C0+DEL+逗号', () => {
  const groupRejected = [];
  const subRejected = [];
  for (const code of BMP) {
    const flags = profileFlags(code);
    if (flags.group) groupRejected.push(code);
    if (flags.subscription) subRejected.push(code);
  }
  assertSameSet(groupRejected, isForbiddenName, 'group name');
  assertSameSet(subRejected, isForbiddenName, 'subscription name');
});

function profileCommentName(name) {
  const config = {
    subscriptions: [{ name: '主订阅', interval: 3600 }],
    rules: [],
    groups: [
      { name: 'PROXY', type: 'select', members: [{ type: 'subscription', name: '主订阅' }] },
    ],
    final: 'PROXY',
  };
  const { content } = buildProfileContent(
    { name, config },
    { baseUrl: 'https://deck.example', maskTokens: true, createLinks: false },
  );
  const line = content.split('\n').find((item) => item.startsWith('# 名称：'));
  return line.slice('# 名称：'.length);
}

test('profile commentText：连续 C0+DEL 合并为一个空格，其余字符原样', () => {
  setSubscriptionAccessToken('主订阅', 'cc-sub-token');
  assert.equal(profileCommentName('x\u0000y'), 'x y');
  assert.equal(profileCommentName('x\u001fy'), 'x y');
  assert.equal(profileCommentName('x\u007fy'), 'x y');
  assert.equal(profileCommentName('x\u0001\u0002\u007f\r\ny'), 'x y');
  assert.equal(profileCommentName('x \u0001y'), 'x  y');
  assert.equal(profileCommentName('x~\u0080y'), 'x~\u0080y');
  const changed = [];
  for (const code of BMP) {
    const out = profileCommentName(`x${ch(code)}y`);
    if (out !== `x${ch(code)}y`) {
      assert.equal(out, 'x y', hex(code));
      changed.push(code);
    }
  }
  assertSameSet(changed, isC0OrDel, 'commentText');
});

/* ------------------------------ audit-detail ----------------------------- */

function auditUsername(value) {
  const detail = setupAudit({ username: value });
  return detail.changes.find((item) => item.field === 'username')?.to;
}

test('audit-detail normalizeText：C0+DEL 替换为空格（随后与空格/Tab 合并）', () => {
  assert.equal(auditUsername('a\u0000b'), 'a b');
  assert.equal(auditUsername('a\u001fb'), 'a b');
  assert.equal(auditUsername('a\u007fb'), 'a b');
  assert.equal(auditUsername('a\r\nb'), 'a b');
  assert.equal(auditUsername('a\u0001\u0002b'), 'a b');
  assert.equal(auditUsername('a~\u0080b'), 'a~\u0080b');
  const changed = [];
  for (const code of BMP) {
    const out = auditUsername(`a${ch(code)}b`);
    if (out !== `a${ch(code)}b`) {
      assert.equal(out, 'a b', hex(code));
      changed.push(code);
    }
  }
  // 0x20 原样就是 'a b'，不计入变化集合；C0（含 Tab/LF/CR）与 DEL 均被替换。
  assertSameSet(changed, isC0OrDel, 'normalizeText');
});

/* ---------------------------------- opml --------------------------------- */

test('opml stripXmlControlCharacters：只删 XML 非法字符，保留 Tab/LF/CR', () => {
  assert.equal(stripXmlControlCharacters('a\tb\nc\rd'), 'a\tb\nc\rd');
  assert.equal(stripXmlControlCharacters('a\u000bb\u000cc'), 'abc');
  assert.equal(stripXmlControlCharacters('a\u0000\u001fb'), 'ab');
  assert.equal(stripXmlControlCharacters('a￾b￿c'), 'abc');
  assert.equal(stripXmlControlCharacters('a\u007f\u0080~b'), 'a\u007f\u0080~b');
  const removed = BMP.filter((code) => stripXmlControlCharacters(`a${ch(code)}b`) === 'ab');
  const xmlIllegal = (code) =>
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    code === 0xfffe ||
    code === 0xffff;
  assertSameSet(removed, xmlIllegal, 'stripXmlControlCharacters');
  for (const code of BMP) {
    if (!xmlIllegal(code)) {
      assert.equal(stripXmlControlCharacters(`a${ch(code)}b`), `a${ch(code)}b`, hex(code));
    }
  }
});
