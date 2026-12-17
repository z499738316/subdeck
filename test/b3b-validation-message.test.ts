/*
 * R5 校验消息结构化脱敏单测（SEC-R5-02）：
 * 覆盖 `」`/`[`/`]`/控制字符/超长值绕过与固定模板白名单；不依赖 HTTP、不写 data/。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeValidationMessage } from '../src/modules/b3b/resources/validation-message.js';

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/; // eslint-disable-line no-control-regex -- 断言无控制字符

function assertSafe(message: string, forbidden: string[]) {
  assert.ok(message.length > 0);
  assert.ok(Array.from(message).length <= 200, `超长：${message.length}`);
  assert.equal(CONTROL_RE.test(message), false, JSON.stringify(message));
  for (const value of forbidden) {
    assert.equal(message.includes(value), false, `${value} 泄漏到 ${message}`);
  }
}

test('R5 脱敏：字段名含 」/[]/控制字符/超长值只输出固定原因', () => {
  const cases: Array<[string, string]> = [
    ['通用限制的字段名「x」SENTINEL-LEAK」不合法', '通用限制的字段名不合法'],
    ['通用限制的字段名「a[b]SENTINEL-BRACKET」不合法', '通用限制的字段名不合法'],
    ['通用限制的字段名「c\u0085SENTINEL-C1\u009f」不合法', '通用限制的字段名不合法'],
    [`通用限制的字段名「${'L'.repeat(5000)}SENTINEL-LONG」不合法`, '通用限制的字段名不合法'],
    ['通用限制「k」SENTINEL-KEY」必须是非负整数', '通用限制的值必须是非负整数'],
    ['未知的模型能力「x」SENTINEL-CAP\u0000」', '未知的模型能力'],
    ['端点名称重复：SENTINEL-EP」X', '端点名称重复'],
    ['端点类型重复：SENTINEL-TYPE﻿', '端点类型重复'],
    ['未知端点类型：bogus」SENTINEL-UT', '未知端点类型'],
    ['与模型 1 的对外名重复：SENTINEL-ALIAS」X', '与模型 1 的对外名重复'],
    [
      '「x」SENTINEL-ROW」模型不支持「y」SENTINEL-EP」端点；请改用 A或兼容路径',
      '模型不支持该端点类型；请改用兼容端点',
    ],
    ['未知变量 `SENTINEL_EXPR`', '表达式校验失败'],
    ['无法识别的字符 `」SENTINEL-CHAR`', '表达式校验失败'],
    [
      '有 2 个站点 key 重复（「K」SENTINEL-TV」sites[0] / sites[1]）；TVBox 会以后出现的站点覆盖前者',
      '有 2 个站点 key 重复；TVBox 会以后出现的站点覆盖前者',
    ],
    [
      '多仓「TVBox 多仓「N」SENTINEL-MR」」第 1 项只支持 http/https，已跳过',
      '多仓第 1 项只支持 http/https，已跳过',
    ],
    [
      'TVBox 配置「N」SENTINEL-TV」 的 sites 与 lives 都为空，客户端加载后不会显示任何内容',
      'TVBox 配置的 sites 与 lives 都为空，客户端加载后不会显示任何内容',
    ],
    ['书源「N」SENTINEL-BOOK」最多包含 5000 个书源', '最多包含 5000 个书源'],
    ['JSON 解析失败：Unexpected token SENTINEL-JSON', 'JSON 解析失败'],
    ['书源「N」SENTINEL-BOOK」不是合法 JSON：SENTINEL-RAW', 'JSON 解析失败'],
    ['任意未知消息 SENTINEL-UNKNOWN 私有内容', '内容校验未通过'],
  ];
  for (const [raw, expected] of cases) {
    const message = sanitizeValidationMessage(raw);
    assert.equal(message, expected, raw);
    assertSafe(message, ['SENTINEL']);
  }
});

test('R5 脱敏：统一清洗 C0/DEL/C1/U+2028/U+2029 并限长', () => {
  const raw =
    '有 1 个站点 key 重复\u0000\u0001\u007f\u0085\u009f\u2028\u2029；TVBox 会以后出现的站点覆盖前者';
  const message = sanitizeValidationMessage(raw);
  assert.equal(message, '有 1 个站点 key 重复；TVBox 会以后出现的站点覆盖前者');
  assertSafe(message, ['\u0000', '\u0001', '\u007f', '\u0085', '\u009f', '\u2028', '\u2029']);
  const long = sanitizeValidationMessage('任意未知消息 ' + 'X'.repeat(5000));
  assert.equal(long, '内容校验未通过');
  assert.equal(sanitizeValidationMessage('  '), '');
  assert.equal(sanitizeValidationMessage(null), '');
});

test('R5 脱敏：固定文案中的「」保持原样，不做括号匹配截断', () => {
  const fixed = '当前选择「上游不需要鉴权」，填写的 API Key 不会被使用';
  assert.equal(sanitizeValidationMessage(fixed), fixed);
  assert.equal(
    sanitizeValidationMessage('清除 API Key 前请先勾选「上游不需要鉴权」'),
    '清除 API Key 前请先勾选「上游不需要鉴权」',
  );
  assert.equal(
    sanitizeValidationMessage('第 2 个 feed 的 xmlUrl只支持 http/https 地址'),
    '第 2 个 feed 的 xmlUrl只支持 http/https 地址',
  );
  const proxy = sanitizeValidationMessage(
    '有规则类型不是大写，mihomo 通常按大写识别（第 2、3 行，共 4 行）',
  );
  assert.equal(proxy, '有规则类型不是大写，mihomo 通常按大写识别');
});
