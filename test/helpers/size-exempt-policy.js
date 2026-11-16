import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// .quality/size-exempt.json 不再整体冻结（S3-6b2 起允许登记 maxLines / 函数级豁免，
// 见 docs/coding-standards.md 第 5 章），但冻结测试仍校验口径：禁止 skip，
// 每条豁免必须精确到行数并写 task/reason。
export const SIZE_EXEMPT_PATH = '.quality/size-exempt.json';

function assertPositiveInt(value, label) {
  assert.ok(Number.isInteger(value) && value > 0, `${label} 必须是正整数`);
}

function assertFunctionEntries(rel, functions) {
  assert.equal(typeof functions, 'object', `${rel}.functions 必须是对象`);
  for (const [key, entry] of Object.entries(functions)) {
    assert.match(key, /^[^#]+#\d+$/, `${rel}.functions 的 key 必须是 名称#序号：${key}`);
    assertPositiveInt(entry?.maxLines, `${rel}.functions.${key}.maxLines`);
    assertPositiveInt(entry?.baseLines, `${rel}.functions.${key}.baseLines`);
    assert.ok(entry.maxLines > entry.baseLines, `${rel}.functions.${key} 只登记确有增长的函数`);
    assert.ok(entry.reason, `${rel}.functions.${key}.reason 必填`);
  }
}

export function assertSizeExemptPolicy(root) {
  const data = JSON.parse(fs.readFileSync(path.join(root, SIZE_EXEMPT_PATH), 'utf8'));
  assert.equal(data.version, 1);
  for (const [rel, entry] of Object.entries(data.files || {})) {
    assert.equal(entry.skip, undefined, `${rel} 不得使用 skip 豁免`);
    assert.ok(entry.task && entry.reason, `${rel} 必须写 task/reason`);
    assert.ok(entry.maxLines !== undefined || entry.functions, `${rel} 至少登记一种豁免`);
    if (entry.maxLines !== undefined) {
      assertPositiveInt(entry.maxLines, `${rel}.maxLines`);
      assertPositiveInt(entry.baseLines, `${rel}.baseLines`);
    }
    if (entry.functions) assertFunctionEntries(rel, entry.functions);
  }
}
