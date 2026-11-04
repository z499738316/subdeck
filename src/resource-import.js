import { HttpError } from './errors.js';
import {
  LEGADO_BOOK_SOURCE_KIND,
  parseBookSourceDocument,
  stringifyBookSources,
} from './legado.js';
import {
  RULE_TYPE_PROXY,
  isLegadoRuleType,
  normalizeRuleType,
  parseLegadoRuleDocument,
  stringifyLegadoRules,
} from './legado-rules.js';
import { KINDS } from './resources.js';
import {
  decodeTvboxPayload,
  fetchRemoteText,
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
  validateTvboxConfig,
} from './tvbox.js';

/**
 * 从第三方链接导入资源内容。
 *
 * 导入只在用户点击时发生：拉取到的内容会进入编辑器，仍需手动保存才发布。
 * 资源保存 sourceUrl 后，可在编辑器「从来源更新」重新拉取，因此公开链接
 * 始终由本机数据库提供，不会因为第三方源临时故障而不可用。
 */

/**
 * GitHub 的 blob / raw 页面地址返回 HTML，直接导入会失败。
 * 导入前统一转换为 raw.githubusercontent.com 地址；其他链接原样返回。
 */
export function normalizeImportUrl(value) {
  const sourceUrl = String(value ?? '').trim();
  let parsed;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return sourceUrl;
  }
  if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) return sourceUrl;
  const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
  if (!match || !match[3]) return sourceUrl;
  return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`;
}

function suggestedNameFromUrl(finalUrl) {
  try {
    const url = new URL(finalUrl);
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    const base = last
      .replace(/\.(json|txt|list|ya?ml)$/i, '')
      .replace(/[._-]+/g, ' ')
      .trim();
    return base.slice(0, 80);
  } catch {
    return '';
  }
}

function looksLikeHtml(text) {
  const head = String(text || '').trimStart().slice(0, 200).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

/**
 * 第三方规则集常见两种格式：逐行 text，或 rule-provider 的 YAML payload。
 * 资源编辑器统一保存逐行内容，输出时再按资源自身的 format 转换。
 */
export function convertRuleImportContent(text) {
  const source = String(text ?? '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new HttpError(502, '链接内容为空');
  if (looksLikeHtml(source)) {
    throw new HttpError(502, '链接返回的是网页，不是规则内容');
  }

  const payloadMatch = source.match(/^\s*payload\s*:\s*$/m);
  if (payloadMatch) {
    const rules = [];
    let inPayload = false;
    for (const line of source.split('\n')) {
      if (!inPayload) {
        if (/^\s*payload\s*:/.test(line)) inPayload = true;
        continue;
      }
      const match = line.match(/^\s*-\s*(.+?)\s*$/);
      if (!match) continue;
      let value = match[1];
      if (value.startsWith('"') && value.endsWith('"')) {
        try {
          value = JSON.parse(value);
        } catch {
          /* 保留原始文本 */
        }
      } else if (value.startsWith("'") && value.endsWith("'")) {
        value = value.slice(1, -1).replace(/''/g, "'");
      }
      const trimmed = value.trim();
      if (trimmed) rules.push(trimmed);
    }
    if (!rules.length) throw new HttpError(502, 'YAML 中没有可识别的 payload 规则');
    return `${rules.join('\n')}\n`;
  }

  const hasRule = source.split('\n').some((line) => {
    const trimmed = line.trim();
    return (
      trimmed &&
      !trimmed.startsWith('#') &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith(';')
    );
  });
  if (!hasRule) throw new HttpError(502, '链接中没有可识别的规则');
  return source.endsWith('\n') ? source : `${source}\n`;
}

export async function importResourceFromUrl({ url, kind, ruleType } = {}) {
  const sourceUrl = normalizeImportUrl(url);
  if (!sourceUrl) throw new HttpError(400, '请填写第三方链接');
  // 兼容 1.19 之前的前端：mihomo_rules 等价于 rules + proxy。
  const resourceKind = kind === 'mihomo_rules' ? 'rules' : String(kind || '');
  if (!KINDS.includes(resourceKind)) throw new HttpError(400, '未知的资源类型');
  const resourceRuleType =
    resourceKind === 'rules' ? normalizeRuleType(String(ruleType || RULE_TYPE_PROXY)) : '';

  const fetched = await fetchRemoteText(sourceUrl, {
    userAgent: 'Sub-Deck ResourceImport',
  });
  const result = {
    kind: resourceKind,
    ...(resourceKind === 'rules' ? { ruleType: resourceRuleType } : {}),
    bytes: fetched.bytes,
    finalUrl: fetched.finalUrl,
    suggestedName: suggestedNameFromUrl(fetched.finalUrl),
  };

  if (resourceKind === 'tvbox_json') {
    const decoded = decodeTvboxPayload(fetched.text);
    const config = parseTvboxJson(decoded.text, '导入的 TVBox 配置');
    if (isTvboxMultiRepo(config)) {
      /*
       * 多仓索引保存为 TVBox 源，聚合时展开为 urls。导入时就把相对子地址
       * 按最终响应地址转成绝对地址，避免来源重定向后基准地址不一致。
       */
      const warnings = [];
      const urls = normalizeTvboxMultiRepoUrls(config.urls, {
        baseUrl: fetched.finalUrl,
        label: '导入的 TVBox 多仓',
        warnings,
      });
      if (!urls.length) {
        throw new HttpError(502, '导入的 TVBox 多仓中没有可用的单资源地址');
      }
      config.urls = urls;
      return {
        ...result,
        decodedKind: decoded.kind,
        warnings,
        content: `${JSON.stringify(config, null, 2)}\n`,
      };
    }
    validateTvboxConfig(config, '导入的 TVBox 配置');
    // 资源保存后会脱离来源地址；导入时把所有相对资源路径解析为绝对地址。
    resolveRelativeTvboxUrls(config, fetched.finalUrl);
    return {
      ...result,
      decodedKind: decoded.kind,
      content: `${JSON.stringify(config, null, 2)}\n`,
    };
  }

  if (resourceKind === 'rules') {
    if (!isLegadoRuleType(resourceRuleType)) {
      return {
        ...result,
        format: 'text',
        content: convertRuleImportContent(fetched.text),
      };
    }
    if (looksLikeHtml(fetched.text)) {
      throw new HttpError(502, '链接返回的是网页，不是规则 JSON');
    }
    let parsed;
    try {
      parsed = parseLegadoRuleDocument(fetched.text, resourceRuleType);
    } catch (err) {
      throw new HttpError(502, err.message || '规则 JSON 解析失败');
    }
    if (parsed.errors.length) {
      throw new HttpError(502, parsed.errors[0]);
    }
    if (!parsed.items.length) {
      throw new HttpError(502, '链接中没有可用的规则');
    }
    return {
      ...result,
      warnings: parsed.warnings,
      content: stringifyLegadoRules(parsed.items),
      stats: parsed.stats,
    };
  }

  if (resourceKind === LEGADO_BOOK_SOURCE_KIND) {
    if (looksLikeHtml(fetched.text)) {
      throw new HttpError(502, '链接返回的是网页，不是书源 JSON');
    }
    let parsed;
    try {
      parsed = parseBookSourceDocument(fetched.text, '导入的书源');
    } catch (err) {
      throw new HttpError(502, err.message || '书源 JSON 解析失败');
    }
    if (parsed.errors.length) {
      throw new HttpError(502, parsed.errors[0]);
    }
    if (!parsed.items.length) {
      throw new HttpError(502, '链接中没有可用的书源');
    }
    return {
      ...result,
      warnings: parsed.warnings,
      content: stringifyBookSources(parsed.items),
      stats: parsed.stats,
    };
  }

  if (looksLikeHtml(fetched.text)) {
    throw new HttpError(502, '链接返回的是网页，不是可导入的文本');
  }
  return { ...result, content: fetched.text };
}
