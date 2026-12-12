/*
 * 子路径反向代理的公开地址口径：配置路径保留、X-Forwarded-Prefix 归一化、
 * 非法前缀忽略；不访问网络、不写数据目录。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPublicUrl,
  normalizePrefix,
  normalizePublicBaseUrl,
  resolvePublicUrl,
} from '../src/infra/public-url.js';

test('public_base_url 保留子路径并去掉尾斜杠', () => {
  assert.equal(
    normalizePublicBaseUrl('https://subdeck.example.com/deck/'),
    'https://subdeck.example.com/deck',
  );
  assert.equal(
    normalizePublicBaseUrl('https://subdeck.example.com/deck/sub'),
    'https://subdeck.example.com/deck/sub',
  );
  assert.equal(
    resolvePublicUrl({ headers: {} }, { configured: 'https://subdeck.example.com/deck' }).baseUrl,
    'https://subdeck.example.com/deck',
  );
});

test('X-Forwarded-Prefix 只接受单层合法路径', () => {
  assert.equal(normalizePrefix('/deck'), '/deck');
  assert.equal(normalizePrefix('/deck/'), '/deck');
  assert.equal(normalizePrefix('/a/b'), '/a/b');
  assert.equal(normalizePrefix('/'), '');
  assert.equal(normalizePrefix('deck'), '');
  assert.equal(normalizePrefix('/deck/../admin'), '');
  assert.equal(normalizePrefix('//evil'), '');
  assert.equal(normalizePrefix('/deck?x=1'), '');
});

test('buildPublicUrl 拼接配置前缀', () => {
  assert.equal(
    buildPublicUrl('https://subdeck.example.com/deck', '/sub/scf'),
    'https://subdeck.example.com/deck/sub/scf',
  );
  assert.equal(buildPublicUrl('', '/sub/scf'), '/sub/scf');
});
